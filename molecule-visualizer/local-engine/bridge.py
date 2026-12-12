#!/usr/bin/env python3
"""Molecule Studio local energy bridge. Coordinates: Å, energies: eV, forces: eV/Å.

Only locally configured engines are executable. No commands or filesystem paths
are accepted over HTTP. Run --help; installation and numerical details: README.md.
"""
from __future__ import annotations

import argparse
import base64
from collections import OrderedDict
from functools import lru_cache, partial
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
import copy
import importlib.metadata
import json
import math
import hashlib
import multiprocessing as mp
import os
from pathlib import Path
import queue
import re
import secrets
import selectors
import shutil
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, unquote, parse_qsl

import numpy as np
import psutil
from ase import units as ase_units
from ase.data import atomic_masses, atomic_numbers, covalent_radii
from ase.cell import Cell
from ase.geometry import find_mic as ase_find_mic, minkowski_reduce
from ase.optimize import BFGS, FIRE, LBFGS
from ase.units import Bohr, Hartree
from scipy.spatial import cKDTree

VERSION = '1.27.0'
KJ_MOL_PER_EV = 96.48533212331002
RDKIT_FORCE_FIELDS = ('MMFF94', 'MMFF94s', 'UFF')
UMA_MODELS = ('uma-s-1p2p1', 'uma-s-1p2', 'uma-s-1p1', 'uma-m-1p1')
UMA_BASE_TASKS = ('omol', 'omat', 'omc', 'oc20', 'odac')
UMA_SURFACE_TASKS = ('oc20', 'oc22', 'oc25')
UMA_TASKS = UMA_BASE_TASKS + ('oc22', 'oc25')
UMA_STRESS_TASKS = ('omat', 'omc')
ANYSOLV_MODELS = ('model_compact', 'model_moe')
MAX_BODY = 8 * 1024 * 1024
MAX_FORMCHK_BYTES = 50 * 1024 * 1024
FORMCHK_TIMEOUT = 30
MAX_DRAWING_INPUT = 4 * 1024 * 1024
MAX_DRAWING_OUTPUT = 16 * 1024 * 1024
RESHIKI_TIMEOUT = 30
DRAWING_3D_TIMEOUT = 45
DRAWING_3D_MAX_BYTES = 256 * 1024
DRAWING_3D_MAX_ATOMS = 256
DRAWING_3D_MAX_CONFORMERS = 32
DRAWING_3D_SEED = 82761
DRAWING_CONVERSIONS = {'mol': ('cdxml', 'svg', 'png', 'pdf'), 'cdxml': ('mol',)}
DRAWING_SIGNATURES = {'png': b'\x89PNG\r\n\x1a\n', 'pdf': b'%PDF-'}
MODES = ('evaluate', 'optimize', 'perpendicular', 'neb', 'cineb', 'lup', 'afir', 'dsafir', 'ts', 'vibrations', 'irc', 'scan', 'md')
PATH_MODES = ('perpendicular', 'neb', 'cineb', 'lup')
GROUP_IMAGE_CONVENTION = 'input-cartesian'
FIXED_ATOM_MODES = ('optimize', 'afir', 'scan', 'dsafir', *PATH_MODES, 'md', 'ts', 'vibrations', 'irc')


def number(value, name, lo, hi, integer=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f'{name}: 数値が必要です。')
    if not math.isfinite(value) or not lo <= value <= hi or (integer and int(value) != value):
        raise ValueError(f'{name}: {lo}〜{hi} の範囲で指定してください。')
    return int(value) if integer else float(value)


def normalize_band_anchors(images, fixed, cell):
    anchors = images[0, fixed]
    delta = (images[:, fixed] - anchors).reshape(-1, 3)
    changed = np.max(np.abs(delta), axis=1) > 1e-8
    if changed.any() and cell and any(cell['pbc']):
        nearest, _ = find_mic(delta[changed], cell['vectors'], cell['pbc'])
        changed[changed] = np.max(np.abs(nearest), axis=1) > 1e-8
    if changed.any():
        image, index = divmod(int(np.flatnonzero(changed)[0]), len(fixed))
        raise ValueError(f'固定原子{fixed[index]+1}の位置が構造{image+1}で異なります。全ノードで同じ固定位置を指定してください。')
    images[:, fixed] = anchors
    if any(np.linalg.norm(delta) < 1e-10 for delta in np.diff(images,axis=0)):
        raise ValueError('固定原子の周期像をそろえると隣接構造が同一です。可動原子の異なる経路を指定してください。')


def check_tblite_pbc(cell):
    # tblite 0.8 sums over the full 3D lattice when any axis is periodic.
    if cell and any(cell['pbc']) and not all(cell['pbc']):
        raise ValueError('tbliteは3方向周期または非周期専用です。部分周期には対応モデルを選ぶか、真空を設けた3方向周期スラブを用意してください。')


def validate(data, engine, *, uma_task='omol'):
    allowed = {'symbols', 'images', 'cell', 'charge', 'multiplicity', 'mode', 'md',
               'maxSteps', 'fmax', 'spring', 'maxMove', 'climbAfter', 'ciFmax', 'atomIds', 'afir', 'dsafir', 'livePreview',
               'optimizer', 'trustRadius', 'vibrations', 'fixedAtoms', 'umaDevice', 'umaTask', 'solvation', 'endpointMode',
               'irc', 'thermochemistry', 'internalConstraints', 'groupConstraints', 'scan', 'adaptiveNEB', 'pathSplit', 'nodeIds', 'lup', 'fixedComponents', 'rigidGroups', 'rigidGroupImages', 'cellOptimization', 'stagedOptimization', 'modelF', 'llmlip', 'pathSymmetry', 'forceField'}
    if not isinstance(data, dict) or set(data) - allowed:
        raise ValueError('未定義の入力項目があります。コマンド・パス指定は受け付けません。')
    if type(data.get('livePreview', False)) is not bool:
        raise ValueError('livePreviewには真偽値が必要です。')
    symbols = data.get('symbols')
    if not isinstance(symbols, list) or not 1 <= len(symbols) <= 500:
        raise ValueError('原子数は1〜500にしてください。')
    maximum_z = {'gxtb':103, 'tblite':86, 'uma':83, 'llmlip':118, 'rdkit':118}[engine]
    if any(not isinstance(s, str) or s not in atomic_numbers or not 1 <= atomic_numbers[s] <= maximum_z for s in symbols):
        raise ValueError(f'このエンジンの入力元素は原子番号{maximum_z}までです。対応パラメータの有無は計算時にも検査します。')
    images = np.asarray(data.get('images'), dtype=float)
    if images.ndim != 3 or images.shape[1:] != (len(symbols), 3) or not 1 <= len(images) <= 100:
        raise ValueError('構造列は1〜100構造、各構造は同じ原子数・File-orderのXYZ配列にしてください。')
    if not np.isfinite(images).all() or np.max(np.abs(images)) > 1e4:
        raise ValueError('座標は有限値、絶対値10000 Å以下にしてください。')
    mode = data.get('mode', 'evaluate')
    if mode not in MODES or (mode in PATH_MODES and len(images) < 3) or (mode in ('optimize', 'afir', 'ts', 'vibrations', 'irc', 'scan', 'md') and len(images) != 1):
        raise ValueError('経路緩和には端点を含む3〜100構造、単一最適化・振動解析・MDには1構造が必要です。')
    if 'md' in data and mode != 'md':
        raise ValueError('mdの設定は分子動力学専用です。')
    if mode == 'dsafir' and len(images) != 2:
        raise ValueError('DS-AFIRには反応物と生成物の2構造が必要です。')
    if mode != 'dsafir' and 'dsafir' in data:
        raise ValueError('dsafir設定はDS-AFIR専用です。')
    charge = number(data.get('charge', 0), '電荷', -100, 100, True)
    multiplicity = number(data.get('multiplicity', 1), '多重度', 1, 100 if engine == 'uma' else 101, True)
    electrons = sum(atomic_numbers[s] for s in symbols) - charge
    if 'umaTask' in data:
        if engine != 'uma' or data['umaTask'] not in UMA_TASKS:
            raise ValueError('UMAタスクはUMA接続の対応タスクから選んでください。')
        uma_task = data['umaTask']
    material_uma = engine == 'uma' and uma_task != 'omol'
    if material_uma:
        if uma_task not in UMA_TASKS:
            raise ValueError('未対応のUMAタスクです。')
        if charge != 0 or multiplicity != 1 or data.get('modelF') or data.get('solvation'):
            raise ValueError('材料用UMAは電荷・多重度による状態指定やAnySolvに対応しません。入力欄は電荷0・多重度1としてください。')
    elif engine != 'llmlip' and (electrons < multiplicity - 1 or electrons <= 0 or (electrons - multiplicity + 1) % 2):
        raise ValueError('電子数・電荷・スピン多重度の偶奇または大きさが一致しません。')
    cell = data.get('cell')
    if cell is not None:
        if not isinstance(cell, dict) or set(cell) != {'vectors', 'pbc'}:
            raise ValueError('セルにはvectorsとpbcが必要です。')
        lattice = np.asarray(cell['vectors'], dtype=float)
        pbc = cell['pbc']
        if lattice.shape != (3, 3) or not np.isfinite(lattice).all() or np.max(np.abs(lattice)) > 1e4 or abs(np.linalg.det(lattice)) < 1e-6 or np.linalg.cond(lattice) > 1e6:
            raise ValueError('格子が退化しているか、数値範囲を超えています。')
        if not isinstance(pbc, list) or len(pbc) != 3 or any(type(v) is not bool for v in pbc):
            raise ValueError('pbcには3つの真偽値が必要です。')
        if engine == 'tblite':
            check_tblite_pbc(cell)
        if any(pbc) and engine == 'gxtb':
            raise ValueError('このg-xTBアダプタは非周期系専用です。周期系にはtbliteを選んで起動してください。')
        if any(pbc) and engine == 'uma' and uma_task == 'omol':
            raise ValueError('このUMA接続は分子用omol・非周期系専用です。周期系には対応していません。')
    if material_uma:
        periodic_axes = sum(cell['pbc']) if cell else 0
        if uma_task in UMA_SURFACE_TASKS and periodic_axes < 2:
            raise ValueError('UMA表面タスクには面内2方向周期または真空を設けた3方向周期のセルが必要です。')
        if uma_task not in UMA_SURFACE_TASKS and periodic_axes != 3:
            raise ValueError('このUMA材料タスクには3方向周期セルが必要です。')
    for image in images:
        if has_atomic_collision(image, cell):
            raise ValueError('0.1 Å未満で重なった原子があります。初期経路の衝突を解消してください。')
    result = dict(symbols=symbols, images=images.tolist(), cell=cell, charge=charge,
                  multiplicity=multiplicity, mode=mode, livePreview=data.get('livePreview', False))
    if engine == 'uma':
        result['umaTask'] = uma_task
    if engine == 'rdkit':
        if 'vibrations' in data or 'thermochemistry' in data or any(data.get(key) for key in ('groupConstraints',
                                          'internalConstraints', 'fixedComponents', 'rigidGroups', 'stagedOptimization')):
            raise ValueError('RDKitの最適化では全原子XYZの固定を使用できます。追加の拘束・振動解析・熱化学・段階最適化は未対応です。')
        result['forceField'] = validate_force_field(data.get('forceField'), result)
    elif 'forceField' in data:
        raise ValueError('forceFieldの指定にはRDKit接続が必要です。')
    if mode in ('cineb', 'lup'):
        # Existing scripts and saved jobs omitted this field and fixed both ends.
        result['endpointMode'] = data.get('endpointMode', 'fixed')
        if result['endpointMode'] not in ('fixed', 'relax'):
            raise ValueError('経路端点の扱いにはfixedまたはrelaxを指定してください。')
    elif 'endpointMode' in data:
        raise ValueError('端点最適化はCI-NEB・CI-String専用です。')
    if 'pathSymmetry' in data:
        if mode not in ('neb', 'cineb', 'lup') or (cell and any(cell['pbc'])):
            raise ValueError('鏡映対称性の保持は非周期分子のNEB・CI-NEB・CI-String専用です。')
        symmetry = MirrorPath(data['pathSymmetry'], symbols, images, result.get('endpointMode') == 'relax')
        symmetry.initial_band(images)
        result['pathSymmetry'] = copy.deepcopy(data['pathSymmetry'])
    if mode == 'md':
        if any(key in data for key in ('optimizer', 'fmax', 'spring', 'maxMove', 'climbAfter')):
            raise ValueError('MDには時間刻みと積分ステップ数を指定してください。')
        validate_md(data, result)
        if md_needs_stress(result) and engine not in ('tblite', 'llmlip') and not (material_uma and uma_task in UMA_STRESS_TASKS):
            raise ValueError('NPTと固定体積での圧力測定には、周期応力を計算できるエンジンが必要です。')
    elif mode == 'dsafir':
        result['maxSteps'] = number(data.get('maxSteps', 300), 'maxSteps', 1, 9999, True)
        if any(k in data for k in ('fmax', 'maxMove', 'spring', 'climbAfter')):
            raise ValueError('DS-AFIRには積分刻みstepSizeと接続距離thresholdを指定してください。ばね・CI・力の収束条件は使用しません。')
        config = data.get('dsafir', {})
        if not isinstance(config, dict) or set(config) - {'delta', 'stepSize', 'threshold', 'endpointImage'}:
            raise ValueError('DS-AFIRの設定が不正です。')
        result['dsafir'] = {
            'delta': number(config.get('delta', 1.5), 'DS-AFIRの駆動力 (eV/Å)', .0001, 50),
            'stepSize': number(config.get('stepSize', .1), 'DS-AFIRの積分刻み (Å)', .001, .2),
            'threshold': number(config.get('threshold', .12), '両端の接続距離 (Å)', .001, 1),
        }
        if cell and any(cell['pbc']):
            image_mode = config.get('endpointImage', 'nearest')
            if image_mode not in ('nearest', 'input'):
                raise ValueError('周期DS-AFIRの生成物像はnearestまたはinputを指定してください。')
            result['dsafir']['endpointImage'] = image_mode
        elif 'endpointImage' in config:
            raise ValueError('生成物の周期像は周期セルで指定してください。')
    else:
        step_default, step_limit = (10000 if mode == 'afir' else 100 if mode == 'lup' else 150), 10000
        for key, default, low, high, integer in [('maxSteps', step_default, 1, step_limit, True), ('fmax', .05, .00001, 10, False),
                ('spring', .1, .001, 10, False), ('maxMove', .03 if mode == 'lup' else .04, .001, .2, False), ('climbAfter', 5 if mode == 'lup' else 10, 0, 500, True)]:
            result[key] = number(data.get(key, default), key, low, high, integer)
    if mode in PATH_MODES and any(np.linalg.norm(images[i+1]-images[i]) < 1e-10 for i in range(len(images)-1)):
        raise ValueError('隣接構造が同一です。重複フレームを除いてください。')
    if mode == 'afir':
        result['afir'], result['atomIds'] = validate_afir(data, result)
    elif 'afir' in data:
        raise ValueError('afirはAFIR専用の入力項目です。')
    elif 'atomIds' in data:
        ids = data['atomIds']
        if not isinstance(ids, list) or len(ids) != len(symbols) or any(not isinstance(i, str) or not i or len(i)>200 for i in ids) or len(set(ids)) != len(ids):
            raise ValueError('全原子の一意なIDが必要です。')
        result['atomIds'] = ids[:]
    optimizer = data.get('optimizer', 'sella-prfo' if mode == 'ts' else 'lbfgs' if mode == 'lup' else 'fire')
    choices = ('sella-prfo', 'sella-rfo') if mode == 'ts' else ('fire', 'lbfgs', 'bfgs', 'staged', 'precon-lbfgs') if mode in ('optimize', 'scan') else ('fire', 'lbfgs', 'band-lbfgs') if mode == 'lup' else ('fire', 'band-lbfgs') if mode in ('neb', 'cineb') else ('fire',)
    if mode == 'dsafir':
        optimizer, choices = data.get('optimizer', 'ds-steepest'), ('ds-steepest',)
    if optimizer not in choices:
        raise ValueError('この操作では指定した最適化手法を使用できません。TSにはSella PRFO/RFOを指定してください。')
    if mode != 'md':
        result['optimizer'] = optimizer
    if mode == 'ts':
        result['trustRadius'] = number(data.get('trustRadius', .04), '初期信頼半径', .001, .2)
    elif 'trustRadius' in data:
        raise ValueError('trustRadiusはSella TS探索専用です。')
    vibration = data.get('vibrations')
    if mode == 'vibrations' and vibration is None:
        vibration = {}
    if vibration is not None:
        if mode not in ('ts', 'optimize', 'vibrations') or not isinstance(vibration, dict) or set(vibration)-{'delta','nfree','imaginaryThreshold','harmonicThermo'}:
            raise ValueError('振動解析設定が不正です。単一構造に対して指定してください。')
        if len(symbols)>200:
            raise ValueError('振動解析は最大200原子です（有限差分の計算回数に注意してください）。')
        nfree = number(vibration.get('nfree', 2), '有限差分点数', 2, 4, True)
        if nfree not in (2, 4):
            raise ValueError('有限差分点数は2または4です。')
        result['vibrations'] = dict(delta=number(vibration.get('delta', .001), '振動解析の変位幅', .0001, .1), nfree=nfree,
            imaginaryThreshold=number(vibration.get('imaginaryThreshold', 20), '虚振動の判定閾値', 0, 1000))
        if 'harmonicThermo' in vibration:
            thermo = vibration['harmonicThermo']
            if not (cell and any(cell['pbc'])) or not isinstance(thermo, dict) or set(thermo)-{'temperatureK','cutoffCM'}:
                raise ValueError('Γ点の調和振動寄与には周期セル、温度と下限波数を指定してください。')
            result['vibrations']['harmonicThermo'] = {
                'temperatureK': number(thermo.get('temperatureK',298.15), '振動温度 (K)', 1, 5000),
                'cutoffCM': number(thermo.get('cutoffCM',10.), '採用する正の振動数の下限 (cm⁻¹)', .001, 1000)}
    if mode in ('ts', 'irc') and cell and any(cell['pbc']) and len(symbols) == 1:
        raise ValueError('単原子の固定周期セルには並進以外の自由度がありません。スーパーセルを使用してください。')
    if 'fixedAtoms' in data:
        fixed = data['fixedAtoms']
        if not isinstance(fixed, list) or any(type(i) is not int or not 0 <= i < len(symbols) for i in fixed) or len(set(fixed)) != len(fixed):
            raise ValueError('fixedAtomsは重複のない0始まりの原子インデックス配列にしてください。')
        if fixed and mode not in FIXED_ATOM_MODES:
            raise ValueError('この計算モードには原子固定を指定できません。')
        if fixed and (mode in ('ts', 'vibrations', 'irc') or vibration is not None) and not (cell and any(cell['pbc'])):
            raise ValueError('固定原子を含むTS・振動解析・IRCには周期セルが必要です。')
        if fixed and mode in PATH_MODES:
            images = images.copy()
            normalize_band_anchors(images, fixed, cell)
            if 'pathSymmetry' in data and (set(symmetry.partner[fixed]) != set(fixed)
                    or force_max(symmetry.positions(images)[:, fixed] - images[:, fixed]) > 1e-12):
                raise ValueError('鏡映と併用する固定原子と座標は、鏡映操作で不変な組にしてください。')
            result['images'] = images.tolist()
        if len(fixed) == len(symbols):
            raise ValueError('全原子は固定できません。可動原子を1個以上残してください。')
        if fixed and mode == 'md':
            if md_needs_stress(result):
                raise ValueError('原子固定MDには固定セルのNVE・NVTを選び、圧力記録を解除してください。')
            velocity = result['md'].get('initialVelocitiesAngstromPerFs')
            if velocity is not None and any(any(velocity[i]) for i in fixed):
                raise ValueError('固定原子の初速度は全成分を0にしてください。')
            # The anchors break translational symmetry. A mobile atom can
            # exchange momentum with them; all its Cartesian components are thermal.
            result['md']['removeCOM'] = False
        result['fixedAtoms'] = sorted(fixed)
    if mode == 'dsafir':
        dsafir_product(result, images[0], images[1])
    if 'umaDevice' in data:
        if engine != 'uma':
            raise ValueError('umaDeviceはUMA専用です。')
        result['umaDevice'] = device_name(data['umaDevice'])
    if 'llmlip' in data:
        s = data['llmlip']
        if engine != 'llmlip' or not isinstance(s, dict) or set(s)-{'model', 'head', 'dtype', 'threads'}:
            raise ValueError('llmlipには登録モデル・head・dtype・threadsだけを指定してください。')
        if not isinstance(s.get('model'), str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', s['model']):
            raise ValueError('llmlipの登録モデルIDを指定してください。パスは受け付けません。')
        if s.get('dtype', 'float64') not in ('float64', 'float32'):
            raise ValueError('llmlipのdtypeはfloat64またはfloat32です。')
        if s.get('head') is not None and (not isinstance(s['head'], str) or not 1 <= len(s['head']) <= 100):
            raise ValueError('llmlipのhead指定が不正です。')
        result['llmlip'] = dict(s)
        if 'threads' in s:
            result['llmlip']['threads'] = number(s['threads'], 'CPUスレッド数', 1, 64, True)
    if 'solvation' in data:
        s = data['solvation']
        if engine != 'uma' or not isinstance(s, dict) or set(s) != {'model', 'solvent', 'device'}:
            raise ValueError('AnySolvはUMA専用です。model・solvent・deviceを指定してください。')
        if s['model'] not in ANYSOLV_MODELS or not isinstance(s['solvent'], str) or not 1 <= len(s['solvent']) <= 100:
            raise ValueError('AnySolvのモデル・溶媒指定が不正です。')
        result['solvation'] = {**s, 'device':device_name(s['device'])}
    if 'internalConstraints' in data:
        result['internalConstraints'] = validate_internal_constraints(data, result)
    if 'groupConstraints' in data:
        result['groupConstraints'] = validate_group_constraints(data['groupConstraints'], result)
    if mode == 'scan' or 'scan' in data:
        result['scan'] = validate_scan_settings(data, result)
    validate_advanced_optimization(data, result, engine, uma_task)
    validate_lup(data, result)
    if 'ciFmax' in data:
        if mode not in ('cineb', 'lup') or not result.get('lup', {}).get('climbing', True):
            raise ValueError('登坂ノードの力の閾値はCI-NEB・CI-String専用です。')
        result['ciFmax'] = number(data['ciFmax'], '登坂ノードの力の閾値', 1e-5, result['fmax'])
    if (mode in ('cineb', 'lup') and result.get('lup', {}).get('climbing', True)
            and result['climbAfter'] >= result['maxSteps']):
        raise ValueError('CI開始ステップは最大ステップ数より小さくしてください。')
    validate_adaptive_neb(data, result)
    validate_irc_settings(data, result)
    validate_thermochemistry_settings(data, result)
    if 'modelF' in data:
        if engine in ('llmlip', 'rdkit'):
            raise ValueError('このエンジンではModelFの2状態合成面は未対応です。')
        result['modelF'] = validate_model_f(data['modelF'], result, engine)
    return result


def validate_model_f(settings, data, engine):
    if not isinstance(settings, dict) or set(settings)-{'model','surface','alphaKJMol','multiplicities'}:
        raise ValueError('ModelFの設定が不正です。')
    if settings.get('model','amf')!='amf' or settings.get('surface','lower') not in ('lower','upper'):
        raise ValueError('ModelFはAMFのlower／upperを指定してください。')
    multiplicities=settings.get('multiplicities')
    if not isinstance(multiplicities,list) or len(multiplicities)!=2:
        raise ValueError('ModelFには2状態のスピン多重度が必要です。')
    electrons=sum(atomic_numbers[s] for s in data['symbols'])-data['charge']
    for m in multiplicities:
        number(m,'ModelFのスピン多重度',1,100 if engine=='uma' else 101,True)
        if electrons<m-1 or (electrons-m+1)%2:
            raise ValueError('ModelFの各状態で電子数とスピン多重度を一致させてください。')
    if multiplicities[0]!=data['multiplicity'] or multiplicities[0]==multiplicities[1]:
        raise ValueError('ModelFの状態1は計算条件の多重度と一致させ、状態2には異なる多重度を指定してください。')
    if 'thermochemistry' in data:
        raise ValueError('ModelF合成面では電子縮重度が一意でないため熱化学量は計算できません。振動解析のみを指定してください。')
    return {'model':'amf','surface':settings.get('surface','lower'),
            'alphaKJMol':number(settings.get('alphaKJMol',30),'ModelF α (kJ/mol)',0,10000),
            'multiplicities':[int(m) for m in multiplicities]}


def model_f_components(energy1, energy2, settings):
    """AMF eigenvalues and exact dE/dEi, including the gap-dependent coupling.

    U=alpha/2 exp(-(Delta/alpha)^2); dR/dDelta=Delta/R*(1-2 exp(-2t^2)).
    The latter is NOT the constant-coupling eigenvector population. No matrix
    diagonalization or numerical force differences are needed here.
    """
    e1,e2=float(energy1),float(energy2)
    if not math.isfinite(e1) or not math.isfinite(e2):raise ValueError('ModelFの状態エネルギーが非有限値です。')
    delta=e1-e2;alpha=settings['alphaKJMol']/KJ_MOL_PER_EV
    if not math.isfinite(delta):raise ValueError('ModelFの状態間エネルギー差が非有限値です。')
    if alpha>0 and abs(delta)<27*alpha:
        t=delta/alpha;decay=math.exp(-t*t);u=.5*alpha*decay
        radius=math.hypot(delta,alpha*decay)
        derivative=delta/radius*(1-2*decay*decay)
        shift=2*u*(u/(radius+abs(delta)))
    else:
        u=shift=0.;derivative=math.copysign(1.,delta) if delta else 0.
    sign=-1 if settings['surface']=='lower' else 1
    weight1=.5*(1+sign*derivative)
    return dict(state1EV=e1,state2EV=e2,gapEV=delta,couplingEV=u,
                lowerEV=min(e1,e2)-shift,upperEV=max(e1,e2)+shift,
                weight1=weight1,weight2=1-weight1)


class ModelFEngine:
    """Two isolated electronic states, one conservative model potential.

    CPU calculators have separate SCC caches. UMA shares immutable weights and
    keeps separate ASE atoms. AnySolv shares its resident process, switching the
    input spin explicitly before each state. UMA state evaluations are serial.
    """
    def __init__(self, data, config, directory):
        self.primary=None
        first,second=self.state_inputs(data)
        try:
            self.primary=make_calculator(first,config,directory)
            self.secondary=(self.primary.fork_state(second,config,directory) if hasattr(self.primary,'fork_state')
                            else make_calculator(second,config,directory))
            self._start(data)
        except BaseException:
            self.close();raise

    @staticmethod
    def state_inputs(data):
        base={k:v for k,v in data.items() if k!='modelF'}
        return tuple({**base,'multiplicity':m} for m in data['modelF']['multiplicities'])

    def _start(self,data):
        self.data=data;self.settings=copy.deepcopy(data['modelF']);self.records=OrderedDict()
        self.state_calls=[0,0];self.lock=threading.RLock()
        resume=data.get('_scanResume')
        if resume:
            if resume.get('modelF')!=self.settings:raise ValueError('保存したModelF条件が一致しません。')
            for i,p in enumerate(resume['images']):
                row={k:v[i] for k,v in resume.get('surfaceComponents',{}).items()}
                self.check_row(row,resume['energies'][i])
                self.records[self.key(p,energy=resume['energies'][i])]=row

    def reset(self,data,config,directory):
        first,second=self.state_inputs(data)
        self.primary.reset(first,config,directory)
        self.secondary=self.primary.fork_state(second,config,directory)
        self._start(data)

    def key(self,positions,lattice=None,energy=None):
        if lattice is None and self.data.get('cell'):lattice=self.data['cell']['vectors']
        raw=np.asarray(positions,dtype=np.float64).tobytes()
        if lattice is not None:raw+=np.asarray(lattice,dtype=np.float64).tobytes()
        # A repeated geometry can have slightly different SCC results on a
        # different lane/restart. Keep the pair belonging to each reported value.
        if energy is not None:raw+=np.float64(energy).tobytes()
        return hashlib.sha256(raw).digest()

    def _evaluate(self,index,positions,lattice=None):
        answers=[];components=[]
        for state,calculator in enumerate((self.primary,self.secondary)):
            try:
                answer=calculator(index,positions) if lattice is None else calculator.with_cell(index,positions,lattice)
                energy=float(answer[0]);force=np.asarray(answer[1],float)
                if not math.isfinite(energy) or force.shape!=np.shape(positions) or not np.isfinite(force).all():raise ValueError('エネルギー・力が不正です。')
                if lattice is not None and (np.shape(answer[2])!=(3,3) or not np.isfinite(answer[2]).all()):raise ValueError('応力が不正です。')
                answers.append((energy,force,*answer[2:]))
                components.append(copy.copy(calculator.components.get(calculator.key(positions),{})) if isinstance(calculator,SolvatedUMAEngine) else {})
                with self.lock:self.state_calls[state]+=1
            except Exception as error:
                message = f'ModelF 状態{state+1}（多重度{self.settings["multiplicities"][state]}）の評価に失敗しました。{error}'
                if isinstance(error, SCFConvergenceError):
                    with self.lock:
                        self.state_calls[state] += 1
                    raise SCFConvergenceError(message) from error
                raise ValueError(message) from error
        row=model_f_components(answers[0][0],answers[1][0],self.settings)
        if self.settings['alphaKJMol']/KJ_MOL_PER_EV==0 and abs(row['gapEV'])<=1e-12 and (not np.allclose(answers[0][1],answers[1][1],atol=1e-10,rtol=0) or (lattice is not None and not np.allclose(answers[0][2],answers[1][2],atol=1e-10,rtol=0))):
            raise ValueError('ModelF α=0の交差点では力が一意に定まりません。αを正の値にして再計算してください。')
        for state,component in enumerate(components):
            for name,value in component.items():row[f'state{state+1}{name.title()}EV']=value
        weight1,weight2=row['weight1'],row['weight2']
        answer=(row[self.settings['surface']+'EV'],weight1*answers[0][1]+weight2*answers[1][1])
        if lattice is not None:answer+= (weight1*np.asarray(answers[0][2])+weight2*np.asarray(answers[1][2]),)
        with self.lock:
            key=self.key(positions,lattice,answer[0]);self.records[key]=row;self.records.move_to_end(key)
            # A band stores only its latest evaluated geometries; do not retain
            # a million unused component rows for a 100-image, 10000-step path.
            if self.data['mode'] in (*PATH_MODES, 'md'):
                while len(self.records)>2048:self.records.popitem(last=False)
        return answer

    def __call__(self,index,positions):return self._evaluate(index,positions)
    def with_cell(self,index,positions,lattice):return self._evaluate(index,positions,lattice)

    def note_cache_hit(self,index,positions,energy,lattice=None):
        with self.lock:
            key=self.key(positions,lattice,energy)
            if key in self.records:self.records.move_to_end(key)

    def check_row(self,row,energy):
        try:
            expected=model_f_components(row['state1EV'],row['state2EV'],self.settings)
            if any(not math.isfinite(row[k]) or abs(row[k]-v)>1e-7 for k,v in expected.items()):raise ValueError('components')
            if not math.isfinite(energy) or abs(energy-expected[self.settings['surface']+'EV'])>1e-7:raise ValueError('surface')
            if self.data.get('solvation'):
                for state in (1,2):
                    gas,solvent=row[f'state{state}UmaEV'],row[f'state{state}SolvationEV']
                    if not math.isfinite(gas) or not math.isfinite(solvent) or abs(row[f'state{state}EV']-gas-solvent)>1e-7:raise ValueError('solvation')
        except (KeyError,TypeError,ValueError) as error:raise ValueError('ModelFの保存エネルギー成分が一致しません。') from error

    def annotate(self,result):
        result['modelF']=copy.deepcopy(self.settings)
        if 'positions' in result:
            lattice=result.get('cell',self.data.get('cell'))
            row=self.records[self.key(result['positions'],lattice['vectors'] if lattice else None,result['energy'])]
            self.check_row(row,result['energy']);result['surfaceComponents']=copy.copy(row)
        elif 'images' in result:
            rows=[]
            cells=result.get('cells')
            fixed_cell=result.get('cell') or self.data.get('cell')
            for i,p in enumerate(result['images']):
                lattice=(cells[i] if cells is not None else None) or fixed_cell
                key=self.key(p,lattice['vectors'] if isinstance(lattice,dict) else lattice,result['energies'][i])
                row=self.records.get(key)
                if row is None and self.data['mode'] == 'md':
                    # Sparse trajectory rows were validated at their sampling step.
                    stored = result.get('surfaceComponents', {})
                    row = {name:values[i] for name,values in stored.items()} if stored else None
                if row is None:raise ValueError('ModelFの両状態を評価済みの構造だけを保存できます。')
                # A fixed endpoint or stationary string node may go thousands
                # of evaluations without another calculator/cache invocation.
                # Pin the current band via normal LRU touches at each checkpoint.
                if self.data['mode'] in PATH_MODES:self.records.move_to_end(key)
                self.check_row(row,result['energies'][i]);rows.append(row)
            result['surfaceComponents']={key:[row[key] for row in rows] for key in (rows[0] if rows else ())}
        if 'trajectory' in result:self.annotate(result['trajectory'])

    def prepare_vibrations(self,positions):
        for state,calculator in enumerate((self.primary,self.secondary)):
            if hasattr(calculator,'prepare_vibrations'):
                calculator.prepare_vibrations(positions);self.state_calls[state]+=1

    def finish_vibrations(self):
        for calculator in (self.primary,self.secondary):
            if hasattr(calculator,'finish_vibrations'):calculator.finish_vibrations()

    def close(self):
        if self.primary is not None and hasattr(self.primary,'close'):self.primary.close()


def make_calculator(data,config,directory):
    if data.get('modelF'):return ModelFEngine(data,config,directory)
    cls=SolvatedUMAEngine if config.get('solvation') else {'tblite':TBLiteEngine,'gxtb':GXTBEngine,'uma':UMAEngine,'llmlip':LLMLIPEngine,'rdkit':RDKitEngine}[config['engine']]
    return cls(data,config,directory)


def validate_advanced_optimization(raw, data, engine, uma_task='omol'):
    active = any(raw.get(k) for k in ('fixedComponents','rigidGroups'))
    if active and (data['mode'] not in ('optimize','afir','scan') or data.get('vibrations')):
        raise ValueError('方向固定・剛体拘束はMIN・AFIR-MIN・スキャン専用です。')
    if 'fixedComponents' in raw:
        rows=raw['fixedComponents']; used=set()
        if not isinstance(rows,list) or len(rows)>len(data['symbols']):
            raise ValueError('方向固定の原子指定が不正です。')
        for row in rows:
            if (not isinstance(row,dict) or set(row)-{'atom','axes','basis'} or not {'atom','axes'} <= set(row) or type(row['atom']) is not int or
                not 0<=row['atom']<len(data['symbols']) or row['atom'] in used or not isinstance(row['axes'],list) or
                len(row['axes'])!=3 or any(type(x) is not bool for x in row['axes']) or not any(row['axes'])):
                raise ValueError('方向固定は原子とXYZの真偽値3個を指定してください。')
            if row.get('basis','cartesian') not in ('cartesian','fractional'):
                raise ValueError('方向固定の基底はCartesianまたは分率座標にしてください。')
            if row.get('basis')=='fractional' and not data.get('cell'):
                raise ValueError('分率座標の方向固定にはセルが必要です。')
            used.add(row['atom'])
        data['fixedComponents']=copy.deepcopy(rows)
    periodic_groups = bool(raw.get('rigidGroups') and data.get('cell') and any(data['cell']['pbc']))
    if periodic_groups:
        if raw.get('rigidGroupImages') != GROUP_IMAGE_CONVENTION:
            raise ValueError('周期セルの剛体には入力時の周期像を使います。rigidGroupImages に input-cartesian を指定してください。')
        data['rigidGroupImages'] = GROUP_IMAGE_CONVENTION
    elif 'rigidGroupImages' in raw:
        raise ValueError('rigidGroupImages は周期セルで剛体原子団を使う場合に指定してください。')
    if 'rigidGroups' in raw:
        groups=raw['rigidGroups']; used=set(); count=0
        if not isinstance(groups,list) or len(groups)>50:
            raise ValueError('剛体原子団は50個以下にしてください。')
        for g in groups:
            if (not isinstance(g,list) or not 2<=len(g)<=50 or any(type(i) is not int or not 0<=i<len(data['symbols']) for i in g)
                or len(set(g))!=len(g) or used.intersection(g)):
                raise ValueError('剛体原子団は重複しない2〜50原子を指定してください。')
            used.update(g);count+=len(g)*(len(g)-1)//2
        if count>1500:raise ValueError('剛体内の距離拘束は合計1500本以下にしてください。')
        data['rigidGroups']=copy.deepcopy(groups)
    if data.get('optimizer')=='staged' or 'stagedOptimization' in raw:
        if data['mode'] not in ('optimize','scan') or data.get('optimizer')!='staged':
            raise ValueError('段階最適化は通常MIN・スキャンでstagedを選択してください。')
        c=raw.get('stagedOptimization',{})
        if not isinstance(c,dict) or set(c)-{'switchForce','stallSteps'}:raise ValueError('段階最適化の条件が不正です。')
        data['stagedOptimization']={'switchForce':number(c.get('switchForce',.3),'切替力',data['fmax'],10),
            'stallSteps':number(c.get('stallSteps',15),'停滞判定ステップ',5,100,True)}
    c=raw.get('cellOptimization')
    if c is None:return
    if not isinstance(c,dict) or set(c)-{'mode','stressTolerance','pressureGPa','maxStrain','metric'}:
        raise ValueError('セル最適化の設定が不正です。')
    mode=c.get('mode','fixed')
    if mode not in ('fixed','isotropic','fixed_angles','a','b','c','ab','c_vector','full'):
        raise ValueError('未対応のセル自由度です。')
    if mode=='fixed':
        data['cellOptimization']={'mode':'fixed'};return
    cell_backend = engine in ('tblite', 'llmlip') or (engine == 'uma' and uma_task in UMA_STRESS_TASKS)
    if data['mode']!='optimize' or not cell_backend or not data.get('cell') or not all(data['cell']['pbc']):
        raise ValueError('可変セルMINには3方向周期セルと応力対応の計算エンジンが必要です。')
    if any(data.get(k) for k in ('fixedAtoms','fixedComponents','rigidGroups','groupConstraints','internalConstraints','vibrations')):
        raise ValueError('可変セルMINと原子・内部座標・重心・剛体拘束または振動解析の併用には対応していません。')
    if data.get('optimizer') not in ('fire','lbfgs'):raise ValueError('可変セルではFIREまたはL-BFGSを指定してください。')
    if c.get('metric','reference') not in ('reference','balanced'):raise ValueError('セルの計量が不正です。')
    data['cellOptimization']={'mode':mode,'metric':c.get('metric','reference'),'stressTolerance':number(c.get('stressTolerance',.001),'応力閾値 (eV/Å³)',1e-7,1),
        'pressureGPa':number(c.get('pressureGPa',0),'外圧 (GPa)',-100,1000),
        'maxStrain':number(c.get('maxStrain',.02),'最大対数ひずみ',.00001,.1)}


def group_distance_jacobian(positions, config):
    centers=group_centers(positions,config); matrix=group_coordinate_matrix({**config,'mode':'absolute'})
    rows=[]
    for i in range(len(centers)):
        for j in range(i+1,len(centers)):
            vector=centers[j]-centers[i];distance=np.linalg.norm(vector)
            if distance<1e-8:raise ValueError('重心が一致するため距離の微分を定義できません。')
            rows.append((vector/distance)@(matrix[j*3:j*3+3]-matrix[i*3:i*3+3]))
    return np.array(rows)


def serial_arrays(value):
    if isinstance(value,np.ndarray):return value.tolist()
    if isinstance(value,np.generic):return value.item()
    if isinstance(value,dict):return {str(k):serial_arrays(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [serial_arrays(v) for v in value]
    return value


def encode_restart(value):
    """Lossless numeric arrays; never pickle or executable object restoration."""
    if isinstance(value,np.ndarray):
        if value.dtype.kind not in 'biuf' or not np.isfinite(value).all():raise ValueError('再開配列が不正です。')
        return {'array':base64.b64encode(value.tobytes()).decode('ascii'),'shape':list(value.shape),'dtype':value.dtype.str}
    if isinstance(value,np.generic):return value.item()
    if isinstance(value,(tuple,list)):return [encode_restart(v) for v in value]
    if isinstance(value,dict):return {k:encode_restart(v) for k,v in value.items()}
    return value


def decode_restart(value):
    if isinstance(value,dict) and set(value)=={'array','shape','dtype'}:
        dtype=np.dtype(value['dtype']);shape=value['shape']
        if dtype.kind not in 'biuf' or dtype.itemsize>8 or not isinstance(shape,list) or len(shape)>4 or any(type(n) is not int or n<0 for n in shape):raise ValueError('再開配列が不正です。')
        size=math.prod(shape)*dtype.itemsize
        if size>128*1024*1024 or len(value['array'])>180*1024*1024:raise ValueError('再開配列が大きすぎます。')
        raw=base64.b64decode(value['array'],validate=True)
        if len(raw)!=size:raise ValueError('再開配列のサイズが一致しません。')
        array=np.frombuffer(raw,dtype=dtype).reshape(shape).copy()
        if not np.isfinite(array).all():raise ValueError('再開配列が不正です。')
        return array
    if isinstance(value,dict):return {k:decode_restart(v) for k,v in value.items()}
    if isinstance(value,list):return [decode_restart(v) for v in value]
    return value


def install_optimizer_state(optimizer, data, method):
    """Capture ASE's public restart payload plus FIRE's adaptive parameters.

    JSON only, no pickle, paths, or arbitrary attribute restoration. ASE version
    is checked even for locally saved jobs; the last *evaluated* state is saved.
    """
    from ase.io.jsonio import encode, decode
    import ase
    saved={'payload':None}
    optimizer.dump=lambda payload:saved.update(payload=json.dumps(encode_restart(payload),separators=(',',':'),allow_nan=False))
    resume=data.get('_optimizerResume')
    if resume:
        if resume.get('implementation')!='ase' or resume.get('aseVersion')!=ase.__version__ or resume.get('method')!=method:
            raise ValueError('保存した最適化状態の種類・ASEバージョンが一致しません。')
        if not np.allclose(resume['positions'],data['images'][0],atol=1e-10,rtol=0):
            raise ValueError('再開座標と最適化状態が一致しません。')
        if resume.get('payload') is not None:
            payload=decode_restart(json.loads(resume['payload'])) if resume.get('payloadEncoding')=='arrays-v1' else decode(resume['payload'],always_array=False)
            optimizer.load=lambda:payload;optimizer.read()
            saved['payload']=json.dumps(encode_restart(payload),separators=(',',':'),allow_nan=False)
        if method=='fire':
            for k in ('a','dt','Nsteps'):
                if k in resume.get('fire',{}):setattr(optimizer,k,resume['fire'][k])
        optimizer.maxstep=resume.get('maxstep',optimizer.maxstep)
    def snapshot():
        return {'schema':1,'implementation':'ase','aseVersion':ase.__version__,'method':method,
            'positions':optimizer.atoms.positions.tolist(),'payload':saved['payload'],'payloadEncoding':'arrays-v1',
            'maxstep':optimizer.maxstep,'fire':{k:getattr(optimizer,k) for k in ('a','dt','Nsteps') if hasattr(optimizer,k)}}
    return snapshot


def cell_geometry(reference, mode, q):
    """Row lattice vectors. Return lattice and exact derivatives dL/dq."""
    from scipy.linalg import expm, expm_frechet
    reference=np.asarray(reference,float);q=np.asarray(q,float)
    if mode=='full':
        bases=[]
        for i,j in ((0,0),(1,1),(2,2),(1,2),(0,2),(0,1)):
            b=np.zeros((3,3));b[i,j]=1;b[j,i]=1;bases.append(b)
        u=sum((x*b for x,b in zip(q,bases)),start=np.zeros((3,3)))
        return reference@expm(u),[reference@expm_frechet(u,b,compute_expm=False) for b in bases]
    if mode=='c_vector':
        lattice=reference.copy();lattice[2]=np.exp(q[0])*reference[2]+q[1]*reference[0]+q[2]*reference[1]
        derivatives=[]
        for v in (np.exp(q[0])*reference[2],reference[0],reference[1]):
            b=np.zeros((3,3));b[2]=v;derivatives.append(b)
        return lattice,derivatives
    masks={'isotropic':[[1,1,1]],'fixed_angles':np.eye(3).tolist(),'a':[[1,0,0]],'b':[[0,1,0]],'c':[[0,0,1]],'ab':[[1,1,0]]}[mode]
    scale=np.exp(q@np.array(masks));lattice=scale[:,None]*reference
    return lattice,[np.array(mask)[:,None]*lattice for mask in masks]


def cell_derivatives(lattice, derivatives, stress):
    strain=np.array([(np.linalg.solve(lattice,d)+np.linalg.solve(lattice,d).T)/2 for d in derivatives])
    basis=strain.reshape(len(strain),9);flat=np.asarray(stress).reshape(9)
    derivative=abs(np.linalg.det(lattice))*(basis@flat)
    projected=np.linalg.pinv(basis,rcond=1e-12)@(basis@flat)
    return derivative,float(np.max(np.abs(projected)))


def optimize_cell(data, calculate, progress=lambda p:None):
    if not hasattr(calculate,'with_cell'):raise ValueError('この計算エンジンからセル応力を取得できません。')
    config=data['cellOptimization'];mode=config['mode'];n=len(data['symbols'])
    resume=data.get('_optimizerResume')
    reference=np.array(resume['reference'] if resume else data['cell']['vectors'],float)
    scale=float(resume["scale"]) if resume and "scale" in resume else float(np.mean(np.linalg.norm(reference,axis=1)))*(math.sqrt(n) if config.get("metric")=="balanced" else 1.)
    size={'full':6,'fixed_angles':3,'c_vector':3}.get(mode,1)
    q=np.array(resume['q'] if resume else np.zeros(size),float)
    lattice,_=cell_geometry(reference,mode,q)
    x=np.array(data['images'][0])@np.linalg.inv(lattice)@reference
    y=np.concatenate((x.ravel(),q*scale));pressure=config['pressureGPa']/160.21766208
    velocity=np.array(resume['velocity'] if resume else np.zeros_like(y));dt=resume['dt'] if resume else .05
    alpha=resume['alpha'] if resume else .1;positive=resume['positive'] if resume else 0
    pairs=[(np.array(a),np.array(b)) for a,b in resume.get('pairs',[])] if resume else []
    previous_y=np.array(resume['previousY']) if resume and resume.get('previousY') is not None else None
    previous_g=np.array(resume['previousG']) if resume and resume.get('previousG') is not None else None
    trajectory={'images':[],'energies':[],'cells':[]};history=[];evaluations=0
    def evaluate(v):
        nonlocal evaluations
        coordinates=v[:3*n].reshape(n,3);qq=v[3*n:]/scale
        if np.max(np.abs(qq))>2:raise ValueError('セル変形が開始格子に対する範囲を超えました。')
        ll,dl=cell_geometry(reference,mode,qq);transform=np.linalg.solve(reference,ll);positions=coordinates@transform
        if not np.isfinite(ll).all() or np.linalg.cond(ll)>1e6 or abs(np.linalg.det(ll))<1e-6:
            raise ValueError('セルが退化しました。')
        cell={'vectors':ll.tolist(),'pbc':data['cell']['pbc']}
        if has_atomic_collision(positions,cell):raise ValueError('セル最適化中に原子衝突を検出しました。')
        energy,forces,stress=calculate.with_cell(0,positions,ll);evaluations+=1
        forces=np.array(forces);stress=np.array(stress)
        if forces.shape!=positions.shape or stress.shape!=(3,3) or not np.isfinite(forces).all() or not np.isfinite(stress).all() or not math.isfinite(energy):
            raise ValueError('有限のエネルギー・力・応力が必要です。')
        if not np.allclose(stress,stress.T,atol=1e-7,rtol=1e-5):raise ValueError('応力テンソルが非対称です。')
        dq,residual=cell_derivatives(ll,dl,stress+pressure*np.eye(3))
        gradient=np.concatenate(((-forces@transform.T).ravel(),dq/scale))
        return dict(energy=float(energy),enthalpy=float(energy+pressure*abs(np.linalg.det(ll))),forces=forces,stress=stress,
            residual=residual,gradient=gradient,positions=positions,cell=cell,lattice=ll,q=qq)
    current=evaluate(y)
    for step in range(data['maxSteps']+1):
        fmax=force_max(current['forces']);g=current['gradient'];converged=fmax<=data['fmax'] and current['residual']<=config['stressTolerance']
        state={'schema':1,'implementation':'cell','reference':reference.tolist(),'scale':scale,'q':current['q'].tolist(),
            'velocity':velocity.tolist(),'dt':dt,'alpha':alpha,'positive':positive,'pairs':serial_arrays(pairs),
            'previousY':serial_arrays(previous_y),'previousG':serial_arrays(previous_g)}
        trajectory['images'].append(current['positions'].tolist());trajectory['energies'].append(current['energy']);trajectory['cells'].append(current['cell'])
        row={'step':step,'fmax':fmax,'stressResidual':current['residual'],'energyEV':current['energy'],
             'enthalpyEV':current['enthalpy'],'volume':abs(np.linalg.det(current['lattice'])),'evaluations':evaluations}
        history.append(row)
        result=dict(mode='optimize',images=[current['positions'].tolist()],energies=[current['energy']],forces=[current['forces'].tolist()],
            cell=current['cell'],cells=[current['cell']],stresses=[current['stress'].tolist()],cellOptimization=config,
            stressResidual=current['residual'],enthalpies=[current['enthalpy']],imageFmax=[fmax],effectiveFmax=fmax,
            converged=converged,reason='converged' if converged else 'step_limit',steps=step,evaluations=evaluations,
            optimizer=data['optimizer'],optimizerState=state,trajectory=trajectory,history=history,
            climbingImage=None,maxTangentialStep=None,units={'length':'angstrom','energy':'eV','force':'eV/angstrom','stress':'eV/angstrom^3'})
        checkpoint={'positions':result['images'][0],'energy':current['energy'],'force':current['forces'].tolist(),'fmax':fmax,
            **{key:result[key] for key in ('cell','cells','stresses','cellOptimization','stressResidual','enthalpies','optimizerState')}}
        progress({**row,'checkpoint':checkpoint,**({'preview':{'step':step,'images':result['images'],'energies':result['energies'],'cell':result['cell'],'cells':result['cells']}} if data.get('livePreview') else {})})
        if converged or step==data['maxSteps']:return result
        if data['optimizer']=='fire':
            force=-g;power=float(velocity@force)
            if power>0:
                positive+=1
                if positive>5:dt=min(dt*1.1,.5);alpha*=.99
            else:velocity*=0;dt=max(dt*.5,1e-5);alpha=.1;positive=0
            velocity=(1-alpha)*velocity+alpha*np.linalg.norm(velocity)/max(np.linalg.norm(force),1e-30)*force
            velocity+=dt*force;direction=dt*velocity
        else:
            if previous_y is not None:
                displacement=y-previous_y;change=g-previous_g
                if displacement@change>1e-12:pairs=(pairs+[(displacement,change)])[-10:]
            direction=g.copy();coefficients=[]
            for a,b in reversed(pairs):
                c=float(a@direction/(a@b));coefficients.append(c);direction-=c*b
            factor=float(pairs[-1][0]@pairs[-1][1]/(pairs[-1][1]@pairs[-1][1])) if pairs else 1/70
            direction*=max(1e-8,min(factor,1.))
            for (a,b),c in zip(pairs,reversed(coefficients)):direction+=a*(c-float(b@direction/(a@b)))
            direction=-direction
            if direction@g>=0:pairs=[];direction=-g/70
        multiplier=min(1.,config['maxStrain']*scale/max(np.max(np.abs(direction[3*n:])),1e-30))
        accepted=None
        last_trial_error=None
        for _ in range(24):
            trial_y=y+multiplier*direction
            try:
                ll,_=cell_geometry(reference,mode,trial_y[3*n:]/scale)
                pp=trial_y[:3*n].reshape(n,3)@np.linalg.solve(reference,ll)
                if force_max(pp-current['positions'])>data['maxMove']+1e-12:
                    multiplier*=.5;continue
                trial=evaluate(trial_y)
            except ValueError as error:
                last_trial_error=error
                multiplier*=.5;continue
            if trial['enthalpy']<=current['enthalpy']+1e-4*multiplier*float(g@direction)+1e-12:
                accepted=trial;break
            multiplier*=.5
        if accepted is None:
            message='セル最適化の更新が停滞しました。最後の評価済み構造を保持します。'
            if last_trial_error is not None:
                raise ValueError(f'{message} 試行中のエラー: {last_trial_error}') from last_trial_error
            raise ValueError(message)
        previous_y=y.copy();previous_g=g.copy();y=trial_y;current=accepted
        if multiplier<1:velocity*=multiplier


def alpha_from_gamma(gamma):
    """Ar calibration; gamma in kJ/mol, returned alpha in eV/Å. Zero disables bias."""
    number(gamma, 'gamma', 0, 1000)
    if gamma == 0:
        return 0.
    t = gamma / 1.0061
    log_ratio = math.log1p(t / (math.sqrt(1+t)+1) / 2)
    return gamma / 96.48533288249877 / (3.8164 * 2**(-1/6) * -math.expm1(-log_ratio/6))


def validate_afir(data, normalized):
    c, ids = data.get('afir'), data.get('atomIds')
    if not isinstance(ids, list) or len(ids) != len(normalized['symbols']) or any(not isinstance(i, str) or not i or len(i)>200 for i in ids) or len(set(ids)) != len(ids):
        raise ValueError('AFIRには全原子の一意なIDが必要です。')
    allowed = {'schema', 'fragments', 'pairs', 'charge', 'multiplicity', 'maxSteps', 'fmax', 'maxMove'}
    if not isinstance(c, dict) or set(c) != allowed or c['schema'] != 'molecule-afir/1':
        raise ValueError('AFIR設定の形式が一致しません。')
    for key in ('charge', 'multiplicity', 'maxSteps', 'fmax', 'maxMove'):
        if type(c[key]) is bool or c[key] != normalized[key]:
            raise ValueError('AFIRと計算条件が一致しません: '+key)
    if len(ids)<2 or any(atomic_numbers[s]>96 for s in normalized['symbols']):
        raise ValueError('AFIRは2〜500原子、H〜Cmです。')
    if not isinstance(c['fragments'], list) or not 2 <= len(c['fragments']) <= 64 or not isinstance(c['pairs'], list) or not 1 <= len(c['pairs']) <= 128:
        raise ValueError('AFIRには2〜64原子団と1〜128ペアが必要です。')
    groups = {}
    for f in c['fragments']:
        if not isinstance(f, dict) or set(f) != {'id', 'label', 'atomIds'} or not isinstance(f['id'], str) or not f['id'] or f['id'] in groups or not isinstance(f['label'], str) or not f['label'].strip() or len(f['label'])>40:
            raise ValueError('フラグメントのID・名前が不正です。')
        a = f['atomIds']
        if not isinstance(a, list) or not a or any(not isinstance(i, str) or i not in ids for i in a) or len(set(a))!=len(a):
            raise ValueError('原子団の原子IDが不正です。')
        groups[f['id']] = tuple(sorted(ids.index(i) for i in a))
    seen = set()
    for p in c['pairs']:
        if not isinstance(p, dict) or set(p) != {'a','b','mode','gamma'} or not isinstance(p['a'], str) or not isinstance(p['b'], str) or p['a'] not in groups or p['b'] not in groups or p['mode'] not in ('attract','repel'):
            raise ValueError('AFIRペアが不正です。')
        a, b = groups[p['a']], groups[p['b']]
        key = tuple(sorted((a, b)))
        if set(a)&set(b) or key in seen:
            raise ValueError('ペア内の原子重複または同じペアの重複があります。')
        seen.add(key)
        alpha_from_gamma(p['gamma'])
    return copy.deepcopy(c), ids[:]


def prepare_afir(symbols, ids, config):
    """Compile immutable fragment topology once; all coordinate dependence stays live."""
    indices = {identifier:i for i, identifier in enumerate(ids)}
    groups = {f['id']:[indices[i] for i in f['atomIds']] for f in config['fragments']}
    radii = np.array([covalent_radii[atomic_numbers[s]] for s in symbols])
    terms = []
    for pair in config['pairs']:
        a, b = np.meshgrid(groups[pair['a']], groups[pair['b']], indexing='ij')
        a, b = a.ravel(), b.ravel()
        coefficient = alpha_from_gamma(pair['gamma'])*(1 if pair['mode']=='attract' else -1)
        terms.append((a, b, radii[a]+radii[b], coefficient))
    return terms


_metrics = ContextVar('resource_metrics', default=None)


def measured(name):
    def decorate(function):
        def call(*args, **kwargs):
            metrics = _metrics.get()
            if metrics is None:
                return function(*args, **kwargs)
            start = time.perf_counter()
            try:
                return function(*args, **kwargs)
            finally:
                metrics[name+'Seconds'] = metrics.get(name+'Seconds', 0.) + time.perf_counter()-start
                metrics[name+'Calls'] = metrics.get(name+'Calls', 0) + 1
        return call
    return decorate


@lru_cache(maxsize=32)
def reduced_mic_cell(vectors, periodic):
    # An inclined nonperiodic vector is not a translation of the periodic lattice.
    # Complete the periodic subspace orthogonally before wrapping displacements.
    cell = Cell(np.reshape(vectors, (3, 3))).uncomplete(periodic).complete()
    reduced, _ = minkowski_reduce(cell, pbc=periodic)
    return reduced


def mic_geometry(cell, pbc):
    reduced = reduced_mic_cell(tuple(np.asarray(cell).ravel()), tuple(pbc))
    return {'cell': reduced, 'pbc': pbc}


def find_mic(v, cell, pbc=True):
    return ase_find_mic(v, **mic_geometry(cell, np.broadcast_to(pbc, (3,))))


@lru_cache(maxsize=32)
def cell_search_geometry(vectors):
    lattice = np.array(vectors).reshape(3,3)
    inverse = np.linalg.inv(lattice)
    return inverse, float(np.linalg.norm(inverse, ord=2))


@measured('collision')
def has_atomic_collision(positions, cell=None, threshold=.1):
    """Conservative fractional-space broad phase, exact Cartesian MIC final test.

    ||dr @ inv(L)|| <= ||dr|| * ||inv(L)||. Wrapping only periodic fractional
    components cannot increase this lower-bound distance. Thus no short pair is
    discarded, including skew and partially periodic cells. Ill-conditioned
    cells fall back to bounded exhaustive candidate enumeration.
    """
    p = np.asarray(positions, float)
    if len(p) < 2:
        return False
    periodic = cell and any(cell['pbc'])
    if periodic:
        inverse, bound = cell_search_geometry(tuple(np.asarray(cell['vectors']).ravel()))
        fractional = p @ inverse
        mask = np.asarray(cell['pbc'], bool)
        padding = 1e-12 * (1 + np.max(np.abs(fractional)))
        fractional[:,mask] %= 1.
        fractional[:,mask] = np.where(fractional[:,mask]>=1.,0.,fractional[:,mask])
        radius = threshold*bound + padding
        if radius < .5:
            pairs = cKDTree(fractional, boxsize=np.where(mask, 1., 0.)).query_pairs(radius, output_type='ndarray')
            if not len(pairs): return False
            a,b = pairs.T
        else:
            a,b = np.triu_indices(len(p),1)
        # Bound MIC temporaries even for tiny/very skew cells.
        for start in range(0,len(a),4096):
            distances = find_mic(p[b[start:start+4096]]-p[a[start:start+4096]], cell['vectors'], cell['pbc'])[1]
            if np.any(distances < threshold): return True
        return False
    pairs = cKDTree(p).query_pairs(threshold*(1+1e-12), output_type='ndarray')
    if not len(pairs): return False
    a,b = pairs.T
    return bool(np.any(np.linalg.norm(p[a]-p[b],axis=1) < threshold))


def afir_bias(positions, symbols, ids, config, prepared=None, cell=None):
    terms = prepare_afir(symbols, ids, config) if prepared is None else prepared
    total, forces = 0., np.zeros_like(positions)
    for a, b, radius_sum, coefficient in terms:
        vectors = positions[a]-positions[b]
        if cell and any(cell['pbc']):
            # Limit the candidate-image arrays for large, skew periodic fragments.
            for start in range(0, len(vectors), 4096):
                block = vectors[start:start+4096]
                block[:] = find_mic(block, cell['vectors'], cell['pbc'])[0]
        distances = np.linalg.norm(vectors, axis=1)
        if np.min(distances)<.1:
            raise ValueError('AFIRの原子団に0.1 Å未満の衝突があります。')
        logw = 6*np.log(radius_sum/distances)
        weights = np.exp(logw-logw.max()); weights /= weights.sum()
        distance = float(weights@distances)
        total += coefficient*distance
        force = -(coefficient*weights*(-5+6*distance/distances)/distances)[:,None]*vectors
        np.add.at(forces, a, force); np.add.at(forces, b, -force)
    return total, forces


def dsafir_align(reactant, product):
    """Least-squares fit with fixed atom correspondence and det(R)=+1."""
    a = np.asarray(reactant, dtype=float)
    b = np.asarray(product, dtype=float)
    centered = b - b.mean(axis=0)
    u, _, vh = np.linalg.svd(centered.T @ (a - a.mean(axis=0)))
    if np.linalg.det(u @ vh) < 0:
        u[:, -1] *= -1
    return centered @ (u @ vh) + a.mean(axis=0)


def dsafir_product(data, reactant, product):
    """Choose a fixed laboratory frame and a continuous image for each endpoint atom."""
    cell = data.get('cell')
    fixed = data.get('fixedAtoms', [])
    if cell and any(cell['pbc']):
        displacement = product - reactant
        nearest, _ = find_mic(displacement, cell['vectors'], cell['pbc'])
        if data['dsafir'].get('endpointImage', 'nearest') == 'nearest':
            product = reactant + nearest
        else:
            product = product.copy()
        # A frozen site may be represented by different lattice translations.
        if fixed:
            product[fixed] = reactant[fixed] + nearest[fixed]
    elif fixed:
        product = product.copy()
    else:
        product = dsafir_align(reactant, product)
    if fixed:
        if not np.allclose(product[fixed], reactant[fixed], rtol=0., atol=1e-8):
            raise ValueError('DS-AFIRの両端で固定原子の位置を一致させてください。')
        product[fixed] = reactant[fixed]
    if np.linalg.norm(product - reactant) <= 1e-8:
        raise ValueError('端点の座標を対応させると同一です。異なる2構造を指定してください。')
    if np.max(np.abs(product)) > 1e4:
        raise ValueError('DS-AFIRの生成物座標が10000 Åの範囲を超えています。')
    return product


def dsafir_force(q, p, reference, physical_force, delta, diagnostics=None):
    """Maeda et al., JCC 39 (2018), Eqs. 6–10; force = -gradient.

    X and Y are held fixed when taking the derivative for this single
    descent direction. Norms and projections use the complete 3N vector.
    """
    toward_source = q - p
    gap = np.linalg.norm(toward_source)
    if gap == 0:
        raise ValueError('DS-AFIRの両探索点が一致しています。')
    direction = toward_source / gap
    offset = q - reference
    radius = np.linalg.norm(offset)
    weight = 1.
    if radius > 1e-12:
        radial = offset / radius
        z = max(0., radius / gap + np.vdot(direction, radial))
        weight = z / (1. + z)
        direction = weight * direction - (1. - weight) * radial
    length = np.linalg.norm(direction)
    if length < 1e-14:
        raise ValueError('DS-AFIRの人工力の方向を決定できません。')
    unit = direction / length
    correction = delta + np.vdot(physical_force, unit)
    if diagnostics is not None:
        x = correction / length
        diagnostics.update(x=float(x), y=float(weight),
                           artificialEnergyEV=float(x * (weight * gap - (1. - weight) * radius)))
    return physical_force - correction * unit


def dsafir_result(data, frames, reason):
    """Reassemble chronological, individually evaluated frames in A→B order."""
    left = [f for f in frames if f['side'] == 'reactant']
    right = [f for f in frames if f['side'] == 'product']
    gap = float(np.linalg.norm(np.subtract(left[-1]['positions'], right[-1]['positions'])))
    connected = gap <= data['dsafir']['threshold']
    ordered = left + right[::-1]
    return dict(mode='dsafir', optimizer='ds-steepest', cell=data.get('cell'), steps=len(frames)-2,
                evaluations=len(frames), converged=connected, reason=reason,
                dsafir={**data['dsafir'], 'gap':gap, 'connected':connected, 'joinIndex':len(left)-1},
                fixedAtoms=data.get('fixedAtoms', []),
                images=[f['positions'] for f in ordered], energies=[f['energy'] for f in ordered],
                forces=[f['force'] for f in ordered], imageFmax=[f['fmax'] for f in ordered],
                history=[f['advance'] for f in frames if 'advance' in f],
                **({'atomIds':data['atomIds']} if 'atomIds' in data else {}),
                **checkpoint_components(ordered),
                units={'length':'angstrom', 'energy':'eV', 'force':'eV/angstrom'})


def dsafir_search(data, calculate, progress):
    settings = data['dsafir']
    a, b = np.asarray(data['images'], dtype=float)
    fronts = [a, dsafir_product(data, a, b)]
    mobile = np.ones(len(a), dtype=bool)
    mobile[data.get('fixedAtoms', [])] = False
    references = fronts.copy()
    branches = [[], []]
    frames = []
    forces = [None, None]
    names = ('reactant', 'product')

    def evaluate(side, positions, advance=None):
        if not np.isfinite(positions).all() or np.max(np.abs(positions)) > 1e4:
            raise ValueError('DS-AFIR探索点の座標が範囲外です。')
        if has_atomic_collision(positions, data.get('cell')):
            raise ValueError('DS-AFIR探索中に0.1 Å未満の原子衝突を検出しました。積分刻みを小さくしてください。')
        energy, force = calculate(side, positions)
        force = np.asarray(force, dtype=float)
        if not np.isfinite(energy) or force.shape != positions.shape or not np.isfinite(force).all():
            raise ValueError('DS-AFIR探索点のエネルギー・力が不正です。')
        frame = dict(side=names[side], positions=positions.tolist(), energy=float(energy),
                     force=force.tolist(), fmax=force_max(force))
        if advance is not None:
            frame['advance'] = advance
        frames.append(frame)
        branch = branches[side]
        branch.append(frame)
        if len(branch) >= 3 and branch[-3]['energy'] >= branch[-2]['energy'] < energy:
            references[side] = fronts[side]
        fronts[side], forces[side] = positions, force
        return frame

    # Reuse one engine/SCC evaluation lane per side throughout the search.
    first = evaluate(0, fronts[0])
    progress({'phase':'dsafir', 'side':names[0], 'step':0, 'evaluations':1, 'checkpoint':first})
    frame = evaluate(1, fronts[1])
    for step in range(data['maxSteps']+1):
        gap = float(np.linalg.norm(fronts[0] - fronts[1]))
        connected = gap <= settings['threshold']
        report = dict(phase='dsafir', side=frame['side'], step=step, gap=gap,
                      evaluations=len(frames), checkpoint=frame)
        if data.get('livePreview'):
            tips = [side[-1] for side in branches]
            report['preview'] = dict(step=step, mode='dsafir', images=[f['positions'] for f in tips],
                                     energies=[f['energy'] for f in tips],
                                     dsafir={**settings, 'gap':gap, 'connected':connected, 'joinIndex':0})
        progress(report)
        if connected or step == data['maxSteps']:
            return dsafir_result(data, frames, 'connected' if connected else 'step_limit')
        # On an exactly flat surface, break energy ties by advancing the
        # shorter branch; otherwise always advance the lower-energy frontier.
        side = min(range(2), key=lambda i: (branches[i][-1]['energy'], len(branches[i])))
        energy = branches[side][-1]['energy']
        advance = dict(step=step+1, side=names[side], gapBefore=gap, physicalEnergyEV=energy)
        effective = dsafir_force(fronts[side][mobile], fronts[1-side][mobile], references[side][mobile],
                                 forces[side][mobile], settings['delta'], advance)
        advance['biasedEnergyEV'] = energy + advance['artificialEnergyEV']
        length = np.linalg.norm(effective)
        if not math.isfinite(length) or length == 0:
            raise ValueError('DS-AFIRの積分方向が不正です。')
        # First-order, normalized Cartesian steepest descent (not GRRM's LQA).
        # Leave distinct nodes at the seam, even if a large requested step
        # points exactly down the separation vector. NEB/LUP need a tangent.
        step_length = min(settings['stepSize'], gap - .5 * settings['threshold'])
        positions = fronts[side].copy()
        positions[mobile] += step_length * (effective / length)
        frame = evaluate(side, positions, advance)


def safe_fire_positions(origin, trial, cell):
    """Backtrack a single, already step-limited FIRE proposal before force evaluation."""
    if not np.isfinite(trial).all() or np.max(np.abs(trial)) > 1e4:
        raise ValueError('座標が数値範囲を超えました。初期構造を確認してください。')
    if not has_atomic_collision(trial, cell):
        return trial, False
    displacement = trial-origin
    for exponent in range(1, 8):
        candidate = origin + (0.5**exponent)*displacement
        if not has_atomic_collision(candidate, cell):
            return candidate, True
    raise ValueError('FIREの変位を縮小しても0.1 Å未満の原子衝突を解消できません。最後の評価済み構造を保持しています。')


def afir_relax(data, calculate, progress=lambda p:None):
    """FIRE minimizes physical energy plus independent pair biases; no TS claim."""
    positions = np.array(data['images'][0], dtype=float)
    fixed, anchors = data.get('fixedAtoms', []), positions.copy()
    velocity = np.zeros_like(positions)
    dt, mix, positive = .05, .1, 0
    resumed=data.get('_optimizerResume')
    if resumed:
        if resumed.get('implementation')!='afir':raise ValueError('AFIR再開状態の形式が不正です。')
        velocity=np.array(resumed['velocity']);dt=resumed['dt'];mix=resumed['mix'];positive=resumed['positive']
    result = dict(schema='molecule-afir-trajectory/1', mode='afir', atomIds=data['atomIds'],
        images=[], energies=[], biasEnergies=[], biasedEnergies=[], forces=[], imageFmax=[], physicalFmax=[], history=[],
        validation='biased-trajectory-not-ts', converged=False, reason='step_limit',
        units={'length':'angstrom','energy':'eV','force':'eV/angstrom'})
    bias_terms = prepare_afir(data['symbols'], data['atomIds'], data['afir'])
    if has_atomic_collision(positions, data.get('cell')):
        raise ValueError('AFIR探索中に0.1 Å未満の原子衝突を検出しました。')
    for step in range(data['maxSteps']+1):
        energy, force = calculate(0, positions)
        force = np.asarray(force, dtype=float)
        if not math.isfinite(energy) or force.shape!=positions.shape or not np.isfinite(force).all():
            raise ValueError('物理計算から有限のエネルギー・力を取得できません。')
        bias, artificial = afir_bias(positions, data['symbols'], data['atomIds'], data['afir'], bias_terms, data.get('cell'))
        effective = force+artificial
        effective[fixed] = 0
        constraint_correction = effective - force - artificial
        fmax = float(np.linalg.norm(effective, axis=1).max())
        result['images'].append(positions.tolist()); result['energies'].append(float(energy))
        result['biasEnergies'].append(bias); result['biasedEnergies'].append(float(energy+bias))
        result['forces'].append(force.tolist()); result['imageFmax'].append(fmax)
        result['physicalFmax'].append(float(np.linalg.norm(force, axis=1).max()))
        result.update(steps=step, evaluations=step+1, effectiveFmax=fmax)
        summary = {'step':step, 'fmax':fmax, 'rmsForce':float(np.sqrt(np.mean(np.sum(effective**2, axis=-1)))),
            'physicalFmax':result['physicalFmax'][-1], 'energies':[float(energy)], 'energyEV':float(energy), 'biasEnergyEV':bias,
            'energyChangeEV':0. if step == 0 else float(energy-result['energies'][-2]),
            'maxDisplacement':0. if step == 0 else force_max(positions-np.array(result['images'][-2])),
            'componentFmax':{'physical':force_max(force), 'artificial':force_max(artificial),
                             'constraintCorrection':force_max(constraint_correction), 'effective':fmax}}
        result['history'].append(summary)
        # Save the FIRE state before the next unevaluated step.
        state={'schema':1,'implementation':'afir','velocity':velocity.tolist(),'dt':dt,'mix':mix,'positive':positive}
        result['optimizerState']=state
        progress({**summary,
                  'checkpoint':{'optimizerState':state,'positions':positions.tolist(), 'force':force.tolist(),
                    'energy':float(energy), 'bias':bias, 'fmax':fmax, 'physicalFmax':result['physicalFmax'][-1], 'diagnostic':summary}})
        if fmax<=data['fmax']:
            result.update(converged=True, reason='converged'); break
        if step==data['maxSteps']:
            break
        velocity += dt*effective
        if float(np.vdot(velocity, effective))>0:
            positive += 1
            if positive>5:
                dt=min(dt*1.1,.5); mix*=.99
            velocity=(1-mix)*velocity+mix*effective*np.linalg.norm(velocity)/max(np.linalg.norm(effective),1e-300)
        else:
            positive=0; dt*=.5; mix=.1; velocity.fill(0)
        displacement=dt*velocity
        displacement *= min(1., data['maxMove']/max(float(np.linalg.norm(displacement,axis=1).max()),1e-300))
        trial = positions + displacement
        trial[fixed] = anchors[fixed]
        positions, reduced = safe_fire_positions(positions, trial, data.get('cell'))
        velocity[fixed] = 0
        if reduced:
            velocity.fill(0.)
            dt, mix, positive = max(1e-5, .5*min(dt, .05)), .1, 0
    result['fixedAtoms'] = fixed
    result['forceComponents'] = {key:[value.tolist()] for key, value in
        {'physical':force, 'artificial':artificial, 'constraintCorrection':constraint_correction, 'effective':effective}.items()}
    result['forceComponentImageIndices'] = [len(result['images'])-1]
    return result


def validate_lup(data, normalized):
    """Projected Cartesian string with arclength redistribution and optional climbing."""
    if normalized['mode'] != 'lup':
        if 'lup' in data:
            raise ValueError('lup設定はLUP系（CI-String）専用です。')
        return
    settings = data.get('lup', {})
    if (not isinstance(settings, dict) or set(settings) - {'redistributeEvery', 'redistributionTolerance', 'climbing'}
            or type(settings.get('climbing', True)) is not bool):
        raise ValueError('LUP系の再分布設定が不正です。')
    normalized['lup'] = {
        'redistributeEvery': number(settings.get('redistributeEvery', 5), '弧長再分布の間隔', 1, 100, True),
        'redistributionTolerance': number(settings.get('redistributionTolerance', .001), '再分布残差の収束閾値', .00001, .1),
    }
    if settings.get('climbing') is False:
        normalized['lup']['climbing'] = False


def validate_adaptive_neb(data, normalized):
    """Validate adaptive band settings; IDs survive insertion and continuation."""
    count = len(normalized['images'])
    if 'nodeIds' in data:
        ids = data['nodeIds']
        if (normalized['mode'] not in PATH_MODES or not isinstance(ids, list) or len(ids) != count
                or any(not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value) for value in ids)
                or len(set(ids)) != count):
            raise ValueError('nodeIdsは経路の各ノードに対応する一意な英数字IDにしてください。')
        normalized['nodeIds'] = ids[:]
    if 'adaptiveNEB' in data:
        settings = data['adaptiveNEB']
        if (normalized['mode'] not in ('cineb', 'lup') or not isinstance(settings, dict)
                or set(settings) - {'enabled', 'maxImages', 'interval', 'maxSpacing', 'energyGap'}
                or type(settings.get('enabled', True)) is not bool):
            raise ValueError('自動ノード追加はCI-NEB・LUP系専用です。設定を確認してください。')
        normalized['adaptiveNEB'] = {
            'enabled': settings.get('enabled', True),
            'maxImages': number(settings.get('maxImages', max(30, count)), '最大ノード数', count, 100, True),
            'interval': number(settings.get('interval', 10), 'ノード追加の確認間隔', 1, 10000, True),
            'maxSpacing': number(settings.get('maxSpacing', .5), '原子RMS変位の上限', .01, 20),
            'energyGap': number(settings.get('energyGap', .2), '隣接エネルギー差の上限', .0001, 100),
        }
    if 'pathSplit' in data:
        settings = data['pathSplit']
        if (normalized['mode'] not in PATH_MODES or not isinstance(settings, dict)
                or set(settings) - {'enabled', 'prominence', 'minSeparation', 'smoothingWindow'}
                or type(settings.get('enabled', True)) is not bool):
            raise ValueError('経路分割の設定が不正です。')
        window = number(settings.get('smoothingWindow', 3), '平滑化窓', 1, 21, True)
        if window % 2 != 1:
            raise ValueError('平滑化窓は1〜21の奇数にしてください。')
        normalized['pathSplit'] = {
            'enabled': settings.get('enabled', True),
            'prominence': number(settings.get('prominence', .05), '谷の突出度', 0, 100),
            'minSeparation': number(settings.get('minSeparation', 2), '分割点の最小間隔', 2, 99, True),
            'smoothingWindow': window,
        }
    return normalized


def path_segments(energies, physical, node_ids, settings, fmax, fixed=()):
    """Suggest minima boundaries; a profile minimum is not a verified intermediate.

    The moving mean only selects valleys. Original energies and coordinates are
    retained. Plateaus have one centre; topographic prominence rejects ripples.
    """
    values = np.asarray(energies, float)
    half = settings['smoothingWindow'] // 2
    smooth = np.array([np.mean(values[max(0, i-half):min(len(values), i+half+1)])
                       for i in range(len(values))])
    # Smoothing cannot change the actual endpoint reference energies.
    smooth[0], smooth[-1] = values[0], values[-1]
    candidates, i = [], 1
    while i < len(values)-1:
        end = i
        while end+1 < len(values)-1 and abs(smooth[end+1]-smooth[i]) < 1e-12:
            end += 1
        centre = (i+end)//2
        if smooth[i] < smooth[i-1] and smooth[end] < smooth[end+1]:
            left, right = i-1, end+1
            while left > 0 and smooth[left] >= smooth[i]:
                left -= 1
            while right < len(values)-1 and smooth[right] >= smooth[i]:
                right += 1
            prominence = min(float(np.max(smooth[left:i])), float(np.max(smooth[end+1:right+1]))) - float(smooth[i])
            if prominence >= settings['prominence']:
                # A moving mean may put its valley centre on a raw maximum.
                # Split only at an actual unsmoothed local minimum nearby.
                raw_minima = []
                for candidate in range(max(1, i-half), min(len(values)-1, end+half+1)):
                    raw_left = raw_right = candidate
                    while raw_left > 0 and abs(values[raw_left-1]-values[candidate]) < 1e-12:
                        raw_left -= 1
                    while raw_right < len(values)-1 and abs(values[raw_right+1]-values[candidate]) < 1e-12:
                        raw_right += 1
                    if (raw_left > 0 and raw_right < len(values)-1
                            and values[candidate] < values[raw_left-1] and values[candidate] < values[raw_right+1]):
                        raw_minima.append(candidate)
                if raw_minima:
                    selected = min(raw_minima, key=lambda index: (float(values[index]), abs(index-centre), index))
                    candidates.append((prominence, selected))
        i = end+1
    separation = settings['minSeparation']
    chosen = [0, len(values)-1]
    prominence_by_index = {}
    for prominence, index in sorted(candidates, reverse=True):
        if all(abs(index-existing) >= separation for existing in chosen):
            chosen.append(index)
            prominence_by_index[index] = prominence
    chosen.sort()
    force_values = [force_max(force) for force in physical]
    mobile_values = ([force_max(np.delete(force, fixed, axis=0)) for force in physical]
                     if fixed else force_values)
    minima = [{'index': index, 'nodeId': node_ids[index], 'energyEV': float(values[index]),
               'smoothedEnergyEV': float(smooth[index]), 'prominenceEV': prominence_by_index[index],
               'physicalFmax': force_values[index], 'stationaryCandidate': mobile_values[index] <= fmax,
               **({'mobileFmax': mobile_values[index]} if fixed else {})}
              for index in chosen[1:-1]]
    segments = [{'start': start, 'end': end,
                 'needsEndpointOptimization': mobile_values[start] > fmax or mobile_values[end] > fmax}
                for start, end in zip(chosen, chosen[1:])]
    return {'schema': 'molecule-path-segments/1', 'settings': settings.copy(), 'indices': chosen,
            'minima': minima, 'segments': segments,
            'note': 'エネルギーの谷に基づく分割候補です。物理力が未収束の端点はMINで緩和してからCI-NEBを再実行してください。'}


def adaptive_intervals(images, energies, settings):
    """Rank unresolved intervals by atom RMS displacement or absolute energy gap."""
    spacing = np.sqrt(np.mean(np.sum(np.diff(images, axis=0)**2, axis=-1), axis=-1))
    gaps = np.abs(np.diff(energies))
    scores = np.maximum(spacing/settings['maxSpacing'], gaps/settings['energyGap'])
    return sorted((i for i in range(len(scores)) if scores[i] > 1+1e-12),
                  key=lambda i: (-float(scores[i]), i))


def safe_band_midpoint(left, right, cell=None):
    """Linear interpolation never silently introduces a <0.1 Å atom collision."""
    point = (left+right)*.5
    if has_atomic_collision(point, cell):
        return None
    if np.linalg.norm(point-left) < 1e-10 or np.linalg.norm(right-point) < 1e-10:
        return None
    return point


class MirrorPath:
    """A common, fixed affine reflection plane and a user-defined atom permutation."""

    def __init__(self, spec, symbols, images, relax_ends, plane=None):
        if (not isinstance(spec, dict) or spec.get('type') != 'mirror' or 'pairs' not in spec
                or set(spec) - {'type', 'pairs', 'maxInitialCorrection'}):
            raise ValueError('pathSymmetryにはmirrorと原子対の配列を指定してください。')
        self.max_initial_correction = number(spec.get('maxInitialCorrection', .05), '鏡映による初期補正の上限 (Å)', 0, 2.)
        pairs = spec['pairs']
        if not isinstance(pairs, list) or not 1 <= len(pairs) <= len(symbols)//2:
            raise ValueError('鏡映で入れ替わる原子対を1組以上指定してください。')
        self.partner = np.arange(len(symbols))
        for pair in pairs:
            if (not isinstance(pair, list) or len(pair) != 2 or
                    any(type(i) is not int or not 0 <= i < len(symbols) for i in pair)):
                raise ValueError('鏡映の原子対は0始まりの原子番号2個で指定してください。')
            i, j = pair
            if i == j or self.partner[i] != i or self.partner[j] != j or symbols[i] != symbols[j]:
                raise ValueError('鏡映の原子対には同じ元素の別々の原子を重複なく指定してください。')
            self.partner[i], self.partner[j] = j, i
        self.relax_ends = relax_ends
        if plane is not None:
            self.origin = np.array(plane['origin'], float)
            self.normal = np.array(plane['normal'], float)
            if (self.origin.shape != (3,) or self.normal.shape != (3,) or
                    not np.isfinite(self.origin).all() or abs(np.linalg.norm(self.normal)-1) > 1e-12
                    or not np.isfinite(self.normal).all()):
                raise ValueError('保存された鏡映面を読み込めません。')
            return
        # Fixed ends define the frame independently of perturbations of interior images.
        fit = images if relax_ends else images[[0, -1]]
        self.origin = fit.mean(axis=(0, 1))
        exchanged = fit[:, self.partner]
        midpoints = ((fit + exchanged)*.5 - self.origin).reshape(-1, 3)
        differences = ((fit - exchanged)*.5).reshape(-1, 3)
        # Minimize sum |n·midpoint|² + |difference|² - |n·difference|² over unit n.
        eigenvalues, axes = np.linalg.eigh(midpoints.T@midpoints - differences.T@differences)
        if eigenvalues[1] - eigenvalues[0] < 1e-12:
            raise ValueError('指定した原子対から鏡映面を一意に決められません。')
        self.normal = axes[:, 0]

    def vectors(self, vectors):
        partner = vectors[..., self.partner, :]
        return .5*(vectors + partner) - (partner@self.normal)[..., None]*self.normal

    def positions(self, images):
        return self.origin + self.vectors(images - self.origin)

    def initial_band(self, images):
        projected = self.positions(images)
        correction = np.linalg.norm(projected - images, axis=-1)
        intervals = np.diff(projected, axis=0).reshape(len(images)-1, -1)
        if not self.relax_ends:
            endpoint_error = float(correction[[0, -1]].max())
            if endpoint_error > 1e-6:
                raise ValueError(f'固定端点の鏡映誤差は{endpoint_error} Åで、許容値1e-6 Åを超えています。原子対と両端の向きを確認してください。')
            projected[[0, -1]] = images[[0, -1]]
            correction = correction[1:-1]
        maximum = float(correction.max())
        # A zero limit accepts exact symmetry up to the precision of the input coordinate frame.
        roundoff = 32 * np.finfo(float).eps * max(1., float(np.max(np.abs(images))))
        if maximum > self.max_initial_correction + roundoff:
            raise ValueError(f'鏡映面への初期補正には最大{maximum} Åが必要です。設定した上限は{self.max_initial_correction} Åです。原子対と全構造の向き・位置を確認してください。')
        if any(has_atomic_collision(image) for image in projected):
            raise ValueError('鏡映面への射影後に0.1 Å未満の原子衝突があります。')
        if np.any(np.linalg.norm(intervals, axis=1) < 1e-10):
            raise ValueError('鏡映面への射影後に隣接ノードが重複します。')
        return projected, maximum


def band_force_components(images, energies, physical, mode, spring, climbing, fixed=(), tangents=None, relax_endpoints=False, allowed=None):
    """An additive decomposition of the actual optimizer force, in eV/Å."""
    removal, springs, correction, constraints = (np.zeros_like(physical) for _ in range(4))
    band_physical = physical if allowed is None else allowed
    perpendicular_force = band_physical.copy()
    if mode in PATH_MODES:
        if not relax_endpoints:
            constraints[[0, -1]] = -band_physical[[0, -1]]
        # The transverse residual describes only interior nodes. Endpoints
        # always have their own unprojected physical residual.
        perpendicular_force[[0, -1]] = 0
        if tangents is None:
            tangents = band_tangents(images, energies)
        tau = tangents[1:-1]
        # Each dot product spans *all* mobile Cartesian coordinates of one image.
        projected = np.sum(band_physical[1:-1] * tau, axis=(1, 2), keepdims=True) * tau
        perpendicular_force[1:-1] -= projected
        removal[1:-1] = -projected
        if mode in ('neb', 'cineb'):
            distances = np.linalg.norm(np.diff(images.reshape(len(images), -1), axis=0), axis=1)
            springs[1:-1] = spring * np.diff(distances)[:, None, None] * tau
        if climbing is not None:
            correction[climbing] = 2 * removal[climbing]
            removal[climbing] = 0.
            springs[climbing] = 0.
    effective = band_physical+removal+springs+correction+constraints
    if allowed is not None:
        constraints += allowed - physical
    if fixed:
        constraints[:, fixed, :] -= effective[:, fixed, :]
        effective[:, fixed, :] = 0
    components = {'physical': physical, 'tangentRemoval': removal, 'spring': springs,
                  'climbingCorrection': correction, 'constraintCorrection': constraints, 'effective': effective}
    active_forces = effective[1:-1] if mode in PATH_MODES and not relax_endpoints else effective
    if fixed:
        active_forces = np.delete(active_forces, fixed, axis=1)
    maxima = {name: force_max(value) for name, value in components.items()}
    diagnostics = {'physicalFmax': maxima['physical'], 'effectiveFmax': maxima['effective'],
                   'rmsForce': float(np.sqrt(np.mean(np.sum(active_forces**2, axis=-1)))),
                   'perpendicularFmax': force_max(perpendicular_force), 'springFmax': maxima['spring'],
                   'climbingFmax': maxima['climbingCorrection'], 'componentFmax': maxima}
    if mode in ('cineb', 'lup'):
        diagnostics.update(endpointPhysicalFmax=[force_max(physical[i]) for i in (0, -1)],
                           climbingPhysicalFmax=force_max(physical[climbing]) if climbing is not None else None,
                           climbingBracketed=climbing_peak_bracketed(energies, climbing) if climbing is not None else None)
    if allowed is not None:
        diagnostics['fixedReactionFmax' if fixed else 'symmetryRemovedFmax'] = force_max(physical - allowed)
        if mode in ('cineb', 'lup'):
            diagnostics.update(endpointAllowedFmax=[force_max(allowed[i]) for i in (0, -1)],
                               climbingAllowedFmax=force_max(allowed[climbing]) if climbing is not None else None)
    return components, diagnostics


def tangent(images, energies, i):
    """Improved energy-weighted tangent (Henkelman & Jónsson, 2000), in 3N.

    Use continuous/unwrapped Cartesian coordinates, including fixed-cell paths.
    Do not independently wrap atoms between images: that can change winding.
    """
    forward, backward = images[i+1] - images[i], images[i] - images[i-1]
    e0, e1, e2 = energies[i-1:i+2]
    if e2 > e1 > e0:
        vector = forward
    elif e2 < e1 < e0:
        vector = backward
    else:
        high, low = sorted((abs(e2-e1), abs(e0-e1)), reverse=True)
        # Only the ratio affects direction. A small *energy* difference must
        # not trigger the geometric fallback for nondegenerate coordinates.
        if high:
            high, low = 1., low / high
        vector = forward * (high if e2 > e0 else low) + backward * (low if e2 > e0 else high)
    length = np.linalg.norm(vector)
    if length < 1e-12:
        nf, nb = np.linalg.norm(forward), np.linalg.norm(backward)
        vector = forward / max(nf, 1e-15) + backward / max(nb, 1e-15)
        length = np.linalg.norm(vector)
        if length < 1e-12:
            vector = forward if nf >= nb else backward
            length = np.linalg.norm(vector)
    if length < 1e-12:
        raise ValueError('接線を定義できない重複構造があります。経路を作り直してください。')
    return vector / length


def perpendicular(vector, unit_tangent):
    return vector - np.sum(vector * unit_tangent) * unit_tangent


def climbing_peak_bracketed(energies, index):
    """Require a downhill sample on both sides of a peak, including tied plateaus."""
    peak = energies[index]
    tol = max(1e-12, 16*np.spacing(abs(peak)))
    for stride in (-1, 1):
        i = index + stride
        while 0 <= i < len(energies) and abs(energies[i] - peak) <= tol:
            i += stride
        if not 0 <= i < len(energies) or energies[i] > peak:
            return False
    return True


def band_tangents(images, energies):
    tangents = np.zeros_like(images)
    for i in range(1, len(images)-1):
        tangents[i] = tangent(images, energies, i)
    return tangents


def band_forces(images, energies, physical, mode, spring, climbing=None, relax_endpoints=False):
    if mode not in PATH_MODES:
        return physical.copy(), np.zeros_like(physical)
    tangents = band_tangents(images, energies)
    components, _ = band_force_components(images, energies, physical, mode, spring, climbing,
                                           tangents=tangents, relax_endpoints=relax_endpoints)
    return components['effective'], tangents


def force_max(forces):
    return float(np.max(np.linalg.norm(forces, axis=-1)))


def lup_targets(images, climbing):
    """Target arc coordinates, with the climbing image and both endpoints anchored."""
    segments = np.diff(images.reshape(len(images), -1), axis=0)
    arc = np.r_[0., np.cumsum(np.linalg.norm(segments, axis=1))]
    target = arc.copy()
    anchors = [0, len(images)-1] if climbing is None else [0, climbing, len(images)-1]
    for start, end in zip(anchors, anchors[1:]):
        if end-start > 1:
            if arc[end]-arc[start] < 1e-10:
                raise ValueError('LUP系の経路区間が縮退しました。異なる端点・TS候補で経路を作り直してください。')
            target[start:end+1] = np.linspace(arc[start], arc[end], end-start+1)
    return arc, target


def sample_string(images, knots, targets):
    """Sample the unwrapped 3N polyline; exact knots keep coordinates bitwise unchanged."""
    right = np.searchsorted(knots, targets, side='right').clip(1, len(knots)-1)
    left = right-1
    width = knots[right]-knots[left]
    weight = np.divide(targets-knots[left], width, out=np.zeros_like(targets), where=width > 0)
    result = images[left]+weight[:, None, None]*(images[right]-images[left])
    unchanged = targets == knots
    result[unchanged] = images[unchanged]
    return result


def lup_redistribute(images, climbing=None):
    """Piecewise-linear equal-arclength redistribution, preserving CI and ends."""
    images = np.asarray(images, dtype=float)
    arc, target = lup_targets(images, climbing)
    return sample_string(images, arc, target)


def lup_bounded_update(images, displacement, climbing, redistribute, max_move, cell, max_fraction=1.):
    """Limit both the physical step and travel *along* the string before resampling."""
    cost = np.linalg.norm(displacement, axis=2).max(axis=1)
    if redistribute:
        proposed = images+displacement
        arc, target = lup_targets(proposed, climbing)
        # Per-interval upper bound on any one atom's travel, also valid on every
        # intermediate band between the original and the proposed coordinates.
        old_edges = np.linalg.norm(np.diff(images, axis=0), axis=2).max(axis=1)
        new_edges = np.linalg.norm(np.diff(proposed, axis=0), axis=2).max(axis=1)
        travel = np.r_[0., np.cumsum(np.maximum(old_edges, new_edges))]
        goal = np.interp(target, arc, travel)
        goal[target == arc] = travel[target == arc]
        cost += np.abs(goal-travel)
    factor = min(max_fraction, max_move/max(float(cost.max()), 1e-15))
    for _ in range(7):
        advanced = images + factor*displacement
        if redistribute:
            new_parameter = goal if factor == 1. else travel + factor*(goal-travel)
            trial = sample_string(advanced, travel, new_parameter)
        else:
            trial = advanced
        if lup_safe_geometry(trial, cell):
            return trial, factor, force_max(trial-advanced)
        factor *= .5
    raise ValueError('経路の更新で原子衝突・経路の縮退を検出しました。最後の評価済み経路を保持しています。')


def lup_safe_geometry(images, cell=None):
    if not np.isfinite(images).all() or np.max(np.abs(images)) > 1e4:
        return False
    if any(np.linalg.norm(images[i+1]-images[i]) < 1e-10 for i in range(len(images)-1)):
        return False
    for image in images:
        if has_atomic_collision(image, cell):
            return False
    return True


def lup_lbfgs_direction(images, effective, tangents, climbing, states, relax_endpoints=False):
    """Image-local positive-curvature L-BFGS on the transverse subspaces.

    The CI reflected force is used only at the climbing image. Secants are
    transported into the current tangent plane at other nodes. A changed CI
    or insertion clears all states, as does a large redistribution. This is
    a bounded quasi-Newton root search, not an energy-monotone minimization.
    """
    directions = np.zeros_like(images)
    active = range(len(images)) if relax_endpoints else range(1, len(images)-1)
    for i in active:
        position, force = images[i].ravel(), effective[i].ravel()
        state = states.setdefault(i, {'pairs': []})
        tau = tangents[i].ravel()
        project = (lambda vector: vector) if i in (0, len(images)-1, climbing) else (lambda vector: vector-np.dot(vector, tau)*tau)
        if i not in (0, len(images)-1, climbing):
            # The tangent plane rotates even without redistribution. Rebuild
            # rho from the projected pair and discard invalid curvature.
            transported = []
            for s, y, _ in state['pairs']:
                s, y = project(s), project(y)
                sy = float(np.dot(s, y))
                if sy > max(1e-12, 1e-8*np.linalg.norm(s)*np.linalg.norm(y)):
                    transported.append((s, y, 1./sy))
            state['pairs'] = transported
        if 'position' in state:
            s = project(position-state['position'])
            y = project(state['force']-force)
            sy, scale = float(np.dot(s, y)), float(np.linalg.norm(s)*np.linalg.norm(y))
            if sy > max(1e-12, 1e-8*scale):
                state['pairs'].append((s, y, 1./sy))
                state['pairs'] = state['pairs'][-6:]
            else:
                state['pairs'].clear()
        q, alphas = -force.copy(), []
        for s, y, rho in reversed(state['pairs']):
            coefficient = rho*np.dot(s, q)
            alphas.append(coefficient)
            q -= coefficient*y
        scale = .05
        if state['pairs']:
            s, y, _ = state['pairs'][-1]
            scale = float(np.clip(np.dot(s, y)/max(np.dot(y, y), 1e-300), 1e-4, 1.))
        z = scale*q
        for (s, y, rho), coefficient in zip(state['pairs'], reversed(alphas)):
            z += s*(coefficient-rho*np.dot(y, z))
        direction = project(-z)
        if not np.isfinite(direction).all() or (np.linalg.norm(force)>0 and np.dot(direction, force) <= 0):
            state['pairs'].clear()
            direction = .05*force
        directions[i] = direction.reshape(images.shape[1:])
        state['position'], state['force'] = position.copy(), force.copy()
    return directions


class BandLBFGS:
    """Limited-memory inverse-curvature update for the full coupled band force."""
    def __init__(self, max_move, saved=None):
        self.limit = max_move
        self.radius = max_move
        self.pairs = []
        self.position = self.force = None
        if saved:
            self.radius = saved['radius']
            self.pairs = [(np.asarray(s), np.asarray(y)) for s, y in saved['pairs']]
            if saved.get('position') is not None:
                self.position = np.asarray(saved['position'])
                self.force = np.asarray(saved['force'])

    def snapshot(self):
        return {'radius': self.radius, 'pairs': [(s.tolist(), y.tolist()) for s, y in self.pairs],
                'position': self.position.tolist() if self.position is not None else None,
                'force': self.force.tolist() if self.force is not None else None}

    def direction(self, positions, forces, tangents, climbing, string):
        x, f = positions.ravel(), forces.ravel()
        if self.position is not None:
            step, change = x - self.position, self.force - f
            sy = np.dot(step, change)
            scale = np.linalg.norm(step) * np.linalg.norm(change)
            if sy > max(1e-14, 1e-6*scale):
                self.pairs.append((step, change))
                # Bound checkpoint and IPC size for the supported 500-atom,
                # 100-image bands. Small bands retain eight secants.
                capacity = min(8, max(1, 200_000 // x.size))
                self.pairs = self.pairs[-capacity:]
            elif scale > 1e-14:
                self.pairs.clear()
            # A reversed force after the step indicates overshoot. Decrease the
            # next trust radius, then allow it to recover when forces align.
            cosine = np.dot(f, self.force) / max(np.linalg.norm(f)*np.linalg.norm(self.force), 1e-30)
            if cosine < -.1:
                self.radius = max(.05*self.limit, .5*self.radius)
                self.pairs.clear()
            elif cosine > .5:
                self.radius = min(self.limit, 1.25*self.radius)
        self.position, self.force = x.copy(), f.copy()
        v = f.copy()
        coefficients = []
        for s, y in reversed(self.pairs):
            a = np.dot(s, v) / np.dot(s, y)
            v -= a*y
            coefficients.append(a)
        initial = .02
        if self.pairs:
            s, y = self.pairs[-1]
            initial = float(np.clip(np.dot(s, y)/np.dot(y, y), 1e-4, 1.))
        v *= initial
        for (s, y), a in zip(self.pairs, reversed(coefficients)):
            v += s*(a-np.dot(y, v)/np.dot(s, y))
        step = v.reshape(positions.shape)
        if string:
            for i in range(1, len(step)-1):
                if i != climbing:
                    step[i] = perpendicular(step[i], tangents[i])
        if np.sum(step*forces) <= 0:
            self.pairs.clear()
            step = .02*forces
        return step


def path_work_discrepancy(displacement, energy_change, previous_force, force, node_id, step):
    """Flag large energy changes unexplained by the raw forces at two nearby evaluations."""
    move = force_max(displacement)
    if move == 0 or move > .05 + 1e-12:
        return None
    predicted = -.5 * float(np.sum((previous_force + force) * displacement))
    error = abs(energy_change - predicted)
    if error <= max(.1, 2 * abs(predicted)):
        return None
    return dict(nodeId=node_id, step=step, maxDisplacementAngstrom=move,
                energyChangeEV=float(energy_change), predictedEnergyChangeEV=predicted, errorEV=float(error))


def band_history_snapshot(history):
    """Copy each mutable container, without recursively visiting scalar values.

    Band summaries contain scalars, two flat lists and diagnostics. Within
    diagnostics only the component maxima and endpoint lists are mutable.
    """
    rows = []
    for row in history[-100:]:
        diagnostics = {k: v.copy() if isinstance(v, (dict, list)) else v
                       for k, v in row['diagnostics'].items()}
        rows.append({**row, 'energies': row['energies'][:], 'nodeIds': row['nodeIds'][:],
                     'diagnostics': diagnostics})
    return rows


def relax(data, calculate, progress=lambda _: None):
    """Bounded FIRE with optional adaptive CI-NEB and evaluated-band checkpoints.

    Insertion uses Cartesian midpoints and resets the FIRE state. All old node
    identities and both endpoints survive. Criteria use physical energies only.
    No saddle claim follows from a profile peak or an unrelaxed valley.
    """
    images = np.array(data['images'], float)
    fixed = data.get('fixedAtoms', [])
    anchors = images[0, fixed].copy()
    mobile = np.flatnonzero(~np.isin(np.arange(images.shape[1]), fixed)) if fixed else slice(None)
    energies, physical = np.zeros(len(images)), np.zeros_like(images)
    velocity = np.zeros_like(images)
    mode, max_steps = data['mode'], data['maxSteps']
    endpoint_mode = data.get('endpointMode', 'fixed')
    relax_endpoints = mode in ('cineb', 'lup') and endpoint_mode == 'relax'
    path_fields = {'endpointMode': endpoint_mode} if mode in ('cineb', 'lup') else {}
    if '_pathWarningResume' in data:
        path_fields['pathConsistencyWarning'] = data['_pathWarningResume']
    lup = {'redistributeEvery':5, 'redistributionTolerance':.001, **data.get('lup', {})}
    uses_climb = mode == 'cineb' or (mode == 'lup' and lup.get('climbing', True))
    if 'ciFmax' in data:
        path_fields['ciFmax'] = data['ciFmax']
    if mode == 'lup' and not uses_climb:
        path_fields.update(pathMethod='string', lup=lup.copy())
    optimizer_method = data.get('optimizer', 'lbfgs' if mode == 'lup' else 'fire')
    lup_states = {}
    lup_redistributions, cache_hits, redistribution_move = 0, 0, 0.
    dt, alpha, positive = .05, .1, 0
    # Match the conservative cold-start NEB step before climbing. A later
    # momentum restart is independent of an actual overshoot.
    if mode == 'cineb' and optimizer_method == 'fire':
        dt = .025
    previous_climbing = None
    history, max_parallel_step = [], 0.0
    trajectory = {'images': [], 'energies': []} if mode == 'optimize' else None
    node_ids = list(data.get('nodeIds', [f'node-{i}' for i in range(len(images))]))
    adaptive = data.get('adaptiveNEB', {})
    adaptive_on = mode in ('cineb', 'lup') and adaptive.get('enabled', False)
    insertion_events, blocked_intervals = [], []
    next_id, evaluations = 0, 0
    previous_positions, previous_energies, previous_forces = {}, {}, {}
    check_work = mode in ('neb', 'cineb', 'lup')
    resumed=data.get('_optimizerResume');offset=0
    mirror = None
    quasi_newton = retry_plan = None
    if optimizer_method == 'band-lbfgs':
        quasi_newton = BandLBFGS(data['maxMove'], (resumed or {}).get('bandLBFGS'))
    if check_work:
        path_fields['optimizer'] = optimizer_method
        path_fields['scfStepRetries'] = (resumed or {}).get('scfStepRetries', data.get('_scfRetriesResume', 0))
    if mode == 'lup' and resumed and (resumed.get('pathMethod') == 'string') != (not uses_climb):
        raise ValueError('再開時のString法の登坂設定が保存時と一致しません。')
    if resumed and resumed.get('optimizer', optimizer_method) != optimizer_method:
        raise ValueError('再開時の経路オプティマイザが保存時と一致しません。')
    if mode in PATH_MODES:
        # Checkpoints before 1.24 predate this field. Their job-level fixedAtoms are authoritative.
        if resumed and 'fixedAtoms' in resumed and resumed['fixedAtoms'] != fixed:
            raise ValueError('再開時の固定原子が保存時と一致しません。')
        if fixed:
            path_fields['fixedAtoms'] = fixed
    if resumed and resumed.get('ciFmax') != data.get('ciFmax'):
        raise ValueError('再開時の登坂ノードの力の閾値が保存時と一致しません。')
    if resumed and resumed.get('pathSymmetry') != data.get('pathSymmetry'):
        raise ValueError('再開時の鏡映条件が保存時と一致しません。')
    if 'pathSymmetry' in data:
        mirror = MirrorPath(data['pathSymmetry'], data['symbols'], images, relax_endpoints,
                            resumed.get('mirrorPlane') if resumed else None)
        images, correction = mirror.initial_band(images)
        path_fields['pathSymmetry'] = data['pathSymmetry']
        saved_correction = (resumed or {}).get('initialSymmetryCorrection', data.get('_initialSymmetryCorrectionResume', correction))
        path_fields['initialSymmetryCorrection'] = saved_correction
    moving = slice(None) if relax_endpoints else slice(1, -1)

    def band_state(climbing):
        geometry = mirror.positions(images) if mirror else images
        allowed = mirror.vectors(physical) if mirror else physical
        fixed_path = bool(fixed) and mode in PATH_MODES
        if fixed_path:
            allowed = allowed.copy()
            allowed[:, fixed] = 0.
        tangents = band_tangents(geometry, energies) if mode in PATH_MODES else np.zeros_like(physical)
        components, diagnostics = band_force_components(geometry, energies, physical, mode, data['spring'],
                climbing, fixed, tangents, relax_endpoints, allowed if mirror or fixed_path else None)
        effective = components['effective']
        if not np.isfinite(effective).all():
            raise ValueError('有限な経路の有効力を取得できませんでした。')
        if mirror:
            if fixed_path:
                diagnostics['symmetryRemovedFmax'] = force_max(physical - mirror.vectors(physical))
                diagnostics['fixedReactionFmax'] = force_max(physical[:, fixed])
            diagnostics['symmetryResidual'] = force_max(geometry - images)
        return effective, tangents, components, diagnostics

    if resumed:
        if resumed.get('implementation')!='band':raise ValueError('保存されたFIRE/経路状態の形式が不正です。')
        if check_work and 'pathConsistencyWarning' in resumed:
            path_fields['pathConsistencyWarning'] = resumed['pathConsistencyWarning']
        if resumed.get('endpointMode', 'fixed') != endpoint_mode:
            raise ValueError('再開時の経路端点の扱いが保存時と一致しません。')
        velocity=np.array(resumed['velocity']);dt=resumed['dt'];alpha=resumed['alpha'];positive=resumed['positive']
        previous_climbing=resumed['previousClimbing'];offset=resumed['step']
        lup_states={int(k):{name:np.array(v) if name in ('position','force') else [(np.array(a),np.array(b),rho) for a,b,rho in v] if name=='pairs' else v for name,v in state.items()} for k,state in resumed.get('lupStates',{}).items()}
        lup_redistributions=resumed.get('redistributions',0);next_id=resumed.get('nextId',0)
        insertion_events=copy.deepcopy(resumed.get('insertions',[]))
    for local_step in range((0 if mode == 'evaluate' else max_steps) + 1):
        step=local_step+offset
        for attempt in range(5):
            if mirror and local_step:
                # Reproject optimizer and arc-length updates before any engine evaluation.
                # Preserve exact coordinates (and cache keys) for already-symmetric nodes.
                coordinates = images[moving]
                projected = mirror.positions(coordinates)
                drifted = np.max(np.abs(projected - coordinates), axis=(1, 2)) > 1e-13
                coordinates[drifted] = projected[drifted]
            if fixed:
                images[:, fixed] = anchors
            pending=[]
            for i, identifier in enumerate(node_ids):
                # Energies and raw forces still belong to the last complete
                # band, even after insertion. Reuse only unchanged nodes, never
                # a rounded neighbour or an answer from a rejected SCF trial.
                if (local_step and mode in PATH_MODES
                        and images[i].tobytes() == previous_positions[identifier].tobytes()):
                    cache_hits += 1
                    continue
                pending.append((i,images[i]))
            if not pending:
                answers = []
                break
            if not check_work or local_step == 0:
                answers = evaluate_many(calculate, pending)
                break
            if isinstance(calculate, ExactEvaluationCache):
                answers = calculate.map(pending, capture_scf=True)
            elif hasattr(calculate, 'map'):
                # A separate batch evaluator owns its worker synchronization.
                # Preserve its batch contract rather than invoking it image by image.
                try:
                    answers = calculate.map(pending)
                except SCFConvergenceError as error:
                    answers = [error]
            else:
                answers = [evaluate_scf_trial(calculate, i, p) for i, p in pending]
            failure = next((value for value in answers if isinstance(value, SCFConvergenceError)), None)
            if failure is None:
                break
            evaluations += len(pending)
            exhausted = attempt == 4
            path_fields['scfStepRetries'] += int(not exhausted)
            progress({'step':step, 'phase':'path_step_failed' if exhausted else 'path_step_retry',
                      'evaluations':evaluations, 'scfStepRetries':path_fields['scfStepRetries']})
            if exhausted:
                raise failure
            # Retry the same physical and redistribution proposal along its
            # original polyline. No partial band contributes energy or secants.
            if retry_plan is None:
                # Ordinary FIRE NEB has already capped each image's step.
                # Construct its retry proposal only on an actual SCF failure.
                origin = np.asarray([previous_positions[node] for node in node_ids])
                retry_plan = (origin, images-origin, None, False, data['maxMove'], 1.)
            origin, proposal, old_climb, redistribute, radius, accepted_factor = retry_plan
            fraction = .5**(attempt+1)
            images, _, redistribution_move = lup_bounded_update(
                origin, proposal, old_climb, redistribute, radius, data.get('cell'), accepted_factor*fraction)
            velocity.fill(0.)
            dt, alpha, positive = max(1e-5, .5*min(dt, .05)), .1, 0
            lup_states.clear()
            if quasi_newton:
                quasi_newton = BandLBFGS(data['maxMove'])
                quasi_newton.radius = max(.05*data['maxMove'], fraction*radius)
        for (i,positions),(energy,force) in zip(pending,answers,strict=True):
            force = np.asarray(force, dtype=float)
            if not np.isfinite(energy) or force.shape != positions.shape or not np.isfinite(force).all():
                raise ValueError('エンジンから有限なエネルギー・力を取得できませんでした。')
            identifier = node_ids[i]
            if identifier in previous_forces:
                warning = path_work_discrepancy(positions-previous_positions[identifier], energy-previous_energies[identifier],
                                                previous_forces[identifier], force, identifier, step)
                if warning and warning['errorEV'] > path_fields.get('pathConsistencyWarning', {}).get('errorEV', 0.):
                    path_fields['pathConsistencyWarning'] = warning
            energies[i], physical[i] = energy, force
            evaluations += 1
            progress({'step': step, 'image': i+1, 'images': len(images), 'evaluations': evaluations})
        climbing = int(np.argmax(energies[1:-1]))+1 if uses_climb and step >= data['climbAfter'] else None
        effective, tangents, components, diagnostics = band_state(climbing)
        preliminary_converged = diagnostics['effectiveFmax'] <= data['fmax']
        # An intermediate checkpoint already processed this iteration. At the
        # step limit insertion was deferred, so resume it before moving again.
        retry_insertion = resumed and local_step == 0 and resumed.get('insertionPending', False)
        insertion_due = (adaptive_on and len(images) < adaptive['maxImages']
                         and (retry_insertion or ((not resumed or local_step > 0)
                              and (step % adaptive['interval'] == 0 or preliminary_converged))))
        if insertion_due and local_step < max_steps:
            candidates = adaptive_intervals(images[:, mobile], energies, adaptive)
            interpolation_images = mirror.positions(images) if mirror else images
            additions = {}
            for left in candidates:
                if len(images)+len(additions) >= adaptive['maxImages']:
                    break
                midpoint = safe_band_midpoint(interpolation_images[left], interpolation_images[left+1], data.get('cell'))
                if midpoint is None:
                    blocked = {'left': node_ids[left], 'right': node_ids[left+1], 'reason': 'midpoint_collision_or_duplicate'}
                    if blocked not in blocked_intervals:
                        blocked_intervals.append(blocked)
                    continue
                while f'inserted-{next_id}' in node_ids:
                    next_id += 1
                additions[left] = (midpoint, f'inserted-{next_id}')
                next_id += 1
            if additions:
                # Preserve the fully evaluated original band even when a newly
                # inserted midpoint fails or the user cancels during its SCF.
                progress({'bandCheckpoint': {'images': images.tolist(), 'energies': energies.tolist(),
                    'forces': physical.tolist(), 'effectiveFmax': force_max(effective),
                    'imageFmax': [force_max(f) for f in effective], 'steps': step,
                    'evaluations': evaluations, 'climbingImage': climbing, 'nodeIds': node_ids[:],
                    'insertions': copy.deepcopy(insertion_events), 'history': band_history_snapshot(history),
                    'diagnostics': diagnostics, **path_fields}})
                # Assign distinct post-insertion indices before dispatching
                # independent midpoints to the same worker pool as a full band.
                # Do not publish a partially evaluated band on failure.
                probes, intervals = [], sorted(additions)
                for left in intervals:
                    midpoint, _ = additions[left]
                    if fixed:
                        midpoint[fixed] = anchors
                    probes.append((left + 1 + len(probes), midpoint))
                progress({'step': step, 'phase': 'adaptive_insertion', 'image': probes[0][0]+1,
                          'images': len(images)+len(additions), 'evaluations': evaluations})
                inserted = dict(zip(intervals, evaluate_many(calculate, probes), strict=True))
                new_images, new_energies, new_forces, new_ids = [], [], [], []
                for i, image in enumerate(images):
                    new_images.append(image)
                    new_energies.append(energies[i])
                    new_forces.append(physical[i])
                    new_ids.append(node_ids[i])
                    if i in additions:
                        midpoint, identifier = additions[i]
                        energy, force = inserted[i]
                        force = np.asarray(force, dtype=float)
                        if not np.isfinite(energy) or force.shape != midpoint.shape or not np.isfinite(force).all():
                            raise ValueError('追加ノードのエネルギー・力が非有限値です。')
                        evaluations += 1
                        new_images.append(midpoint)
                        new_energies.append(float(energy))
                        new_forces.append(force)
                        new_ids.append(identifier)
                        insertion_events.append({'step': step, 'nodeId': identifier,
                                                 'left': node_ids[i], 'right': node_ids[i+1]})
                images, energies, physical = np.array(new_images), np.array(new_energies), np.array(new_forces)
                node_ids = new_ids
                velocity = np.zeros_like(images)
                dt, alpha, positive, previous_climbing = .05, .1, 0, None
                lup_states.clear()
                if quasi_newton:
                    quasi_newton = BandLBFGS(data['maxMove'])
                climbing = int(np.argmax(energies[1:-1]))+1 if uses_climb and step >= data['climbAfter'] else None
                effective, tangents, components, diagnostics = band_state(climbing)
        diagnostics['energyChangeEV'] = max((abs(float(energies[i])-previous_energies[identifier])
                                            for i, identifier in enumerate(node_ids) if identifier in previous_energies), default=0.)
        diagnostics['maxDisplacement'] = max((force_max(images[i]-previous_positions[identifier])
                                              for i, identifier in enumerate(node_ids) if identifier in previous_positions), default=0.)
        previous_positions = {identifier: images[i].copy() for i, identifier in enumerate(node_ids)}
        previous_energies = {identifier: float(energies[i]) for i, identifier in enumerate(node_ids)}
        if check_work:
            previous_forces = {identifier: physical[i].copy() for i, identifier in enumerate(node_ids)}
        image_fmax = np.linalg.norm(effective, axis=2).max(axis=1)
        maximum = float(image_fmax.max())
        if quasi_newton:
            diagnostics['stepRadius'] = quasi_newton.radius
        redistribution_residual = force_max(lup_redistribute(images, climbing)-images) if mode == 'lup' else 0.
        if mode in PATH_MODES:
            diagnostics['cacheHits'] = cache_hits
        if mode == 'lup':
            diagnostics.update(redistributionResidual=redistribution_residual,
                redistributionMove=redistribution_move, redistributions=lup_redistributions)
        remaining = adaptive_intervals(images[:, mobile], energies, adaptive) if adaptive_on else []
        # An unresolved interval requests a further insertion before convergence,
        # unless the node cap is reached or every interval is geometrically blocked.
        refinable = adaptive_on and len(images) < adaptive['maxImages'] and any(
            safe_band_midpoint(images[i], images[i+1], data.get('cell')) is not None for i in remaining)
        # Reversing the parallel force at the peak preserves its 3N norm,
        # but can change individual atom norms. Check the allowed peak force
        # independently of the effective band residual.
        peak_residual = diagnostics.get('climbingAllowedFmax', diagnostics.get('climbingPhysicalFmax'))
        settled = (mode != 'evaluate' and maximum <= data['fmax'] and not refinable
                   and (not uses_climb or (climbing is not None and peak_residual <= data.get('ciFmax', data['fmax'])))
                   and (mode != 'lup' or redistribution_residual <= lup['redistributionTolerance']))
        converged = settled and (not uses_climb or diagnostics['climbingBracketed'])
        summary = {'step': step, 'fmax': maximum, 'energies': energies.tolist(), 'climbingImage': climbing,
                   'evaluations': evaluations, 'diagnostics': diagnostics, 'nodeIds': node_ids[:]}
        history.append(summary)
        band_extra = {}
        if mode in PATH_MODES:
            band_extra = {**path_fields, 'nodeIds': node_ids[:], 'insertions': copy.deepcopy(insertion_events),
                          'adaptiveStatus': {'enabled': adaptive_on, 'unresolvedIntervals': len(remaining),
                                             'nodeLimitReached': bool(adaptive_on and len(images) >= adaptive['maxImages']),
                                             'blockedIntervals': copy.deepcopy(blocked_intervals)}}
            if data.get('pathSplit', {}).get('enabled'):
                band_extra['pathSegments'] = path_segments(energies, physical, node_ids, data['pathSplit'], data['fmax'], fixed)
            if mode == 'lup':
                band_extra.update(pathMethod='lup-ci-string' if uses_climb else 'string', optimizer=optimizer_method, lup=lup.copy(),
                    lupStatus={'redistributions':lup_redistributions, 'cacheHits':cache_hits,
                               'redistributionResidual':redistribution_residual})
        final_step = mode == 'evaluate' or settled or local_step == max_steps
        optimizer_state={'schema':1,'implementation':'band',**path_fields,'velocity':velocity.tolist(),'dt':dt,'alpha':alpha,
            'positive':positive,'previousClimbing':previous_climbing,'step':step,'lupStates':serial_arrays(lup_states),
            'redistributions':lup_redistributions,'nextId':next_id,'insertions':copy.deepcopy(insertion_events)}
        if insertion_due and local_step == max_steps:
            optimizer_state['insertionPending'] = True
        if quasi_newton:
            optimizer_state['bandLBFGS'] = quasi_newton.snapshot()
        if mirror:
            optimizer_state['mirrorPlane'] = {'origin': mirror.origin.tolist(), 'normal': mirror.normal.tolist()}
        checkpoint = {}
        if trajectory is not None:
            positions = images[0].tolist()
            trajectory['images'].append(positions)
            trajectory['energies'].append(float(energies[0]))
            checkpoint = {'checkpoint': {'positions': positions, 'energy': float(energies[0]),
                'force': physical[0].tolist(), 'fmax': maximum, 'diagnostics': diagnostics,'optimizerState':optimizer_state}}
        elif mode in PATH_MODES:
            # Only completely evaluated bands are resumable. Histories have scalar
            # diagnostics, never one full set of component vectors per iteration.
            checkpoint = {'bandCheckpoint': {'images': images.tolist(), 'energies': energies.tolist(),
                'forces': physical.tolist(), 'effectiveFmax': maximum, 'imageFmax': image_fmax.tolist(),
                'steps': local_step, 'evaluations': evaluations, 'climbingImage': climbing,
                'optimizerState':optimizer_state,'history': band_history_snapshot(history), 'diagnostics': diagnostics, **band_extra}}
        progress({**summary, **checkpoint, **({'preview': {'step': local_step, 'images': images.tolist(),
                  'energies': energies.tolist(), 'nodeIds': node_ids[:], 'climbingImage':climbing,
                  'diagnostics': diagnostics, **path_fields}}
                  if data.get('livePreview') else {})})
        if final_step:
            return {'images': images.tolist(), 'energies': energies.tolist(), 'forces': physical.tolist(),
                    'effectiveFmax': maximum, 'imageFmax': image_fmax.tolist(),
                    'converged': converged, 'reason': 'evaluated' if mode == 'evaluate' else 'converged' if converged else 'no_resolved_peak' if settled else 'step_limit',
                    'steps': local_step, 'optimizerState':optimizer_state,'climbingImage': climbing, 'mode': mode, 'evaluations': evaluations,
                    'maxTangentialStep': max_parallel_step if mode == 'perpendicular' else None,
                    'history': history, 'fixedAtoms': fixed, **({'trajectory': trajectory} if trajectory is not None else {}),
                    'diagnostics': diagnostics, 'forceComponents': {key: value.tolist() for key, value in components.items()}, **band_extra,
                    'units': {'length': 'angstrom', 'energy': 'eV', 'force': 'eV/angstrom'}}
        if climbing != previous_climbing:
            velocity[:] = 0
            dt, alpha, positive = .05, .1, 0
            if mode == 'cineb' and optimizer_method == 'fire' and step > 0:
                # Restart from rest: |dx| = dt² |F|. Reserve a quarter of
                # the displacement budget and bound dt on nearly flat bands.
                dt = min(.08, math.sqrt(.75 * data['maxMove'] / max(maximum, 1e-12)))
            previous_climbing = climbing
            lup_states.clear()
            if quasi_newton:
                quasi_newton = BandLBFGS(data['maxMove'])
        if quasi_newton:
            displacement = quasi_newton.direction(images, effective, tangents, climbing, mode == 'lup')
            displacement *= min(1., quasi_newton.radius/max(force_max(displacement), 1e-15))
            redistribute = mode == 'lup' and ((step+1) % lup['redistributeEvery'] == 0 or maximum <= data['fmax'])
            candidate, factor, redistribution_move = lup_bounded_update(
                images, displacement, climbing, redistribute, quasi_newton.radius, data.get('cell'))
            retry_plan = (images, displacement, climbing, redistribute, quasi_newton.radius, factor)
            if redistribution_move > 1e-12:
                lup_redistributions += 1
                quasi_newton = BandLBFGS(data['maxMove'])
            images = candidate
            continue
        # Keep the evaluated residuals intact. Only omit a low-force node's
        # physical step. Recompute every tangent and spring on the next band,
        # even when exact-coordinate reuse avoids a new electronic calculation.
        hold = None
        if climbing is not None and (mode == 'cineb' or optimizer_method == 'lbfgs'):
            hold = image_fmax < .7 * data['fmax']
            hold[[0, climbing, -1]] = False
        if mode == 'lup':
            if optimizer_method == 'lbfgs':
                displacement = lup_lbfgs_direction(images, effective, tangents, climbing, lup_states, relax_endpoints)
                if hold is not None:
                    displacement[hold] = 0.
                    # String redistribution below still applies to these nodes.
                    for i in np.flatnonzero(hold):
                        lup_states.pop(i, None)
            else:
                # Transport momentum only in the allowed transverse subspace.
                for i in range(1, len(images)-1):
                    if i != climbing:
                        velocity[i] = perpendicular(velocity[i], tangents[i])
                power = float(np.sum(velocity*effective))
                if power > 0:
                    positive += 1
                    if positive > 5:
                        dt, alpha = min(dt*1.1, .5), alpha*.99
                elif not uses_climb or np.any(velocity):
                    velocity[:] = 0
                    dt, alpha, positive = max(dt*.5, 1e-5), .1, 0
                vnorm, fnorm = np.linalg.norm(velocity), np.linalg.norm(effective)
                if fnorm > 0:
                    velocity = (1-alpha)*velocity+alpha*vnorm/fnorm*effective
                velocity += dt*effective
                displacement = dt*velocity
                for i in range(1, len(images)-1):
                    if i != climbing:
                        displacement[i] = perpendicular(displacement[i], tangents[i])
            active = range(len(images)) if relax_endpoints else range(1, len(images)-1)
            for i in active:
                displacement[i] *= min(1., data['maxMove']/max(force_max(displacement[i]), 1e-15))
            redistribute = (step+1) % lup['redistributeEvery'] == 0 or maximum <= data['fmax']
            candidate, factor, redistribution_move = lup_bounded_update(
                images, displacement, climbing, redistribute, data['maxMove'], data.get('cell'))
            retry_plan = (images, displacement, climbing, redistribute, data['maxMove'], factor)
            if redistribution_move > 1e-12:
                lup_redistributions += 1
                # Large slides rotate neighboring planes as well. Use the
                # displacement cap as the local length scale for resetting
                # the string. Smaller slides keep history for transport.
                if not uses_climb or redistribution_move > .5 * data['maxMove']:
                    lup_states.clear()
                velocity[:] = 0
                dt, alpha, positive = max(dt, .1), .1, 0
            elif factor < 1.:
                # Bound/geometry damping invalidates momentum but not valid secants.
                velocity *= factor
            images = candidate
            continue
        active = range(len(images)) if mode == 'optimize' or relax_endpoints else range(1, len(images)-1)
        if mode == 'perpendicular':
            for i in active:
                velocity[i] = perpendicular(velocity[i], tangents[i])
        if hold is not None and hold.any():
            velocity[hold] = 0.
            effective = effective.copy()
            effective[hold] = 0.
        power = float(np.sum(velocity * effective))
        if power > 0:
            positive += 1
            if positive > 5:
                dt, alpha = min(dt * 1.1, .5), alpha * .99
        elif mode != 'cineb' or np.any(velocity):
            # Zero initial momentum (including a CI switch) is not an overshoot.
            velocity[:] = 0
            dt, alpha, positive = max(dt * .5, 1e-5), .1, 0
        vnorm, fnorm = np.linalg.norm(velocity), np.linalg.norm(effective)
        if fnorm > 0:
            velocity = (1-alpha)*velocity + alpha*vnorm/fnorm*effective
        velocity += dt * effective
        for i in active:
            displacement = dt * velocity[i]
            if mode == 'perpendicular':
                displacement = perpendicular(displacement, tangents[i])
            displacement *= min(1.0, data['maxMove'] / max(force_max(displacement), 1e-15))
            if mode == 'perpendicular':
                max_parallel_step = max(max_parallel_step, abs(float(np.sum(displacement*tangents[i]))))
            images[i] += displacement
            images[i, fixed] = anchors
            velocity[i, fixed] = 0
        retry_plan = None
        if mode == 'optimize':
            images[0], reduced = safe_fire_positions(previous_positions[node_ids[0]], images[0], data.get('cell'))
            if reduced:
                velocity.fill(0.)
                dt, alpha, positive = max(1e-5, .5*min(dt, .05)), .1, 0
            continue
        if not np.isfinite(images).all() or np.max(np.abs(images)) > 1e4:
            raise ValueError('座標が数値範囲を超えました。初期構造を確認してください。')
        if mode in PATH_MODES and not lup_safe_geometry(images, data.get('cell')):
            # FIRE caps motion per node but can still produce a collision
            # (including across a periodic boundary) or identical neighbours.
            # Backtrack the whole band, preserving transverse directions.
            origin = np.asarray([previous_positions[node] for node in node_ids])
            images, _, _ = lup_bounded_update(origin, images-origin, None, False,
                                              data['maxMove'], data.get('cell'), max_fraction=.5)
            velocity.fill(0.)
            dt, alpha, positive = max(1e-5, .5*min(dt, .05)), .1, 0


def ase_atoms(data, calculate):
    """Use exactly the configured local potential, in ASE's eV/Å units."""
    from ase import Atoms
    from ase.calculators.calculator import Calculator, all_changes

    class LocalCalculator(Calculator):
        implemented_properties = ['energy', 'forces']
        evaluations = 0

        def check_state(self,atoms,tol=1e-15):
            # Sella can make sub-tolerance position changes. ModelF components
            # are paired to the exact returned geometry, including checkpoints.
            return super().check_state(atoms,tol=0 if data.get('modelF') else tol)

        def calculate(self, atoms=None, properties=('energy', 'forces'), system_changes=all_changes):
            super().calculate(atoms, properties, system_changes)
            positions = self.atoms.positions
            if not np.isfinite(positions).all() or np.max(np.abs(positions))>1e4:
                raise ValueError('座標が数値範囲を超えました。')
            if has_atomic_collision(positions, cell):
                raise ValueError('最適化・振動変位中に0.1 Å未満の原子衝突を検出しました。')
            energy, force = calculate(0, positions.copy())
            force = np.asarray(force, dtype=float)
            if not math.isfinite(energy) or force.shape!=positions.shape or not np.isfinite(force).all():
                raise ValueError('有限のエネルギー・力を取得できません。')
            self.evaluations += 1
            self.results = {'energy': float(energy), 'forces': force.copy()}

    cell = data.get('cell')
    atoms = Atoms(data['symbols'], positions=data['images'][0],
                  cell=None if cell is None else cell['vectors'], pbc=False if cell is None else cell['pbc'])
    atoms.calc = LocalCalculator()
    if any(data.get(k) for k in ('internalConstraints','groupConstraints','fixedComponents','rigidGroups')):
        atoms.set_constraint(internal_coordinate_constraint(data))
    elif data.get('fixedAtoms'):
        from ase.constraints import FixAtoms
        atoms.set_constraint(FixAtoms(indices=data['fixedAtoms']))
    return atoms


def group_centers(positions, config):
    masses = np.asarray(config['masses'], dtype=float)
    p = np.asarray(positions, dtype=float)
    return np.array([np.average(p[g], axis=0, weights=masses[g]) for g in config['groups']])


def group_coordinates(centers, config):
    c = np.asarray(centers, dtype=float)
    if config['mode']=='distances':
        return np.array([np.linalg.norm(c[j]-c[i]) for i in range(len(c)) for j in range(i+1,len(c))])
    return (c[1:]-c[0] if config['mode']=='relative' and len(c)>1 else c).ravel()


def group_coordinate_matrix(config):
    masses = np.asarray(config['masses'], dtype=float)
    weights = np.zeros((len(config['groups']), len(masses)))
    for row, group in zip(weights, config['groups']):
        row[group] = masses[group]/sum(masses[group])
    if config['mode']=='relative' and len(weights)>1:
        weights = weights[1:]-weights[0]
    return np.kron(weights, np.eye(3))


def validate_group_constraints(config, data):
    required = {'mode', 'groups', 'masses'}
    if not isinstance(config, dict) or not required <= set(config) or set(config)-required-{'referenceCenters','imageConvention'}:
        raise ValueError('原子団の重心拘束にはmode・groups・massesが必要です。')
    if data['mode'] not in ('optimize','afir','scan') or data.get('vibrations') is not None:
        raise ValueError('原子団の重心拘束はMIN・AFIR-MIN・緩和スキャン専用です。')
    periodic = bool(data.get('cell') and any(data['cell']['pbc']))
    if periodic and config.get('imageConvention') != GROUP_IMAGE_CONVENTION:
        raise ValueError('周期セルの重心拘束には入力時の周期像を使います。imageConvention に input-cartesian を指定してください。')
    if not periodic and 'imageConvention' in config:
        raise ValueError('重心拘束の imageConvention は周期セルを使う場合に指定してください。')
    if config['mode'] not in ('relative','absolute','distances'):
        raise ValueError('重心拘束はrelativeまたはabsoluteを指定してください。')
    groups, masses, count = config['groups'], config['masses'], len(data['symbols'])
    if config['mode']=='distances' and (not isinstance(groups,list) or len(groups)<2):
        raise ValueError('重心間距離の固定には2原子団以上が必要です。')
    if not isinstance(groups, list) or not 1<=len(groups)<=100:
        raise ValueError('重心拘束には1〜100個の原子団が必要です。')
    used = set()
    for group in groups:
        if not isinstance(group, list) or not group or any(type(i) is not int or not 0<=i<count for i in group):
            raise ValueError('原子団には0始まりの有効な原子番号を指定してください。')
        if len(set(group))!=len(group) or used.intersection(group):
            raise ValueError('重心拘束の原子団は重複しないように指定してください。')
        used.update(group)
    if not isinstance(masses, list) or len(masses)!=count:
        raise ValueError('重心の計算に使う全原子の質量が必要です。')
    masses = [number(m, '原子質量 (u)', .1, 400) for m in masses]
    result = dict(mode=config['mode'], groups=copy.deepcopy(groups), masses=masses)
    if periodic:
        result['imageConvention'] = GROUP_IMAGE_CONVENTION
    centers = group_centers(data['images'][0], result)
    reference = config.get('referenceCenters', centers.tolist())
    if (not isinstance(reference, list) or len(reference)!=len(groups) or
        any(not isinstance(row,list) or len(row)!=3 or any(type(v) not in (int,float) or not math.isfinite(v) or abs(v)>1e4 for v in row) for row in reference)):
        raise ValueError('重心拘束の参照座標が不正です。')
    if np.max(np.abs(group_coordinates(centers,result)-group_coordinates(reference,result)))>1e-6:
        raise ValueError('入力構造と保存された重心拘束の参照座標が一致しません。')
    if config['mode']=='distances' and np.min(group_coordinates(centers,result))<1e-6:
        raise ValueError('重心が一致する原子団の距離拘束は定義できません。')
    result['referenceCenters'] = copy.deepcopy(reference)
    return result


def group_constraint_error(positions, config):
    return float(np.max(np.abs(group_coordinates(group_centers(positions,config),config)-
                               group_coordinates(config['referenceCenters'],config))))


def internal_coordinate_key(coordinate):
    indices = tuple(coordinate['atoms'])
    return coordinate['type'], min(indices, indices[::-1])


def validate_internal_coordinate(value, atom_count, scan=False):
    fields = {'type', 'atoms', 'start', 'stop', 'points'} if scan else {'type', 'atoms', 'value'}
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError('内部座標にはtype・atoms・value、スキャン座標にはtype・atoms・start・stop・pointsを指定してください。')
    kind, indices = value['type'], value['atoms']
    sizes = {'distance':2, 'angle':3, 'dihedral':4}
    if not isinstance(kind, str) or kind not in sizes or not isinstance(indices, list) or len(indices) != sizes[kind]:
        raise ValueError('距離は2原子、角度は3原子、二面角は4原子を指定してください。')
    if any(type(i) is not int or not 0 <= i < atom_count for i in indices) or len(set(indices)) != len(indices):
        raise ValueError('内部座標の原子番号は重複のない0始まりのインデックスにしてください。')
    limits = {'distance':(.1,100.), 'angle':(1.,179.), 'dihedral':(-360.,360.)}
    lo, hi = limits[kind]
    result = {'type':kind, 'atoms':indices[:]}
    for key in ('start','stop') if scan else ('value',):
        result[key] = number(value[key], f'{kind}.{key}', lo, hi)
    if scan:
        result['points'] = number(value['points'], 'スキャン点数', 2, 100, True)
        if abs(result['stop']-result['start']) < 1e-10:
            raise ValueError('スキャンの始点と終点は異なる値にしてください。')
        if kind == 'dihedral' and abs(result['stop']-result['start']) > 360:
            raise ValueError('二面角スキャンの範囲は360度以内にしてください。')
    return result


def validate_internal_constraints(data, normalized):
    values = data.get('internalConstraints', [])
    if not isinstance(values, list) or len(values)>100:
        raise ValueError('内部座標の拘束は100個以内の配列にしてください。')
    if values and (normalized['mode'] not in ('optimize','afir','scan') or 'vibrations' in data):
        raise ValueError('距離・角度・二面角の拘束はMIN・AFIR-MIN・緩和スキャン用です。振動解析との併用には対応していません。')
    result = [validate_internal_coordinate(c, len(normalized['symbols'])) for c in values]
    keys = [internal_coordinate_key(c) for c in result]
    if len(set(keys)) != len(keys):
        raise ValueError('同じ内部座標が重複して指定されています。')
    if len(result) >= 3*(len(normalized['symbols'])-len(normalized.get('fixedAtoms',[]))):
        raise ValueError('拘束が多すぎます。最適化できる自由度を残してください。')
    return result


def validate_scan_settings(data, normalized):
    config = data.get('scan', {})
    if normalized['mode'] != 'scan' or not isinstance(config, dict) or set(config)-{'coordinates','stopOnFailure','bidirectional','adaptive'}:
        raise ValueError('scanは緩和スキャン専用です。coordinates・stopOnFailureを指定してください。')
    coordinates = config.get('coordinates')
    if not isinstance(coordinates, list) or not 1 <= len(coordinates) <= 2:
        raise ValueError('緩和スキャンは1または2個の内部座標を指定してください。')
    coordinates = [validate_internal_coordinate(c, len(normalized['symbols']), scan=True) for c in coordinates]
    if math.prod(c['points'] for c in coordinates)>400:
        raise ValueError('スキャンの総点数は400以下にしてください。')
    if type(config.get('stopOnFailure', True)) is not bool:
        raise ValueError('stopOnFailureには真偽値が必要です。')
    existing = normalized.get('internalConstraints', [])
    keys = [internal_coordinate_key(c) for c in existing+coordinates]
    if len(set(keys)) != len(keys):
        raise ValueError('スキャン座標が別のスキャン軸または固定した内部座標と重複しています。')
    if 'afir' in data or 'vibrations' in data:
        raise ValueError('緩和スキャンは人工力・振動解析を加えず実行します。')
    if type(config.get('bidirectional',False)) is not bool:raise ValueError('往復スキャンは真偽値で指定してください。')
    total=math.prod(c['points'] for c in coordinates)*(2 if config.get('bidirectional') else 1)
    if total>400:raise ValueError('往復を含むスキャンは400点以下にしてください。')
    result={'coordinates':coordinates,'stopOnFailure':config.get('stopOnFailure',True)}
    if config.get('bidirectional'):result['bidirectional']=True
    adaptive=config.get('adaptive')
    if adaptive is not None:
        if not isinstance(adaptive,dict) or set(adaptive)-{'enabled','maxPoints','levels','energyGap','rmsGap'} or type(adaptive.get('enabled',True)) is not bool:
            raise ValueError('適応スキャンの条件が不正です。')
        result['adaptive']={'enabled':adaptive.get('enabled',True),'maxPoints':number(adaptive.get('maxPoints',max(total,200)),'最大スキャン点',total,400,True),
            'levels':number(adaptive.get('levels',3),'追加段階',1,8,True),
            'energyGap':number(adaptive.get('energyGap',.1),'エネルギー差 (eV)',.00001,100),
            'rmsGap':number(adaptive.get('rmsGap',.2),'原子RMS変位 (Å)',.001,20)}
    return result


def coordinate_batches(coordinates):
    return [(kind, np.array([i for i,c in enumerate(coordinates) if c['type']==kind],int),
             np.array([c['atoms'] for c in coordinates if c['type']==kind],int))
            for kind in ('distance','angle','dihedral') if any(c['type']==kind for c in coordinates)]


def internal_coordinate_values(positions, coordinates, cell=None):
    from ase.geometry import get_angles, get_dihedrals
    p = np.asarray(positions)
    values = np.empty(len(coordinates))
    kwargs = mic_geometry(cell['vectors'], cell['pbc']) if cell and any(cell['pbc']) else {}
    for kind, rows, ids in coordinate_batches(coordinates):
        q = p[ids]
        if kind=='distance':
            v=q[:,1]-q[:,0]
            values[rows] = ase_find_mic(v,**kwargs)[1] if kwargs else np.linalg.norm(v,axis=1)
        elif kind=='angle':
            values[rows] = get_angles(q[:,0]-q[:,1],q[:,2]-q[:,1],**kwargs)
        else:
            values[rows] = get_dihedrals(q[:,1]-q[:,0],q[:,2]-q[:,1],q[:,3]-q[:,2],**kwargs)
    return values


def internal_coordinate_jacobian(positions, coordinates, cell=None, columns=None):
    """Batched ASE analytical derivatives; no per-row Atoms/geometry allocation."""
    from ase.geometry import get_distances_derivatives, get_angles_derivatives, get_dihedrals_derivatives
    p = np.asarray(positions, dtype=float)
    kwargs = mic_geometry(cell['vectors'], cell['pbc']) if cell and any(cell['pbc']) else {}
    lookup=np.full(p.size,-1,int) if columns is not None else np.arange(p.size)
    if columns is not None:lookup[columns]=np.arange(np.count_nonzero(columns))
    result=np.zeros((len(coordinates),p.size if columns is None else np.count_nonzero(columns)))
    for kind, rows, ids in coordinate_batches(coordinates):
        q=p[ids]
        if kind=='distance': derivatives=get_distances_derivatives(q[:,1]-q[:,0],**kwargs)
        elif kind=='angle': derivatives=get_angles_derivatives(q[:,0]-q[:,1],q[:,2]-q[:,1],**kwargs)
        else: derivatives=get_dihedrals_derivatives(q[:,1]-q[:,0],q[:,2]-q[:,1],q[:,3]-q[:,2],**kwargs)
        cols=lookup[ids[:,:,None]*3+np.arange(3)]
        valid=cols>=0
        rr=np.broadcast_to(rows[:,None,None],cols.shape)
        result[rr[valid],cols[valid]]=derivatives[valid]
    if not np.isfinite(result).all():
        raise ValueError('内部座標の微分が定義できません。直線角や重なった原子を避けてください。')
    return result


def rigid_fit(centered_reference, positions):
    center = positions.mean(axis=0)
    left, _, right = np.linalg.svd(centered_reference.T @ (positions-center))
    left[:,-1] *= np.sign(np.linalg.det(left @ right))
    rotation = left @ right
    return centered_reference @ rotation + center, rotation


def rigid_basis(centered, normals=False):
    """Rigid translations and rotations, or their orthogonal complement."""
    matrix = np.empty((len(centered),3,6))
    matrix[:,:,:3] = np.eye(3)
    matrix[:,:,3:] = np.stack([np.cross(axis,centered) for axis in np.eye(3)],axis=-1)
    u, singular, _ = np.linalg.svd(matrix.reshape(-1,6),full_matrices=normals)
    rank = np.count_nonzero(singular > singular[0]*1e-10)
    return u[:,rank:] if normals else u[:,:rank]


def rigid_only_constraint(data):
    """Exact rigid retraction and six-column Euclidean tangent projection.

    Kabsch rotations have det=+1, so reflection/chirality is preserved. SVD of
    the 3k x 6 tangent basis also covers diatomics and linear groups (rank 5).
    Mixed constraints use the joint nonlinear solver below.
    """
    from ase.constraints import FixConstraint
    reference=np.asarray(data['images'][0],float)
    groups=[np.array(g,int) for g in data['rigidGroups']]
    centered=[reference[g]-reference[g].mean(axis=0) for g in groups]
    class Rigid(FixConstraint):
        cached=None
        def basis(self, positions):
            if self.cached is not None and np.array_equal(self.cached[0],positions): return self.cached[1]
            bases=[]
            for g in groups:
                q=positions[g]-positions[g].mean(axis=0)
                bases.append(rigid_basis(q))
            self.cached=(positions.copy(),bases)
            return bases
        def get_removed_dof(self,atoms):
            return sum(3*len(g)-basis.shape[1] for g,basis in zip(groups,self.basis(atoms.positions)))
        @measured('constraint')
        def project(self,positions):
            out=np.array(positions,copy=True)
            for g,ref in zip(groups,centered):
                out[g], _ = rigid_fit(ref, out[g])
            return out
        def adjust_positions(self,atoms,newpositions):
            delta=newpositions-atoms.positions
            for fraction in (1.,.5,.25,.125,.0625,.03125,.015625,.0078125):
                candidate=self.project(atoms.positions+fraction*delta)
                if force_max(candidate-atoms.positions)<=data.get('maxMove',.04)+1e-10:
                    newpositions[:]=candidate;return
            raise ValueError('剛体拘束の最大変位を満たせません。')
        @measured('constraint')
        def adjust_forces(self,atoms,forces):
            for g,basis in zip(groups,self.basis(atoms.positions)):
                forces[g]=(basis@(basis.T@forces[g].ravel())).reshape(-1,3)
    return Rigid()


def internal_coordinate_residual(values, coordinates):
    residual = np.asarray(values)-np.array([c['value'] for c in coordinates])
    for i,c in enumerate(coordinates):
        if c['type']=='dihedral':
            residual[i] = (residual[i]+180)%360-180
    return residual


def internal_coordinate_constraint(data):
    """Joint projection: fixed atoms, internal coordinates and group centers.

    Uses ASE analytical derivatives. A single SVD projection avoids the order
    dependence of sequential FixAtoms/FixInternals and does not remove physical
    rigid-body forces. The latter is essential for fixed atoms and linear systems.
    """
    from ase.constraints import FixConstraint
    if data.get('rigidGroups') and not any(data.get(k) for k in ('fixedAtoms','fixedComponents','internalConstraints','groupConstraints')):
        return rigid_only_constraint(data)
    coordinates = copy.deepcopy(data.get('internalConstraints', []))
    # A rigid body keeps its input images, including distances beyond half a cell.
    # Fitting the proper rotation also gives a regular tangent for planar and
    # linear groups, where pair-distance Jacobians alone admit spurious bending.
    rigid_reference = np.asarray(data.get('_rigidReference', data['images'][0]))
    rigid = []
    for indices in data.get('rigidGroups',[]):
        indices = np.asarray(indices,int)
        centered = rigid_reference[indices] - rigid_reference[indices].mean(axis=0)
        normals = rigid_basis(centered,normals=True).T.reshape(-1,len(indices),3)
        rigid.append((indices, centered, normals))
    fixed = data.get('fixedAtoms', [])
    anchors = np.array(data['images'][0], dtype=float)
    cell = data.get('cell')
    free = np.ones(anchors.shape, dtype=bool); free[fixed] = False
    fractional_projectors = {}
    fractional_rank = 0
    for item in data.get('fixedComponents',[]):
        atom = item['atom']
        axes = np.asarray(item['axes'], dtype=bool)
        if item.get('basis') == 'fractional' and not axes.all() and atom not in fixed:
            # Allowed Cartesian displacements span the unfixed lattice vectors.
            basis, _ = np.linalg.qr(np.asarray(cell['vectors'])[~axes].T, mode='reduced')
            fractional_projectors[atom] = basis @ basis.T
            fractional_rank += int(axes.sum())
        else:
            free[atom,axes] = False
    fixed_mask=~free
    free = free.ravel()
    group = data.get('groupConstraints')
    distance_groups = bool(group and group['mode']=='distances')
    linear = group_coordinate_matrix(group) if group and not distance_groups else np.empty((0, anchors.size))
    targets = group_coordinates(group.get('referenceCenters',group_centers(anchors,group)),group) if group else np.empty(0)
    # COM derivatives are constant: factorize once for COM-only optimizations.

    involved = set(i for c in coordinates for i in c['atoms'])
    for indices, _, _ in rigid:
        involved.update(indices)
    if group: involved.update(i for g in group['groups'] for i in g)
    active = free & np.repeat([i in involved for i in range(len(anchors))],3)
    constant = not coordinates and not rigid and not distance_groups
    lookup = np.full(anchors.size,-1,int)
    lookup[active] = np.arange(np.count_nonzero(active))
    rigid_columns = [lookup[(indices[:,None]*3+np.arange(3)).ravel()] for indices, _, _ in rigid]
    # Only atoms touched by a coupled constraint occur in this compressed Jacobian.
    active_indices = np.flatnonzero(active)
    constrained_columns = [(np.searchsorted(active_indices, 3*i), projector)
                           for i, projector in fractional_projectors.items() if i in involved]

    class InternalConstraint(FixConstraint):
        factor_cache = None
        def factor(self, positions):
            if self.factor_cache is not None and (constant or np.array_equal(self.factor_cache[0],positions)):
                return self.factor_cache[1:]
            j=self.jacobian(positions)
            scales=np.maximum(np.linalg.norm(j,axis=1),1e-12)
            u,s,vt=np.linalg.svd(j/scales[:,None],full_matrices=False)
            keep=s>(s[0]*1e-10 if len(s) else 0)
            u,s,vt=u[:,keep],s[keep],vt[keep]
            self.factor_cache=(positions.copy(),scales,u,s,vt)
            return scales,u,s,vt

        rigid_cache = None
        def rigid_system(self, positions):
            if self.rigid_cache is not None and np.array_equal(self.rigid_cache[0],positions):
                return self.rigid_cache[1:]
            jacobians, residuals = [], []
            for (indices, ref, normals), columns in zip(rigid, rigid_columns):
                fitted, rotation = rigid_fit(ref, positions[indices])
                rotated = (normals @ rotation).reshape(len(normals),-1)
                residuals.append(rotated @ (positions[indices]-fitted).ravel())
                rows = np.zeros((len(normals),np.count_nonzero(active)))
                movable = columns>=0
                rows[:,columns[movable]] = rotated[:,movable]
                rows[np.abs(rows)<1e-14] = 0.
                jacobians.append(rows)
            self.rigid_cache = (positions.copy(), np.vstack(jacobians), np.concatenate(residuals))
            return self.rigid_cache[1:]

        def jacobian(self, positions):
            rows = [internal_coordinate_jacobian(positions, coordinates, cell, active)]
            if rigid:
                rows.append(self.rigid_system(positions)[0])
            groups = group_distance_jacobian(positions,group) if distance_groups else linear
            matrix = np.vstack([*rows, groups[:,active]])
            for start, projector in constrained_columns:
                matrix[:,start:start+3] = matrix[:,start:start+3] @ projector
            return matrix

        def get_removed_dof(self, atoms):
            return int(fixed_mask.sum()) + fractional_rank + len(self.factor(atoms.positions)[2])

        def residual(self, positions):
            rows = [internal_coordinate_residual(internal_coordinate_values(positions, coordinates, cell), coordinates)]
            if rigid:
                rows.append(self.rigid_system(positions)[1])
            groups = group_coordinates(group_centers(positions,group),group) if distance_groups else linear@np.asarray(positions).ravel()
            return np.concatenate([*rows, groups-targets])

        @measured('constraint')
        def project(self, positions):
            candidate = np.array(positions, dtype=float, copy=True)
            candidate[fixed_mask] = anchors[fixed_mask]
            for i, projector in fractional_projectors.items():
                candidate[i] = anchors[i] + (candidate[i]-anchors[i]) @ projector
            for _ in range(160):
                residual = self.residual(candidate)
                if np.max(np.abs(residual), initial=0.) <= 1e-8:
                    return candidate
                scales,u,s,vt = self.factor(candidate)
                if np.any((scales<=1e-12)&(np.abs(residual)>1e-8)):
                    raise ValueError('固定原子・内部座標・原子団の重心拘束が両立しません。拘束対象を確認してください。')
                correction = -vt.T@((u.T@(residual/scales))/s)
                displacement = np.zeros(candidate.size); displacement[active] = correction
                displacement = displacement.reshape(candidate.shape)
                maximum = force_max(displacement)
                displacement *= min(1., .2/max(maximum,1e-300))
                previous = float(np.linalg.norm(residual/scales))
                accepted = False
                for fraction in (1.,.5,.25,.125,.0625,.03125,.015625):
                    proposed = candidate+fraction*displacement
                    proposed[fixed_mask] = anchors[fixed_mask]
                    try:
                        error = np.linalg.norm(self.residual(proposed)/scales)
                    except (ValueError, ZeroDivisionError):
                        continue
                    if error<previous:
                        candidate = proposed; accepted = True; break
                if not accepted:
                    break
            raise ValueError('内部座標・原子団の重心拘束を満たす構造を生成できません。矛盾した拘束・直線角・大きすぎる目標変化を確認してください。')

        def adjust_positions(self, atoms, newpositions):
            displacement = newpositions-atoms.positions
            last_error = None
            for fraction in (1.,.5,.25,.125,.0625,.03125,.015625,.0078125,.00390625,.001953125):
                try:
                    candidate = self.project(atoms.positions+fraction*displacement)
                except (ValueError, ZeroDivisionError) as error:
                    last_error = error
                    continue
                if force_max(candidate-atoms.positions)<=data.get('maxMove',.04)+1e-10:
                    newpositions[:] = candidate
                    return
            raise ValueError('拘束を保ったまま指定した最大原子変位で更新できません。') from last_error

        @measured('constraint')
        def adjust_forces(self, atoms, forces):
            for i, projector in fractional_projectors.items():
                forces[i] = forces[i] @ projector
            values=forces.ravel()[active]
            _,_,_,vt=self.factor(atoms.positions)
            forces.ravel()[active]=values-vt.T@(vt@values)
            forces[fixed_mask]=0

    return InternalConstraint()


def useful_minimum_curvature(displacement, gradient_change):
    """Only positive, resolved secant products preserve a descent metric."""
    curvature = float(displacement @ gradient_change)
    return (math.isfinite(curvature) and
            curvature > max(np.finfo(float).tiny, 1e-12*np.linalg.norm(displacement)*np.linalg.norm(gradient_change)))


class MinimumBFGS(BFGS):
    def update(self, pos, forces, pos0, forces0):
        if pos0 is None or useful_minimum_curvature(np.ravel(pos)-np.ravel(pos0), np.ravel(forces0)-np.ravel(forces)):
            super().update(pos, forces, pos0, forces0)


class MinimumLBFGS(LBFGS):
    def update(self, pos, forces, r0, f0):
        if r0 is None or useful_minimum_curvature(np.ravel(pos)-np.ravel(r0), np.ravel(f0)-np.ravel(forces)):
            super().update(pos, forces, r0, f0)
        else:
            # ASE sizes the two-loop recursion using iteration, then increments
            # it after the step. Count only stored pairs when skipping an update.
            # ASE 3.25 stores the history on the optimizer, newer ASE on state.
            history = getattr(self, 'state', self)
            history.iteration = len(history.s)


class GraphLBFGS:
    """Limited-memory MIN with a fixed sparse positive bond-graph metric.

    Only the search direction changes; Cartesian forces, constraints and the
    stopping criterion are unmodified. Three N-dimensional solves replace a
    dense 3N Hessian. Armijo tests use actual projected displacements.
    """
    def __init__(self, atoms, maxstep=.04, logfile=None):
        from scipy.sparse import coo_matrix, eye
        from scipy.sparse.linalg import factorized
        self.atoms,self.maxstep=atoms,maxstep
        self.pairs=[];self.previous=None;self.graph=None;self.solve=None
        self.dump=lambda payload:None

    def build(self):
        from scipy.sparse import coo_matrix, eye
        from scipy.sparse.linalg import factorized
        n=len(self.atoms)
        if self.graph is None:
            from ase.neighborlist import neighbor_list
            radii=covalent_radii[self.atoms.numbers]
            i,j,d=neighbor_list('ijd',self.atoms,1.4*radii,self_interaction=False)
            keep=i<j;i,j,d=i[keep],j[keep],d[keep]
            weights=20*np.exp(np.clip(3*(1-d/(radii[i]+radii[j])),-10,3))
            self.graph=(i.tolist(),j.tolist(),weights.tolist())
        i,j,w=self.graph;i=np.asarray(i,int);j=np.asarray(j,int);w=np.asarray(w)
        matrix=eye(n,format='csc')+coo_matrix((np.r_[w,w,-w,-w],(np.r_[i,j,i,j],np.r_[i,j,j,i])),shape=(n,n)).tocsc()
        self.solve=factorized(matrix)

    def read(self):
        value=self.load()
        self.graph=value['graph'];self.pairs=[(np.array(a),np.array(b)) for a,b in value['pairs']]
        self.previous=None if value['previous'] is None else tuple(np.array(v) for v in value['previous'])
        self.build()

    @measured('optimizer')
    def step(self):
        if self.solve is None:self.build()
        x=self.atoms.positions.copy();g=-self.atoms.get_forces().ravel();energy=self.atoms.get_potential_energy()
        if self.previous is not None:
            a=x.ravel()-self.previous[0];b=g-self.previous[1]
            if useful_minimum_curvature(a,b):self.pairs=(self.pairs+[(a,b)])[-20:]
        q=g.copy();coefficients=[]
        for a,b in reversed(self.pairs):
            c=float(a@q/(a@b));coefficients.append(c);q-=c*b
        z=self.solve(q.reshape(-1,3)).ravel()
        for (a,b),c in zip(self.pairs,reversed(coefficients)):z+=a*(c-float(b@z/(a@b)))
        direction=-z.reshape(-1,3)
        if direction.ravel()@g>=0:self.pairs=[];direction=-g.reshape(-1,3)/70
        direction*=min(1.,self.maxstep/max(force_max(direction),1e-30))
        accepted=False
        for fraction in (1.,.5,.25,.125,.0625,.03125,.015625,.0078125,.00390625,.001953125,.0009765625,.00048828125):
            try:
                self.atoms.set_positions(x+fraction*direction)
                delta=(self.atoms.positions-x).ravel()
                slope=float(delta@g)
                if slope<0 and self.atoms.get_potential_energy()<=energy+1e-4*slope+1e-12:
                    accepted=True;break
            except (ValueError,ZeroDivisionError):pass
            self.atoms.positions[:]=x
        if not accepted:
            self.atoms.positions[:]=x
            raise ValueError('前処理L-BFGSの線探索が停滞しました。最後の評価済み構造を保持します。')
        self.previous=(x.ravel(),g.copy())
        self.dump({'graph':self.graph,'pairs':serial_arrays(self.pairs),'previous':serial_arrays(self.previous)})


def constrained_minimize(data, calculate, directory=None, progress=lambda p: None):
    """ASE MIN/AFIR-MIN on an explicitly projected holonomic manifold."""
    afir = data['mode']=='afir'
    bias_terms = prepare_afir(data['symbols'], data['atomIds'], data['afir']) if afir else None
    last = {}

    def evaluate(index, positions):
        energy, force = calculate(index, positions)
        force = np.asarray(force,dtype=float)
        bias, artificial = afir_bias(positions,data['symbols'],data['atomIds'],data['afir'],bias_terms,data.get('cell')) if afir else (0.,np.zeros_like(force))
        last.update(positions=positions.copy(),energy=float(energy),force=force.copy(),bias=float(bias),artificial=artificial)
        return energy+bias, force+artificial

    atoms = ase_atoms(data,evaluate)
    initial = atoms.positions.copy()
    if any(data.get(k) for k in ('internalConstraints','groupConstraints','fixedComponents','rigidGroups')):
        atoms.positions[:] = atoms.constraints[0].project(initial)
        if atoms.constraints[0].get_removed_dof(atoms)>=3*len(atoms):
            raise ValueError('拘束が全自由度を固定しています。緩和できる自由度を残してください。')
    group = data.get('groupConstraints')
    projection = {'inputPositions':initial.tolist(),'positions':atoms.positions.tolist(),
                  'maxDisplacement':force_max(atoms.positions-initial)}
    staged=data.get('optimizer')=='staged'
    method=data.get('_optimizerResume',{}).get('method', 'fire' if staged else data.get('optimizer','fire'))
    optimizers = {'fire':FIRE,'lbfgs':MinimumLBFGS,'bfgs':MinimumBFGS,'precon-lbfgs':GraphLBFGS}
    optimizer = optimizers[method](atoms,maxstep=data['maxMove'],logfile=None)
    snapshot=install_optimizer_state(optimizer,data,method)
    stages=copy.deepcopy(data.get('_optimizerResume',{}).get('stages',[]))
    if not stages:stages=[{'step':0,'method':method,'maxMove':data['maxMove']}]
    offset=data.get('_optimizerResume',{}).get('completedSteps',0)
    recent_maxima=list(data.get('_optimizerResume',{}).get('recentMaxima',[]))
    def optimizer_state():return {**snapshot(),'stages':copy.deepcopy(stages),'completedSteps':offset+len(trajectory['images'])-1,'recentMaxima':recent_maxima[-101:]}
    trajectory = {'images':[],'energies':[]}
    forces, maxima, physical_maxima, biases, history = [],[],[],[],[]
    force_components = {}

    def checkpoint():
        effective = atoms.get_forces(); maximum = force_max(effective)
        energy = last['energy']; physical = last['force']; bias = last['bias']
        positions = atoms.positions.tolist(); step = len(trajectory['images'])
        values = internal_coordinate_values(atoms.positions,data.get('internalConstraints',[]),data.get('cell')).tolist()
        if data.get('internalConstraints') and np.max(np.abs(internal_coordinate_residual(values,data['internalConstraints'])))>1e-6:
            raise ValueError('最適化中に内部座標の拘束誤差を検出しました。')
        group_error = group_constraint_error(positions,group) if group else 0.
        if group_error>1e-7:
            raise ValueError('最適化中に原子団の重心拘束の誤差を検出しました。')
        trajectory['images'].append(positions);trajectory['energies'].append(energy)
        if afir:
            forces.append(physical.tolist())
        else:
            forces[:]=[physical.tolist()]
        maxima.append(maximum);physical_maxima.append(force_max(physical));biases.append(bias)
        if step or not recent_maxima:recent_maxima.append(maximum)
        components = {'physical':physical,'artificial':last['artificial'],'effective':effective,
                      'constraintCorrection':effective-physical-last['artificial']}
        for key,component in components.items():
            force_components[key] = [component.tolist()]
        mobile = np.ones(len(effective),dtype=bool);mobile[data.get('fixedAtoms',[])]=False
        summary = {'step':step,'fmax':maximum,'rmsForce':float(np.sqrt(np.mean(np.sum(effective[mobile]**2,axis=-1)))),
                   'physicalFmax':force_max(physical),'energies':[energy],'energyEV':energy,
                   'biasEnergyEV':bias,'evaluations':atoms.calc.evaluations,'constraintValues':values,
                   'componentFmax':{key:force_max(component) for key,component in components.items()}}
        if group:
            summary.update(groupConstraintError=group_error, groupCenters=group_centers(positions,group).tolist())
        history.append(summary)
        saved = {'positions':positions,'energy':energy,'force':physical.tolist(),'fmax':maximum,
                 'physicalFmax':force_max(physical),'bias':bias,'internalConstraints':data.get('internalConstraints',[]),
                 'constraintProjection':projection,'componentFmax':summary['componentFmax'],
                 'fixedComponents':data.get('fixedComponents',[]),'rigidGroups':data.get('rigidGroups',[]),
                 'optimizerState':optimizer_state()}
        if 'rigidGroupImages' in data:
            saved['rigidGroupImages'] = data['rigidGroupImages']
        if group:
            saved['groupConstraints'] = copy.deepcopy(group)
        progress({**summary,'phase':'optimization','checkpoint':saved,
                  **({'preview':{'step':step,'images':[positions],'energies':[energy]}} if data.get('livePreview') else {})})

    for iteration in range(data['maxSteps']+1):
        checkpoint()
        converged=maxima[-1]<=data['fmax']
        if converged or iteration==data['maxSteps']:break
        config=data.get('stagedOptimization',{'switchForce':.3,'stallSteps':15})
        since=offset+iteration-stages[-1]['step']
        can_change=staged and len(stages)<5
        switch=(can_change and method=='fire' and since>=3 and maxima[-1]<=config['switchForce']
                and not any(x['method']=='lbfgs' for x in stages))
        # N steps span N+1 samples. Compare the best of the N new forces
        # against the starting force, never the current force against itself.
        window=config['stallSteps']
        stall=(can_change and since>=window and len(recent_maxima)>window
               and min(recent_maxima[-window:])>.98*recent_maxima[-window-1])
        if switch or stall:
            method='lbfgs' if switch else 'fire'
            maxstep=optimizer.maxstep if switch else max(.001,optimizer.maxstep*.5)
            optimizer=optimizers[method](atoms,maxstep=maxstep,logfile=None)
            snapshot=install_optimizer_state(optimizer,{k:v for k,v in data.items() if k!='_optimizerResume'},method)
            stages.append({'step':offset+iteration,'method':method,'maxMove':maxstep,'reason':'switch_force' if switch else 'stall'})
        optimizer.step()

    converged = converged and maxima[-1]<=data['fmax']
    result = dict(mode=data['mode'],images=[trajectory['images'][-1]],energies=[trajectory['energies'][-1]],
        forces=[forces[-1]],imageFmax=[maxima[-1]],effectiveFmax=maxima[-1],
        converged=converged,reason='converged' if converged else 'step_limit',steps=len(trajectory['images'])-1,
        evaluations=atoms.calc.evaluations,optimizer=data.get('optimizer','fire'),climbingImage=None,maxTangentialStep=None,
        trajectory=trajectory,history=history,fixedAtoms=data.get('fixedAtoms',[]),internalConstraints=data.get('internalConstraints',[]),
        constraintProjection=projection,validation='constrained-minimum-candidate',optimizerState=optimizer_state(),optimizationStages=stages,
        fixedComponents=data.get('fixedComponents',[]),rigidGroups=data.get('rigidGroups',[]),
        forceComponents=force_components,forceComponentImageIndices=[0],
        units={'length':'angstrom','energy':'eV','force':'eV/angstrom','angle':'degree'})
    if 'rigidGroupImages' in data:
        result['rigidGroupImages'] = data['rigidGroupImages']
    if group:
        result.update(groupConstraints=copy.deepcopy(group),groupConstraintError=group_constraint_error(result['images'][0],group))
    if afir:
        result.update(schema='molecule-afir-trajectory/1',atomIds=data['atomIds'],images=trajectory['images'],energies=trajectory['energies'],
            forces=forces,imageFmax=maxima,physicalFmax=physical_maxima,biasEnergies=biases,
            biasedEnergies=[e+b for e,b in zip(trajectory['energies'],biases)],validation='biased-trajectory-not-ts',
            forceComponents=force_components,forceComponentImageIndices=[len(trajectory['images'])-1])
        result.pop('trajectory')
    return result


def adaptive_scan_candidates(result, config):
    settings=config['adaptive'];nodes=result['scan']['nodes'];axes=config['coordinates']
    existing={(n.get('direction','forward'),tuple(n['targets'])) for n in result['scan']['plan']}
    candidates=[]
    for direction in ('forward','reverse'):
        indices=[i for i,n in enumerate(nodes) if n.get('direction','forward')==direction and n['converged']]
        for axis in range(len(axes)):
            rows={}
            for i in indices:
                key=tuple(x for k,x in enumerate(nodes[i]['targets']) if k!=axis)
                rows.setdefault(key,[]).append(i)
            for values in rows.values():
                values.sort(key=lambda i:nodes[i]['targets'][axis],reverse=direction=='reverse')
                for i,j in zip(values,values[1:]):
                    left,right=nodes[i],nodes[j];level=max(left.get('level',0),right.get('level',0))+1
                    if level>settings['levels']:continue
                    energy=abs(result['energies'][j]-result['energies'][i])
                    rms=float(np.sqrt(np.mean(np.sum((np.array(result['images'][i])-result['images'][j])**2,axis=1))))
                    target=tuple((np.array(left['targets'])+right['targets'])/2)
                    key=(direction,target)
                    if key not in existing and (energy>settings['energyGap'] or rms>settings['rmsGap']):
                        candidates.append({'targets':list(target),'direction':direction,'level':level})
                        existing.add(key)
    return candidates


def relaxed_scan(data, calculate, directory, progress=lambda p: None):
    """Serpentine 1D/2D constrained minima; resume only fully evaluated grid nodes."""
    config = data['scan']; coordinates = config['coordinates']
    axes = [np.linspace(c['start'],c['stop'],c['points']).tolist() for c in coordinates]
    grid = [[x] for x in axes[0]] if len(axes)==1 else [[x,y] for i,x in enumerate(axes[0]) for y in (axes[1] if i%2==0 else axes[1][::-1])]
    plan=[{'targets':v,'direction':'forward','level':0} for v in grid]
    if config.get('bidirectional'):plan += [{'targets':v,'direction':'reverse','level':0} for v in reversed(grid)]
    result = dict(mode='scan',images=[],energies=[],forces=[],imageFmax=[],history=[],steps=0,evaluations=0,
        converged=False,reason='running',effectiveFmax=0.,climbingImage=None,maxTangentialStep=None,
        fixedAtoms=data.get('fixedAtoms',[]),internalConstraints=data.get('internalConstraints',[]),
        forceComponents={key:[] for key in ('physical','artificial','effective','constraintCorrection')},
        scan={**copy.deepcopy(config),'nodes':[],'totalNodes':len(plan),'order':'serpentine','plan':copy.deepcopy(plan)},
        units={'length':'angstrom','energy':'eV','force':'eV/angstrom','angle':'degree'},validation='constrained-minima-not-ts')
    for key in ('groupConstraints', 'rigidGroups', 'rigidGroupImages', 'fixedComponents'):
        if data.get(key):
            result[key] = copy.deepcopy(data[key])
    seed = copy.deepcopy(data['images'][0])
    resume = data.get('_scanResume')
    if resume:
        if resume.get('mode')!='scan' or resume.get('scan',{}).get('coordinates')!=coordinates:
            raise ValueError('保存されたスキャン条件が一致しません。')
        nodes = resume.get('scan',{}).get('nodes',[])
        plan=copy.deepcopy(resume.get('scan',{}).get('plan',plan));result['scan']['plan']=plan
        result['scan']['totalNodes']=len(plan)
        if resume.get('energyComponents'):
            result['energyComponents']={key:[] for key in resume['energyComponents']}
        for i,node in enumerate(nodes):
            if i>=len(plan) or node.get('index')!=i or not np.allclose(node.get('targets',[]),plan[i]['targets'],rtol=0,atol=1e-10):
                raise ValueError('保存されたスキャン点の順序・目標値が不正です。')
            if not node.get('converged'):
                break
            for key in ('images','energies','forces','imageFmax'):
                result[key].append(copy.deepcopy(resume[key][i]))
            for key in result.get('energyComponents',{}):
                result['energyComponents'][key].append(resume['energyComponents'][key][i])
            for key in result['forceComponents']:
                if key not in resume.get('forceComponents',{}) or len(resume['forceComponents'][key])<=i:
                    raise ValueError('保存されたスキャンの力成分が不足しています。')
                result['forceComponents'][key].append(copy.deepcopy(resume['forceComponents'][key][i]))
            result['scan']['nodes'].append(copy.deepcopy(node))
            if i<len(resume.get('history',[])):
                result['history'].append(copy.deepcopy(resume['history'][i]))
            result['steps'] += node['steps'];result['evaluations'] += node['evaluations']
        if result['images']:
            seed=copy.deepcopy(result['images'][-1])
    index=len(result['images'])
    while index<len(plan):
        task=plan[index];targets=task['targets']
        if task.get('level',0):
            candidates=[i for i,n in enumerate(result['scan']['nodes']) if n['converged'] and n.get('direction','forward')==task['direction']]
            if candidates:
                ranges=np.array([abs(c['stop']-c['start']) for c in coordinates])
                near=min(candidates,key=lambda i:np.linalg.norm((np.array(result['scan']['nodes'][i]['targets'])-targets)/ranges))
                seed=copy.deepcopy(result['images'][near])
        constraints = copy.deepcopy(data.get('internalConstraints',[]))+[
            {'type':c['type'],'atoms':c['atoms'],'value':value} for c,value in zip(coordinates,targets)]
        node_data = {**data,'mode':'optimize','images':[seed],'internalConstraints':constraints}
        if data.get('rigidGroups'):
            node_data['_rigidReference'] = data['images'][0]
        def node_progress(value):
            public = {k:v for k,v in value.items() if k not in ('checkpoint','structureCheckpoint')}
            public.update(phase='scan',scanNode=index,scanTotal=len(plan),scanTargets=targets)
            progress(public)
        optimized = constrained_minimize(node_data,calculate,directory,node_progress)
        node_positions = optimized['images'][0]
        if optimized['converged']:
            seed = copy.deepcopy(node_positions)
        actual = internal_coordinate_values(node_positions,coordinates,data.get('cell')).tolist()
        node = {'index':index,'targets':targets,'actual':actual,'converged':optimized['converged'],
                'reason':optimized['reason'],'steps':optimized['steps'],'evaluations':optimized['evaluations'],
                'effectiveFmax':optimized['effectiveFmax'],'direction':task['direction'],'level':task.get('level',0)}
        for key in ('images','energies','forces','imageFmax'):
            result[key].append(optimized[key][0])
        for key in result['forceComponents']:
            result['forceComponents'][key].append(optimized['forceComponents'][key][0])
        result['scan']['nodes'].append(node)
        result['forceComponentImageIndices']=list(range(len(result['images'])))
        result['steps'] += optimized['steps'];result['evaluations'] += optimized['evaluations']
        result['effectiveFmax'] = max(result['imageFmax'])
        result['history'].append({'step':result['steps'],'scanNode':index,'fmax':optimized['effectiveFmax'],
            'energyEV':optimized['energies'][0],'energies':result['energies'][:],'evaluations':result['evaluations'],
            'componentFmax':optimized['history'][-1]['componentFmax']})
        if index+1==len(plan) and config.get('adaptive',{}).get('enabled'):
            candidates=adaptive_scan_candidates(result,config)
            room=config['adaptive']['maxPoints']-len(plan)
            plan.extend(candidates[:max(0,room)])
            result['scan'].update(plan=copy.deepcopy(plan),totalNodes=len(plan),
                adaptiveStatus={'unresolvedIntervals':len(candidates),'budgetReached':len(candidates)>room})
        progress({'phase':'scan','scanNode':index,'scanTotal':len(plan),'scanTargets':targets,
            'structureCheckpoint':copy.deepcopy(result),
            **({'preview':{'step':result['steps'],'images':copy.deepcopy(result['images']),'energies':result['energies'][:]}} if data.get('livePreview') else {})})
        if not optimized['converged'] and config['stopOnFailure']:
            result['reason']='scan_node_unconverged'
            break
        index+=1
    else:
        result['converged']=all(n['converged'] for n in result['scan']['nodes'])
        result['reason']='converged' if result['converged'] else 'scan_nodes_unconverged'
    result['effectiveFmax']=max(result['imageFmax'],default=0.)
    result['forceComponentImageIndices']=list(range(len(result['images'])))
    return result


def ase_optimize(data, calculate, progress=lambda p: None):
    """Accepted optimization iterates only; Hessian probes are not trajectory frames."""
    atoms = ase_atoms(data, calculate)
    if data['mode']=='ts':
        try:
            from sella import Sella
        except ImportError as error:
            raise ValueError('SellaをこのPython環境に導入してください: python -m pip install "sella>=2.6,<3"') from error
        # Periodic rotations are physical. A pinned slab also breaks global translation.
        projections = dict(proj_rot=False, proj_trans=not bool(data.get('fixedAtoms'))) if any(atoms.pbc) else {}
        optimizer = Sella(atoms, order=1, method=data['optimizer'].removeprefix('sella-'),
                          delta0=data['trustRadius'], internal=False, logfile=None, trajectory=None, **projections)
    else:
        optimizer = (MinimumLBFGS if data['optimizer']=='lbfgs' else MinimumBFGS)(atoms, maxstep=data['maxMove'], logfile=None)
    snapshot=install_optimizer_state(optimizer,data,data['optimizer']) if data['mode']!='ts' else lambda:None
    trajectory, history = {'images': [], 'energies': []}, []

    def checkpoint():
        energy, force = atoms.get_potential_energy(), atoms.get_forces()
        physical = atoms.get_forces(apply_constraint=False)
        maximum = force_max(force)
        positions = atoms.positions.tolist()
        step = len(trajectory['images'])
        trajectory['images'].append(positions); trajectory['energies'].append(float(energy))
        summary = dict(step=step, fmax=maximum, energies=[float(energy)], evaluations=atoms.calc.evaluations,
            rmsForce=float(np.sqrt(np.mean(np.sum(force**2, axis=-1)))), physicalFmax=force_max(physical),
            energyChangeEV=0. if step==0 else float(energy-trajectory['energies'][-2]),
            maxDisplacement=0. if step==0 else force_max(atoms.positions-np.array(trajectory['images'][-2])),
            componentFmax={'physical':force_max(physical), 'effective':maximum, 'constraintCorrection':force_max(force-physical)})
        history.append(summary)
        progress({**summary, 'phase':'optimization', 'checkpoint':dict(positions=positions, energy=float(energy), force=physical.tolist(), fmax=maximum, diagnostic=summary,optimizerState=snapshot()),
            **({'preview':dict(step=step, images=[positions], energies=[float(energy)])} if data.get('livePreview') else {})})

    optimizer.attach(checkpoint, interval=1)
    converged = bool(optimizer.run(fmax=data['fmax'], steps=data['maxSteps']))
    force = atoms.get_forces(); maximum = force_max(force)
    converged = converged and maximum<=data['fmax']
    return dict(images=[atoms.positions.tolist()], energies=[float(atoms.get_potential_energy())], forces=[atoms.get_forces(apply_constraint=False).tolist()],
        imageFmax=[maximum], effectiveFmax=maximum, converged=converged, reason='converged' if converged else 'step_limit',
        optimizerState=snapshot(),steps=len(trajectory['images'])-1, evaluations=atoms.calc.evaluations, mode=data['mode'], optimizer=data['optimizer'],
        climbingImage=None, maxTangentialStep=None, trajectory=trajectory, history=history, fixedAtoms=data.get('fixedAtoms', []),
        forceComponents={'physical':[atoms.get_forces(apply_constraint=False).tolist()], 'effective':[force.tolist()],
                         'constraintCorrection':[(force-atoms.get_forces(apply_constraint=False)).tolist()]},
        validation='saddle-candidate-not-verified' if data['mode']=='ts' else 'minimum-candidate',
        units={'length':'angstrom', 'energy':'eV', 'force':'eV/angstrom'})


def finite_difference_vibrations(data, calculate, directory, progress):
    """Fixed-cell Cartesian force differences for exactly the movable atoms."""
    from ase.vibrations import Vibrations
    settings = data['vibrations']
    movable = [i for i in range(len(data['symbols'])) if i not in data.get('fixedAtoms', [])]
    total = 1 + len(movable)*3*settings['nfree']
    done = 0

    def evaluate(index, positions):
        nonlocal done
        answer = calculate(index, positions)
        done += 1
        progress({'phase':'vibrations', 'vibrationDone':done, 'vibrationTotal':total})
        return answer

    atoms = ase_atoms(data, evaluate)
    vibrations = Vibrations(atoms, indices=movable, name=str(Path(directory)/'vibrations'),
                            delta=settings['delta'], nfree=settings['nfree'])
    try:
        if hasattr(calculate,'prepare_vibrations'):calculate.prepare_vibrations(atoms.positions)
        if getattr(calculate,'workers',1)>1:
            iterator=iter(vibrations.iterdisplace(inplace=False))
            from itertools import islice
            while True:
                chunk=list(islice(iterator,calculate.workers))
                if not chunk:break
                items=[]
                for lane,(disp,displaced) in enumerate(chunk):
                    if has_atomic_collision(displaced.positions,data.get('cell')):
                        raise ValueError('振動変位中に原子衝突を検出しました。')
                    items.append((lane,displaced.positions.copy()))
                for (disp,_),(energy,forces) in zip(chunk,evaluate_many(calculate,items)):
                    with vibrations.cache.lock(disp.name) as handle:
                        if handle is not None:handle.save({'forces':np.asarray(forces)})
                    done+=1
                    progress({'phase':'vibrations','vibrationDone':done,'vibrationTotal':total})
        else:
            vibrations.run()
        return atoms, vibrations.get_vibrations(), done
    finally:
        if hasattr(calculate,'finish_vibrations'):calculate.finish_vibrations()
        vibrations.clean()


class GammaCoordinates:
    """Orthonormal coordinates in movable mass-weighted space at fixed lattice."""
    def __init__(self, atoms, indices):
        from scipy.linalg import null_space
        self.indices = np.asarray(indices, dtype=int)
        self.mass_sqrt = np.repeat(np.sqrt(atoms.get_masses()[self.indices]), 3)
        if len(indices) == len(atoms):
            translations = np.tile(np.eye(3), (len(atoms), 1)) * self.mass_sqrt[:, None]
            self.basis = null_space(translations.T)
        else:
            # When atoms are fixed, rigid translations of just the movable region cost energy.
            self.basis = None

    def reduce(self, cartesian):
        weighted = cartesian / self.mass_sqrt
        return weighted if self.basis is None else self.basis.T @ weighted

    def expand(self, weighted):
        vector = weighted if self.basis is None else self.basis @ weighted
        return (vector / self.mass_sqrt).reshape(-1, 3)

    def hessian(self, cartesian):
        weighted = cartesian / np.outer(self.mass_sqrt, self.mass_sqrt)
        return weighted if self.basis is None else self.basis.T @ weighted @ self.basis


def gamma_quanta(eigenvalues):
    from ase import units
    conversion = units._hbar * units.m / np.sqrt(units._e * units._amu)
    return conversion * np.sqrt(eigenvalues.astype(complex))


def gamma_harmonic_thermo(energies, settings):
    """Independent oscillators in this supercell, using only retained positive frequencies."""
    from ase.units import invcm, kB
    real = energies.imag == 0
    retained = real & (energies.real > settings['cutoffCM'] * invcm)
    quanta = energies.real[retained]
    kT = kB * settings['temperatureK']
    x = quanta / kT
    # exp(-x) and expm1 remain well-conditioned at both large and small x.
    denominator = -np.expm1(-x)
    log_partition_term = np.log(denominator)
    zpe = .5 * quanta.sum()
    entropy = kB * np.sum(x * np.exp(-x) / denominator - log_partition_term)
    return dict(**settings, includedModes=int(retained.sum()), omittedImaginary=int((~real).sum()),
                omittedLowOrZero=int((real & ~retained).sum()), zpeEV=float(zpe),
                vibrationalHelmholtzEV=float(zpe + kT*log_partition_term.sum()),
                entropyEVPerK=float(entropy))


def vibration_analysis(data, calculate, directory, progress=lambda p: None):
    from ase.units import invcm
    settings = data['vibrations']
    atoms, modes, done = finite_difference_vibrations(data, calculate, directory, progress)
    metadata = {}
    if any(atoms.pbc):
        coords = GammaCoordinates(atoms, modes.get_indices())
        eigenvalues, eigenvectors = np.linalg.eigh(coords.hessian(modes.get_hessian_2d()))
        energies = gamma_quanta(eigenvalues)
        frequencies = energies / invcm
        vectors = np.zeros((len(energies), len(atoms), 3))
        for i, axis in enumerate(eigenvectors.T):
            vectors[i, coords.indices] = coords.expand(axis)
        projected = 3 if coords.basis is not None else 0
        metadata = dict(spectrum='gamma', activeAtoms=coords.indices.tolist(), projectedTranslations=projected)
        if 'harmonicThermo' in settings:
            metadata['harmonicThermo'] = gamma_harmonic_thermo(energies, settings['harmonicThermo'])
        note = '固定セルのΓ点。可動原子のHessianを使用し、全原子可動時は剛体並進3方向を除きます。'
    else:
        frequencies, energies = modes.get_frequencies(), modes.get_energies()
        vectors = modes.get_modes(all_atoms=True)
        note = '全3Nモード。並進・回転を射影除去していません。表示振幅は任意です。'
    if not np.isfinite(frequencies).all() or not np.isfinite(energies).all() or not np.isfinite(vectors).all():
        raise ValueError('振動解析の結果が非有限値です。')
    result = dict(schema='molecule-vibrations/1', status='completed', settings=settings,
        frequenciesCM=np.abs(frequencies).tolist(), imaginary=(frequencies.imag>0).tolist(),
        quantaMEV=(np.abs(energies)*1000).tolist(), modes=vectors.tolist(), masses=atoms.get_masses().tolist(),
        significantImaginaryCount=int(np.sum(frequencies.imag>settings['imaginaryThreshold'])),
        evaluations=done, positions=atoms.positions.tolist(), symbols=data['symbols'],
        units={'frequency':'cm^-1', 'quantum':'meV', 'displacement':'ASE Cartesian normal modes'},
        note=note, **metadata)
    if not any(atoms.pbc):
        # Keep the 3N ASE indices for Cartesian mode vectors and old exports.
        # Only internal curvatures determine the order of a molecular saddle.
        quanta, geometry, removed = projected_vibrational_quanta(result)
        frequencies_cm = quanta / invcm
        result['projected'] = dict(geometry=geometry, removedRigidMotions=removed,
            frequenciesCM=frequencies_cm.tolist(),
            significantImaginaryCount=int(np.count_nonzero(frequencies_cm < -settings['imaginaryThreshold'])))
    return result


@lru_cache(maxsize=1)
def md_nose_hoover_class():
    """Adapt ASE's chain constructor to a count of active Cartesian DOFs."""
    from inspect import signature
    try:
        from ase.md.nose_hoover_chain import NoseHooverChainThermostat
    except ImportError:
        return None
    parameters = signature(NoseHooverChainThermostat).parameters
    if 'ndof' in parameters:
        return NoseHooverChainThermostat
    if 'num_atoms_global' in parameters:
        # Earlier versions use 3*num_atoms_global for the target and first mass.
        # Whole-atom fixation and COM projection remove multiples of three DOFs.
        def create(*, ndof, **kwargs):
            return NoseHooverChainThermostat(num_atoms_global=ndof // 3, **kwargs)
        return create
    return None


def md_thermostats():
    if md_nose_hoover_class() is None:
        return ['langevin', 'bussi']
    return ['nose-hoover-chain', 'bussi', 'langevin']


def validate_md(data, result):
    """Validate clock, output and thermostat settings independently of the potential."""
    options = data.get('md', {})
    allowed = {'ensemble', 'timestepFs', 'temperatureK', 'frictionPerPs', 'sampleEvery',
               'seed', 'removeCOM', 'massesAmu', 'initialVelocitiesAngstromPerFs',
               'thermostat', 'thermostatTimeFs', 'barostat', 'pressureBar', 'barostatInterval',
               'volumeStepPercent', 'recordPressure'}
    if not isinstance(options, dict) or set(options) - allowed:
        raise ValueError('MDの設定項目を確認してください。')
    n_atoms = len(result['symbols'])
    steps = number(data.get('maxSteps', 100), 'MDのステップ数', 1, 100000, True)
    stride = number(options.get('sampleEvery', 10), 'MDの保存間隔', 1, 100000, True)
    frame_count = 1 + (steps + stride - 1) // stride
    if frame_count > 1000 or n_atoms * frame_count > 100000:
        raise ValueError('軌跡は1000フレーム、延べ100000原子までです。保存間隔を広げてください。')
    ensemble = options.get('ensemble', 'nve')
    if ensemble not in ('nve', 'nvt', 'npt'):
        raise ValueError('MDのアンサンブルにはNVE、NVT、NPTを指定してください。')
    remove = options.get('removeCOM', True)
    if type(remove) is not bool:
        raise ValueError('重心運動の除去には真偽値を指定してください。')
    settings = dict(ensemble=ensemble, sampleEvery=stride,
                    timestepFs=number(options.get('timestepFs', .5), '時間刻み (fs)', .001, 10),
                    temperatureK=number(options.get('temperatureK', 300), '温度 (K)', 0, 10000),
                    seed=number(options.get('seed', 42), '乱数シード', 0, 2**32 - 1, True),
                    removeCOM=remove and n_atoms > 1)
    if ensemble == 'nve':
        if any(key in options for key in ('thermostat', 'thermostatTimeFs', 'frictionPerPs')):
            raise ValueError('NVEには熱浴の設定を指定できません。')
    else:
        # 1.21 normalized NVT jobs always saved a Langevin friction coefficient.
        legacy = ensemble == 'nvt' and 'frictionPerPs' in options
        baths = md_thermostats()
        thermostat = options.get('thermostat', 'langevin' if legacy else baths[0])
        if thermostat == 'nose-hoover-chain' and thermostat not in baths:
            raise ValueError('Nosé–Hoover鎖にはASE 3.25以降が必要です。'
                             'ブリッジの環境で python -m pip install "ase>=3.25,<4" を実行してください。')
        if thermostat not in baths:
            raise ValueError('MDの熱浴にはNosé–Hoover鎖、Langevin、Bussiを指定してください。')
        settings['thermostat'] = thermostat
        if thermostat == 'langevin':
            if 'thermostatTimeFs' in options:
                raise ValueError('Langevin熱浴には摩擦係数を指定してください。')
            settings['frictionPerPs'] = number(options.get('frictionPerPs', 10), '摩擦係数 (/ps)', .001, 1000)
        else:
            if 'frictionPerPs' in options or settings['temperatureK'] <= 0:
                raise ValueError('Nosé–Hoover鎖とBussi熱浴には正の温度と熱浴の緩和時間を指定してください。')
            settings['thermostatTimeFs'] = number(options.get('thermostatTimeFs', 100),
                                                   '熱浴の緩和時間 (fs)', .001, 100000)
    validate_md_pressure(options, settings, result)
    if 'massesAmu' in options:
        values = options['massesAmu']
        if not isinstance(values, list) or len(values) != n_atoms:
            raise ValueError('massesAmuは全原子に対応する質量 (u) またはnullの配列です。')
        settings['massesAmu'] = [None if m is None else number(m, '原子質量 (u)', .01, 1000) for m in values]
    if 'initialVelocitiesAngstromPerFs' in options:
        velocities = options['initialVelocitiesAngstromPerFs']
        if (not isinstance(velocities, list) or len(velocities) != n_atoms or
                any(not isinstance(v, list) or len(v) != 3 for v in velocities)):
            raise ValueError('初速度は入力の原子順にN行×3成分をÅ/fsで指定してください。')
        settings['initialVelocitiesAngstromPerFs'] = [
            [number(value, '初速度 (Å/fs)', -10, 10) for value in row] for row in velocities]
    result.update(maxSteps=steps, md=settings)


def validate_md_pressure(options, settings, result):
    npt = settings['ensemble'] == 'npt'
    record = options.get('recordPressure', False)
    if type(record) is not bool:
        raise ValueError('圧力の記録には真偽値を指定してください。')
    if npt or record:
        if not result.get('cell') or not all(result['cell']['pbc']):
            raise ValueError('圧力の計算には3方向が周期的なセルが必要です。')
    if 'recordPressure' in options:
        settings['recordPressure'] = npt or record
    choices = ('barostat', 'pressureBar', 'barostatInterval', 'volumeStepPercent')
    if not npt:
        if any(k in options for k in choices):
            raise ValueError('圧力浴の設定はNPT専用です。')
        return
    if settings['temperatureK'] <= 0:
        raise ValueError('NPTの熱浴には正の温度が必要です。')
    if options.get('barostat', 'mc-isotropic') != 'mc-isotropic':
        raise ValueError('NPTの圧力浴には等方Monte Carloを指定してください。')
    settings['barostat'] = 'mc-isotropic'
    settings['pressureBar'] = number(options.get('pressureBar', 1), '目標圧力 (bar)', 1e-6, 1e7)
    settings['barostatInterval'] = number(options.get('barostatInterval', 25), '体積試行間隔', 1, 100000, True)
    settings['volumeStepPercent'] = number(options.get('volumeStepPercent', 1), '対数体積の試行幅 (%)', .001, 30)


def md_masses(data):
    masses = [atomic_masses[atomic_numbers[s]] for s in data['symbols']]
    for i, mass in enumerate(data['md'].get('massesAmu', [])):
        if mass is not None:
            masses[i] = mass
    return np.asarray(masses, dtype=float)


def md_needs_stress(data):
    settings = data.get('md', {})
    return settings.get('ensemble') == 'npt' or settings.get('recordPressure', False)


def llmlip_stress_supported(model, head):
    # Native capability includes untrained energy derivatives for some UMA
    # heads. Use the heads trained on stress for cell changes and pressure.
    return (model.get('stress', False) and model['periodic'] != 'none'
            and (model['architecture'] != 'uma-v1' or head in UMA_STRESS_TASKS))


def md_capabilities(config):
    pressure = (config['engine'] == 'tblite'
                or (config['engine'] == 'uma' and config.get('umaTask') in UMA_STRESS_TASKS)
                or (config['engine'] == 'llmlip' and any(
                    llmlip_stress_supported(model, head)
                    for model in config['llmlipModels'] if model.get('available')
                    for head in model.get('heads') or [None])))
    baths = md_thermostats()
    return dict(ensembles=['nve', 'nvt', 'npt'] if pressure else ['nve', 'nvt'],
                defaultThermostat=baths[0], thermostats=baths,
                barostats=['mc-isotropic'] if pressure else [], pressureMeasurement=pressure,
                fixedAtoms=True, maxSteps=100000, maxFrames=1000, maxAtomFrames=100000)


def md_result(data, frames, reason):
    """Assemble an exact measured trajectory, also used for interrupted jobs."""
    last = frames[-1]
    history = [dict(step=p['step'], timeFs=p['timeFs'], potentialEnergyEV=p['energy'],
                    kineticEnergyEV=p['kineticEnergyEV'], totalEnergyEV=p['totalEnergyEV'],
                    temperatureK=p['temperatureK'], evaluations=p.get('evaluations', p['step'] + 1),
                    **{key:p[key] for key in ('volumeA3','pressureBar','volumeAttempts','volumeAccepted') if key in p})
               for p in frames]
    keys = {'images':'positions', 'energies':'energy', 'stepNumbers':'step', 'timeFs':'timeFs',
            'kineticEV':'kineticEnergyEV', 'totalEV':'totalEnergyEV', 'temperatureK':'temperatureK'}
    pressure_result = {}
    if 'cell' in last:
        keys.update(cells='cell', volumeA3='volumeA3', pressureBar='pressureBar')
        pressure_result = {key:last[key] for key in ('cell','volumeA3','pressureBar','volumeAttempts','volumeAccepted') if key in last}
        pressure_result['cells'] = [last['cell']]
    trajectory = {name:[p[key] for p in frames] for name, key in keys.items()}
    trajectory.update(checkpoint_components(frames))
    settings = data['md']
    return dict(mode='md', md=settings, steps=last['step'], evaluations=last.get('evaluations', last['step'] + 1),
                reason=reason, converged=False, images=[last['positions']], energies=[last['energy']],
                forces=[last['force']], imageFmax=[last['fmax']], effectiveFmax=last.get('mobileFmax', last['fmax']),
                masses=md_masses(data).tolist(), velocitiesAngstromPerFs=last['velocitiesAngstromPerFs'],
                degreesOfFreedom=3 * (len(data['symbols']) - len(data.get('fixedAtoms', [])) - int(settings['removeCOM'])),
                **({'fixedAtoms':data['fixedAtoms']} if data.get('fixedAtoms') else {}),
                trajectory=trajectory, history=history, climbingImage=None,
                units={'time':'fs', 'length':'angstrom', 'energy':'eV', 'force':'eV/angstrom',
                       'velocity':'angstrom/fs', 'temperature':'K', 'mass':'u',
                       **({'volume':'angstrom^3','pressure':'bar'} if pressure_result else {})},
                **pressure_result,
                **({'forceField':copy.deepcopy(data['forceField'])} if 'forceField' in data else {}),
                **({'surfaceInterpretation':'amf-model-surface-not-state-transition-dynamics'} if 'modelF' in data else {}),
                **checkpoint_components([last]))


def append_md_sample(frames, frame):
    # Only the newest sample needs full vectors for a terminal or interrupted result.
    # Replace the local entry, leaving any frame pending serialization by IPC intact.
    if frames:
        frames[-1] = {key:value for key,value in frames[-1].items()
                      if key not in ('force', 'velocitiesAngstromPerFs')}
    frames.append(frame)


def md_global_thermostat(settings, masses, dof, rng):
    """Build the half-step propagator acting on the thermostatted velocities."""
    kT = ase_units.kB * settings['temperatureK']
    dt = settings['timestepFs'] * ase_units.fs / 2
    tau = settings['thermostatTimeFs'] * ase_units.fs
    if settings['thermostat'] == 'nose-hoover-chain':
        chain_class = md_nose_hoover_class()
        if chain_class is None:
            raise ValueError('Nosé–Hoover鎖にはASE 3.25以降が必要です。')
        chain = chain_class(ndof=dof, masses=masses,
                            temperature_K=settings['temperatureK'], tdamp=tau)

        def propagate(v):
            with np.errstate(over='raise', invalid='raise', divide='raise'):
                try:
                    return chain.integrate_nhc(v * masses, dt) / masses
                except FloatingPointError as error:
                    raise ValueError('Nosé–Hoover鎖の積分が発散しました。時間刻みを小さくするか、'
                                     '熱浴の緩和時間を長くしてください。') from error
        return propagate

    # Exact finite-time kinetic-energy transition of Bussi et al. (2007).
    # The sign follows Bussi et al. (2009), App. A, Eq. A6d (relevant to small systems).
    c = math.exp(-dt / tau)
    variance = -math.expm1(-dt / tau) * kT

    def propagate(v):
        twice_kinetic = float(np.sum(masses * v**2))
        if twice_kinetic == 0.:
            # At rest the old direction is undefined. Draw an isotropic direction
            # together with the exact central chi-square kinetic energy.
            trial = np.sqrt(variance / masses) * rng.standard_normal(v.shape)
            if settings['removeCOM']:
                trial -= np.sum(trial * masses, axis=0) / np.sum(masses)
            return trial
        parallel = math.sqrt(c * twice_kinetic) + math.sqrt(variance) * rng.standard_normal()
        perpendicular_sq = variance * rng.chisquare(dof - 1)
        scale = math.copysign(math.hypot(parallel, math.sqrt(perpendicular_sq)), parallel)
        return v * (scale / math.sqrt(twice_kinetic))
    return propagate


def md_log_volume_acceptance(n_atoms, log_ratio, volume, energy_change, target_pressure, kT):
    # Uniform proposals in ln V require the spatial Jacobian V**N AND the
    # dV = V d(ln V) measure. No position/COM coordinate is constrained.
    pv_change = target_pressure * volume * math.expm1(log_ratio)
    return (n_atoms + 1) * log_ratio - (energy_change + pv_change) / kT


def md_pressure_observation(settings, dof, lattice, stress, thermo):
    volume = abs(float(np.linalg.det(lattice)))
    kinetic_term = 2 * thermo['kineticEnergyEV']
    if settings['ensemble'] == 'npt' and settings['removeCOM']:
        # Restore the kinetic pressure of the integrated-out COM translation.
        # Keep the correct finite-system NPT estimator even for small cells.
        kinetic_term = ase_units.kB * (dof * thermo['temperatureK'] + 3 * settings['temperatureK'])
    pressure = (kinetic_term / volume - float(np.trace(stress))) / (3 * ase_units.bar)
    if not math.isfinite(pressure):
        raise ValueError('MDセルの計算圧力が有限値ではありません。')
    return dict(volumeA3=volume, pressureBar=pressure)


def molecular_dynamics(data, calculate, progress=lambda _: None):
    """Integrate classical Cartesian motion in ASE mechanical units."""
    settings = data['md']
    positions = np.array(data['images'][0], dtype=float)
    fixed = data.get('fixedAtoms', [])
    mobile = slice(None)
    if fixed:
        mobile = np.ones(len(positions), dtype=bool)
        mobile[fixed] = False
    masses = md_masses(data)[mobile, None]
    total_mass = np.sum(masses)
    dt_fs = settings['timestepFs']
    dt = dt_fs * ase_units.fs
    rng = np.random.default_rng(settings['seed'])
    sigma = np.sqrt(ase_units.kB * settings['temperatureK'] / masses)
    remove_com = settings['removeCOM']
    dof = 3 * (len(masses) - int(remove_com))

    def com_velocity(v):
        return np.sum(v * masses, axis=0) / total_mass

    # Sampling a Maxwell distribution preserves the fluctuations in instantaneous K.
    if 'initialVelocitiesAngstromPerFs' in settings:
        velocity = np.array(settings['initialVelocitiesAngstromPerFs'], dtype=float)[mobile] / ase_units.fs
    else:
        velocity = sigma * rng.standard_normal((len(masses), 3))
    if remove_com:
        velocity -= com_velocity(velocity)
    thermostat = settings.get('thermostat', 'langevin' if settings['ensemble'] == 'nvt' else None)
    global_bath = None
    if thermostat in ('nose-hoover-chain', 'bussi'):
        propagate = md_global_thermostat(settings, masses, dof, rng)
        def global_bath(v):
            if not remove_com:
                return propagate(v)
            center = com_velocity(v)
            return center + propagate(v - center)
    if thermostat == 'langevin':
        exponent = settings['frictionPerPs'] * dt_fs / 1000.
        damping = math.exp(-exponent)
        noise_scale = sigma * math.sqrt(-math.expm1(-2 * exponent))

    npt = settings['ensemble'] == 'npt'
    lattice = None
    accepted_volumes = 0
    if npt or settings.get('recordPressure'):
        lattice = np.array(data['cell']['vectors'], dtype=float)
        if not hasattr(calculate, 'with_cell'):
            raise ValueError('この接続ではセル応力を評価できません。')
    if npt:
        log_width = settings['volumeStepPercent'] / 100
        target_pressure = settings['pressureBar'] * ase_units.bar
        kT = settings['temperatureK'] * ase_units.kB

    def evaluate(x, box, index=0):
        if not np.isfinite(x).all() or np.max(np.abs(x)) > 1e4:
            raise ValueError('MD座標が有限値または10000 Åの範囲を超えました。時間刻みを確認してください。')
        stress = None
        if box is None:
            energy, force = calculate(index, x)
        else:
            if not np.isfinite(box).all() or np.max(np.abs(box)) > 1e4 or abs(np.linalg.det(box)) < 1e-6:
                raise ValueError('MDのセルが計算可能な数値範囲を超えました。')
            energy, force, stress = calculate.with_cell(index, x, box)
            stress = np.asarray(stress, dtype=float)
            if stress.shape != (3, 3) or not np.isfinite(stress).all():
                raise ValueError('MDのセル応力が不正です。')
        force = np.asarray(force, dtype=float)
        if not np.isfinite(energy) or force.shape != x.shape or not np.isfinite(force).all():
            raise ValueError('MDのポテンシャルエネルギーまたは力が不正です。')
        return float(energy), force, stress

    def thermodynamics(v, potential):
        kinetic = .5 * np.sum(masses * v**2)
        # External forces can accelerate the COM. Its kinetic energy contributes to E,
        # while the reported internal temperature omits those three translations.
        thermal = .5 * np.sum(masses * (v - com_velocity(v))**2) if remove_com else kinetic
        total = kinetic + potential
        if not math.isfinite(total) or not math.isfinite(thermal):
            raise ValueError('MDの運動エネルギーが発散しました。時間刻みを確認してください。')
        return dict(kineticEnergyEV=float(kinetic), totalEnergyEV=float(total),
                    temperatureK=float(2 * thermal / (dof * ase_units.kB)))

    frames = []
    energy, force, stress = evaluate(positions, lattice)
    if thermostat == 'nose-hoover-chain' and not npt and not np.any(velocity) and not np.any(force[mobile]):
        raise ValueError('全原子の速度と力がゼロのため、決定論的なNosé–Hoover鎖では運動が始まりません。'
                         '初速度をMaxwell–Boltzmann分布から生成するか、BussiまたはLangevin熱浴を選んでください。')
    thermo = thermodynamics(velocity, energy)

    def report(step, sample):
        event = dict(phase='md', step=step, timeFs=step * dt_fs, potentialEnergyEV=energy,
                     evaluations=step + 1, **thermo)
        if lattice is not None:
            event.update(md_pressure_observation(settings, dof, lattice, stress, thermo))
        if npt:
            attempts = step // settings['barostatInterval']
            event.update(evaluations=step + 1 + attempts, volumeAttempts=attempts, volumeAccepted=accepted_volumes)
        if sample:
            xyz = positions.tolist()
            full_velocity = np.zeros_like(positions)
            full_velocity[mobile] = velocity * ase_units.fs
            frame = dict(step=step, timeFs=step * dt_fs, positions=xyz, energy=energy,
                         force=force.tolist(), fmax=force_max(force),
                         velocitiesAngstromPerFs=full_velocity.tolist(), **thermo)
            if fixed:
                frame['mobileFmax'] = force_max(force[mobile])
            if lattice is not None:
                frame.update(cell={'vectors':lattice.tolist(), 'pbc':[True]*3},
                             volumeA3=event['volumeA3'], pressureBar=event['pressureBar'])
            if npt:
                frame.update(evaluations=event['evaluations'], volumeAttempts=attempts, volumeAccepted=accepted_volumes)
            append_md_sample(frames, frame)
            event['mdCheckpoint'] = frame
            if data.get('livePreview'):
                event['preview'] = dict(step=step, images=[xyz], energies=[energy], timeFs=[event['timeFs']],
                                        temperatureK=[thermo['temperatureK']])
                if lattice is not None:
                    event['preview'].update(cell=frame['cell'], cells=[frame['cell']],
                                            pressureBar=[frame['pressureBar']], volumeA3=[frame['volumeA3']])
        progress(event)

    report(0, True)
    for step in range(1, data['maxSteps'] + 1):
        try:
            # B (half kick). The OU update lies between the two half drifts in BAOAB.
            starting = global_bath(velocity) if global_bath else velocity
            half = starting + .5 * dt * force[mobile] / masses
            trial = positions.copy()
            if thermostat == 'langevin':
                trial[mobile] += .5 * dt * half
                noise = noise_scale * rng.standard_normal(half.shape)
                if remove_com:
                    # Couple the bath only to relative velocities. No atom is anchored.
                    center = com_velocity(half)
                    noise -= com_velocity(noise)
                    half = center + damping * (half - center) + noise
                else:
                    half = damping * half + noise
                trial[mobile] += .5 * dt * half
            else:
                trial[mobile] += dt * half
            trial_lattice = lattice
            trial_energy, trial_force, trial_stress = evaluate(trial, trial_lattice)
            trial_velocity = half + .5 * dt * trial_force[mobile] / masses
            if global_bath:
                trial_velocity = global_bath(trial_velocity)
            accepted = False
            if npt and step % settings['barostatInterval'] == 0:
                log_ratio = rng.uniform(-log_width, log_width)
                scale = math.exp(log_ratio / 3)
                proposed_lattice, proposed_positions = scale * lattice, scale * trial
                # Use a separate calculator index for candidate electronic states.
                # A rejected trial cannot change the propagation lane's SCF restart.
                proposed_energy, proposed_force, proposed_stress = evaluate(proposed_positions, proposed_lattice, 1)
                log_accept = md_log_volume_acceptance(len(masses), log_ratio, abs(np.linalg.det(lattice)),
                                                       proposed_energy - trial_energy, target_pressure, kT)
                if math.log1p(-rng.random()) <= min(0., log_accept):
                    trial_lattice, trial = proposed_lattice, proposed_positions
                    trial_energy, trial_force, trial_stress = proposed_energy, proposed_force, proposed_stress
                    accepted = True
            trial_thermo = thermodynamics(trial_velocity, trial_energy)
        except Exception:
            # Preserve the last fully integrated state if a force call fails off stride.
            if frames[-1]['step'] != step - 1:
                report(step - 1, True)
            raise
        positions, velocity, energy, force, thermo = trial, trial_velocity, trial_energy, trial_force, trial_thermo
        lattice, stress = trial_lattice, trial_stress
        accepted_volumes += int(accepted)
        report(step, step % settings['sampleEvery'] == 0 or step == data['maxSteps'])
    return md_result(data, frames, 'completed')


def calculate_job(data, calculate, directory, progress=lambda p: None):
    if data.get('cellOptimization',{}).get('mode','fixed')!='fixed':
        result = optimize_cell(data, calculate, progress)
    elif data['mode']=='md':
        result = molecular_dynamics(data, calculate, progress)
    elif data['mode']=='irc':
        result = irc_calculation(data, calculate, directory, progress)
    elif data['mode']=='scan':
        result = relaxed_scan(data, calculate, directory, progress)
    elif (any(data.get(k) for k in ('internalConstraints','groupConstraints','fixedComponents','rigidGroups')) or data.get('optimizer') in ('staged','precon-lbfgs') ) and data['mode'] in ('optimize', 'afir'):
        result = constrained_minimize(data, calculate, directory, progress)
    elif data['mode']=='dsafir':
        result = dsafir_search(data, calculate, progress)
    elif data['mode']=='afir':
        result = afir_relax(data, calculate, progress)
    elif data['mode']=='ts' or (data['mode']=='optimize' and data.get('optimizer','fire')!='fire'):
        result = ase_optimize(data, calculate, progress)
    else:
        result = relax({**data, 'mode':'evaluate'} if data['mode']=='vibrations' else data, calculate, progress)
        result['mode'] = data['mode']
        if data['mode']=='optimize':
            result['optimizer'] = 'fire'
    if 'vibrations' in data:
        # A failed Hessian calculation must not discard a valid optimized structure.
        progress({'structureCheckpoint':copy.deepcopy(result)})
        try:
            result['vibrations'] = vibration_analysis({**data, 'images':result['images']}, calculate, directory, progress)
        except Exception as error:
            result['vibrations'] = {'status':'failed', 'error':str(error)[:2500]}
    if 'thermochemistry' in data:
        try:
            result['thermochemistry'] = thermochemistry_analysis(data, result)
        except Exception as error:
            result['thermochemistry'] = {'status':'failed', 'error':str(error)[:2500]}
    return result


def validate_irc_settings(data, normalized):
    """IRC has a mass-weighted path length, distinct from Cartesian maxMove."""
    if normalized['mode'] != 'irc':
        if 'irc' in data:
            raise ValueError('irc設定はIRC計算専用です。')
        return
    settings = data.get('irc', {})
    if not isinstance(settings, dict) or set(settings)-{'direction', 'stepSize', 'relaxEndpoints', 'imaginaryThreshold'}:
        raise ValueError('IRC設定が不正です。')
    direction = settings.get('direction', 'both')
    if direction not in ('both', 'forward', 'reverse') or type(settings.get('relaxEndpoints', True)) is not bool:
        raise ValueError('IRC方向はboth/forward/reverse、端点緩和は真偽値で指定してください。')
    if len(normalized['images']) != 1 or len(normalized['symbols']) > 200:
        raise ValueError('IRCは200原子以下の単一TS候補構造から開始します。')
    cell = normalized.get('cell')
    periodic = bool(cell and any(cell['pbc']))
    if (normalized.get('fixedAtoms') and not periodic) or data.get('internalConstraints') or data.get('constraints') or data.get('afir') or data.get('vibrations'):
        raise ValueError('IRCには拘束・人工力・同時振動解析を指定できません。')
    normalized['irc'] = dict(direction=direction,
        stepSize=number(settings.get('stepSize', .1), 'IRCステップ幅 (Å√amu)', .005, .5),
        relaxEndpoints=settings.get('relaxEndpoints', True))
    if periodic:
        normalized['irc']['imaginaryThreshold'] = number(settings.get('imaginaryThreshold', 20), 'Γ点虚振動閾値', 0, 1000)
    elif 'imaginaryThreshold' in settings:
        raise ValueError('IRCの虚振動閾値指定は周期セルのΓ点検証用です。')


def periodic_irc_optimizer(atoms, modes, initial_hessian, settings):
    """Run Sella IRC in a Euclidean basis of physical mass-weighted displacements.

    ASE's solver-facing triples are coordinates in that basis. Every energy and
    force is evaluated on the complete original structure with its original cell.
    """
    from ase import Atoms
    from ase.calculators.calculator import Calculator, all_changes
    from sella import IRC

    origin = atoms.positions.copy()
    weighted = Atoms(numbers=[1]*(len(initial_hessian)//3))
    weighted.set_masses(np.ones(len(weighted)))

    def synchronize():
        atoms.positions[modes.indices] = origin[modes.indices] + modes.expand(weighted.positions.ravel())

    class WeightedCalculator(Calculator):
        implemented_properties = ['energy', 'forces']

        def calculate(self, atoms=None, properties=('energy','forces'), system_changes=all_changes):
            super().calculate(atoms, properties, system_changes)
            synchronize()
            self.results = dict(energy=physical.get_potential_energy(),
                                forces=modes.reduce(physical.get_forces()[modes.indices].ravel()).reshape(-1, 3))

    physical = atoms
    weighted.calc = WeightedCalculator()

    class PeriodicIRC(IRC):
        def converged(self, forces=None):
            if self.first:
                return False
            synchronize()
            curvatures = self.pes.H.evals
            return (curvatures is not None and curvatures[0] > 0 and
                    force_max(physical.get_forces()) <= self.fmax)

    optimizer = PeriodicIRC(weighted, dx=settings['stepSize'], ninner_iter=50, keep_going=False,
                            hessian_function=lambda _: initial_hessian.copy(), logfile=None, trajectory=None)
    return optimizer, synchronize


def irc_calculation(data, calculate, directory, progress=lambda p: None):
    """Sella mass-weighted IRC; only accepted outer iterates are path frames."""
    try:
        from sella import IRC
    except ImportError as error:
        raise ValueError('IRCにはSellaが必要です: python -m pip install "sella>=2.6,<3"') from error
    settings = data['irc']
    directions = ('reverse', 'forward') if settings['direction'] == 'both' else (settings['direction'],)
    initial = np.asarray(data['images'][0], dtype=float)
    energy0, force0 = calculate(0, initial.copy())
    force0 = np.asarray(force0, dtype=float)
    if not math.isfinite(energy0) or force0.shape != initial.shape or not np.isfinite(force0).all():
        raise ValueError('IRC初期構造のエネルギー・力が不正です。')
    movable = [i for i in range(len(initial)) if i not in data.get('fixedAtoms', [])]
    origin_fmax = force_max(force0[movable])
    if origin_fmax > data['fmax']:
        raise ValueError('IRC初期構造の最大力が収束閾値を超えています。先にTS最適化を収束させてください。')
    origin = dict(positions=initial.tolist(), energy=float(energy0), force=force0.tolist(), fmax=origin_fmax, phase='ts')
    branch_frames = {direction:[copy.deepcopy(origin)] for direction in directions}
    branches, history = {}, []
    atoms = ase_atoms(data, calculate)
    # Preserve ASE masses; initialize a single Sella saddle mode for both
    # branches. Calling irun again restores the TS Hessian and coordinates
    # before applying the opposite sign to that same initial mode.
    atoms.set_masses(atoms.get_masses())
    periodic = any(atoms.pbc)
    hessian_evaluations = 0
    if periodic:
        from ase.units import invcm
        gamma_settings = dict(nfree=2, delta=.004, imaginaryThreshold=settings['imaginaryThreshold'])

        def curvature_at_current_geometry(stage):
            nonlocal hessian_evaluations
            vib_input = {**data, 'images':[atoms.positions.tolist()], 'vibrations':gamma_settings}
            _, vibrations, count = finite_difference_vibrations(
                vib_input, calculate, directory, lambda update: progress({**update, 'ircGammaStage':stage}))
            hessian_evaluations += count
            coordinates = GammaCoordinates(atoms, vibrations.get_indices())
            hessian = coordinates.hessian(vibrations.get_hessian_2d())
            frequencies = gamma_quanta(np.linalg.eigvalsh(hessian)) / invcm
            imaginary = frequencies.imag[frequencies.imag > settings['imaginaryThreshold']]
            return coordinates, hessian, imaginary.tolist()

        coordinates, hessian, saddle_imaginary = curvature_at_current_geometry('saddle')
        if len(saddle_imaginary) != 1:
            raise ValueError(f'周期IRCには有意なΓ点虚振動が1本のTSが必要です（検出 {len(saddle_imaginary)} 本）。')
        optimizer, synchronize = periodic_irc_optimizer(atoms, coordinates, hessian, settings)
    else:
        optimizer = IRC(atoms, dx=settings['stepSize'], ninner_iter=50,
                        keep_going=False, logfile=None, trajectory=None)

    def force_diagnostics(force):
        maximum = force_max(force)
        return dict(physicalFmax=maximum, rmsForce=float(np.sqrt(np.mean(np.sum(force**2, axis=-1)))),
                    componentFmax={'physical':maximum}, forceMeaning='physical-force-not-irc-update')

    def assembled(reason='running'):
        reverse = list(reversed(branch_frames.get('reverse', [origin])))
        forward = branch_frames.get('forward', [origin])
        frames = reverse + forward[1:] if settings['direction'] == 'both' else (reverse if settings['direction'] == 'reverse' else forward)
        ts_index = len(reverse)-1 if settings['direction'] in ('both', 'reverse') else 0
        end_forces = [items[-1]['fmax'] for items in branch_frames.values()]
        endpoints = sorted(set((0, len(frames)-1)))
        return dict(mode='irc', images=[f['positions'] for f in frames], energies=[f['energy'] for f in frames],
            forces=[f['force'] for f in frames], imageFmax=[f['fmax'] for f in frames],
            effectiveFmax=max(end_forces), steps=sum(len(items)-1 for items in branch_frames.values()), evaluations=1+atoms.calc.evaluations+hessian_evaluations,
            converged=reason == 'converged', reason=reason, climbingImage=None, tsIndex=ts_index,
            history=copy.deepcopy(history), branches=copy.deepcopy(branches), irc=settings, fixedAtoms=data.get('fixedAtoms', []),
            diagnostics=copy.deepcopy(history[-1]['diagnostics']) if history else force_diagnostics(force0),
            forceComponents={'physical':[frames[i]['force'] for i in endpoints]}, forceComponentImageIndices=endpoints,
            forceComponentNote='物理力のみ。IRCの質量重み付き経路追跡による更新方向ではありません。',
            framePhases=[f['phase'] for f in frames], masses=atoms.get_masses().tolist(),
            validation='irc-from-stationary-saddle-candidate-endpoint-identities-not-verified',
            **({'saddleGammaImaginaryCM':saddle_imaginary, 'gammaDisplacementA':gamma_settings['delta']} if periodic else {}),
            units={'length':'angstrom', 'energy':'eV', 'force':'eV/angstrom', 'ircStep':'angstrom*sqrt(amu)'})

    def checkpoint():
        if periodic and phase == 'irc':
            synchronize()
        p = atoms.positions.tolist()
        f, e = atoms.get_forces(apply_constraint=False), float(atoms.get_potential_energy())
        if p == branch_frames[direction][-1]['positions']:
            return
        maximum = force_max(f[movable])
        previous = branch_frames[direction][-1]
        diagnostics = force_diagnostics(f)
        diagnostics.update(energyChangeEV=abs(e-previous['energy']),
            maxDisplacement=force_max(np.asarray(p)-previous['positions']))
        branch_frames[direction].append(dict(positions=p, energy=e, force=f.tolist(), fmax=maximum, phase=phase))
        history.append(dict(step=len(history)+1, phase=phase, direction=direction,
            fmax=maximum, energies=[e], evaluations=1+atoms.calc.evaluations+hessian_evaluations, diagnostics=diagnostics))
        partial = assembled()
        progress({**history[-1], 'structureCheckpoint':partial,
            **({'preview':dict(step=partial['steps'], images=partial['images'], energies=partial['energies'])} if data.get('livePreview') else {})})

    optimizer.attach(checkpoint, interval=1)
    for direction in directions:
        phase = 'irc'
        run = optimizer.irun(fmax=data['fmax'], fmax_inner=min(.01, data['fmax']), steps=data['maxSteps'], direction=direction)
        # Sella initializes an approximate Hessian before returning the iterator.
        # A slightly off-stationary molecule may have negative *rotational*
        # curvature. Launch only along the internal part of the saddle mode.
        if not periodic and direction == directions[0]:
            basis, _ = molecular_vibrational_basis(initial, atoms.get_masses())
            weighted_mode = optimizer.sqrtm * optimizer.v0ts
            internal_mode = basis @ (basis.T @ weighted_mode)
            norm = np.linalg.norm(internal_mode)
            if norm <= 1e-8 * settings['stepSize']:
                raise ValueError('IRC初期モードに分子内部の負曲率方向がありません。振動解析でTS候補を確認してください。')
            unit_cart = (internal_mode / norm) / optimizer.sqrtm
            # A partially refined Sella Hessian can have an arbitrary positive
            # complement, even for a true internal saddle after projection.
            # Two physical force probes test curvature in the chosen direction.
            unit_cart = unit_cart.reshape(initial.shape)
            delta = .001 / force_max(unit_cart)
            probe = atoms.copy()
            probe.calc = atoms.calc
            probe.set_positions(initial + delta * unit_cart)
            force_plus = probe.get_forces()
            probe.set_positions(initial - delta * unit_cart)
            force_minus = probe.get_forces()
            curvature = -np.vdot(unit_cart, force_plus-force_minus) / (2 * delta)
            if curvature >= -1e-8:
                raise ValueError('IRC初期モードに分子内部の負曲率がありません。振動解析でTS候補を確認してください。')
            if np.linalg.norm(weighted_mode - internal_mode) > 1e-10 * settings['stepSize']:
                optimizer.v0ts = settings['stepSize'] * unit_cart.ravel()
                optimizer.d1 = optimizer.v0ts.copy() if direction == 'forward' else -optimizer.v0ts
        converged = False
        try:
            for converged in run:
                pass
        except RuntimeError as error:
            if type(error).__name__ == 'IRCInnerLoopConvergenceFailure':
                raise ValueError('IRCの内部反復が収束しませんでした。直前までの経路を保持しています。TSの収束と虚振動を確認し、IRCステップ幅を調整して再実行してください。') from error
            raise
        if periodic:
            synchronize()
        irc_steps = len(branch_frames[direction])-1
        # Endpoint minimization is separate from the IRC and clearly tagged.
        endpoint_converged = bool(converged)
        endpoint_steps = 0
        if settings['relaxEndpoints'] and irc_steps and force_max(atoms.get_forces()) > data['fmax']:
            phase = 'endpoint_minimization'
            minimizer = MinimumBFGS(atoms, maxstep=data['maxMove'], logfile=None, trajectory=None)
            minimizer.attach(checkpoint, interval=1)
            endpoint_converged = bool(minimizer.run(fmax=data['fmax'], steps=data['maxSteps']))
            endpoint_steps = len(branch_frames[direction])-1-irc_steps
        elif irc_steps:
            endpoint_converged = force_max(atoms.get_forces()) <= data['fmax']
        branches[direction] = dict(converged=bool(converged), steps=irc_steps,
            endpointConverged=endpoint_converged, endpointSteps=endpoint_steps,
            endpoint=copy.deepcopy(branch_frames[direction][-1]),
            endpointVerifiedMinimum=False)
        if periodic and endpoint_converged and irc_steps:
            _, _, endpoint_imaginary = curvature_at_current_geometry(direction)
            branches[direction].update(endpointGammaImaginaryCM=endpoint_imaginary,
                                       endpointVerifiedMinimum=not endpoint_imaginary)
        progress({'phase':'irc', 'direction':direction, 'structureCheckpoint':assembled()})
    completed = all(branches[d]['converged'] and branches[d]['endpointConverged'] for d in directions)
    if periodic and completed and not all(branches[d]['endpointVerifiedMinimum'] for d in directions):
        return assembled('endpoint_not_minimum')
    return assembled('converged' if completed else 'step_limit')


def validate_thermochemistry_settings(data, normalized):
    if 'thermochemistry' not in data:
        return
    settings = data['thermochemistry']
    keys = {'temperature', 'pressure', 'symmetryNumber', 'state', 'standardState', 'lowFrequency', 'frequencyCutoff'}
    if not isinstance(settings, dict) or set(settings)-keys or normalized['mode'] not in ('optimize', 'ts', 'vibrations'):
        raise ValueError('熱化学量は単一構造の最適化・TS・振動解析で指定してください。')
    if 'vibrations' not in normalized or normalized.get('fixedAtoms') or data.get('internalConstraints') or data.get('constraints'):
        raise ValueError('熱化学量には拘束のない分子全体の振動解析が必要です。')
    state = settings.get('state', 'ts' if normalized['mode'] == 'ts' else 'minimum')
    standard = settings.get('standardState', 'gas')
    low = settings.get('lowFrequency', 'harmonic')
    if state not in ('minimum', 'ts') or standard not in ('gas', '1M') or low not in ('harmonic', 'floor'):
        raise ValueError('熱化学量の構造種別・標準状態・低振動数処理が不正です。')
    if normalized['mode'] == 'ts' and state != 'ts':
        raise ValueError('TS最適化後の熱化学量はstate=tsにしてください。')
    if normalized.get('cell') and any(normalized['cell']['pbc']):
        raise ValueError('この熱化学量計算は非周期分子の理想気体近似です。')
    normalized['thermochemistry'] = dict(
        temperature=number(settings.get('temperature', 298.15), '温度 (K)', 1, 5000),
        pressure=number(settings.get('pressure', 101325), '圧力 (Pa)', .001, 1e9),
        symmetryNumber=number(settings.get('symmetryNumber', 1), '回転対称数', 1, 10000, True),
        state=state, standardState=standard, lowFrequency=low,
        frequencyCutoff=number(settings.get('frequencyCutoff', 100), '低振動数の下限 (cm⁻¹)', 1, 1000))


def molecular_vibrational_basis(positions, masses):
    """Mass-weighted Cartesian directions orthogonal to rigid molecular motion."""
    n = len(masses)
    root_mass = np.sqrt(masses)
    centered = positions-np.average(positions, axis=0, weights=masses)
    rigid = []
    for axis in np.eye(3):
        rigid.append((root_mass[:, None]*axis).reshape(-1))
        rigid.append((root_mass[:, None]*np.cross(axis, centered)).reshape(-1))
    u, singular, _ = np.linalg.svd(np.asarray(rigid).T, full_matrices=True)
    rank = int(np.sum(singular > max(singular[0]*1e-7, 1e-10)))
    expected = 3 if n == 1 else 5 if rank == 5 else 6
    if rank != expected:
        raise ValueError('並進・回転自由度を決定できません。退化した分子構造を確認してください。')
    return u[:, rank:], rank


def projected_vibrational_quanta(vibration):
    """Reconstruct energy-squared dynamical matrix and remove rigid motions.

    ASE Cartesian modes are mass-normalized. Projecting their reconstructed
    Hessian avoids deleting the lowest absolute frequencies, which can delete a
    genuine soft vibration while retaining a spurious rotation.
    """
    positions = np.asarray(vibration['positions'], dtype=float)
    masses = np.asarray(vibration['masses'], dtype=float)
    n = len(masses)
    modes = np.asarray(vibration['modes'], dtype=float).reshape(3*n, 3*n)
    energies = np.asarray(vibration['quantaMEV'], dtype=float)/1000
    imaginary = np.asarray(vibration['imaginary'], dtype=bool)
    if positions.shape != (n, 3) or np.any(masses <= 0) or energies.shape != (3*n,) or imaginary.shape != (3*n,):
        raise ValueError('振動解析の質量・モード数が不正です。')
    if not all(np.isfinite(value).all() for value in (positions, masses, modes, energies)):
        raise ValueError('振動解析に非有限値があります。')
    root_mass = np.sqrt(masses)
    eigenvectors = modes*np.repeat(root_mass, 3)[None, :]
    if not np.allclose(eigenvectors@eigenvectors.T, np.eye(3*n), atol=1e-5):
        raise ValueError('振動モードが質量規格化されていません。')
    basis, rank = molecular_vibrational_basis(positions, masses)
    # Work in the internal subspace; a soft vibration may be lower than a
    # spurious rotation. Discarding the lowest 5 or 6 eigenvalues is incorrect.
    coefficients = eigenvectors @ basis
    signed_squared = np.where(imaginary, -1., 1.) * energies**2
    values = np.linalg.eigvalsh((coefficients.T * signed_squared) @ coefficients)
    signed = np.sign(values)*np.sqrt(np.abs(values))
    return signed, 'monatomic' if n == 1 else 'linear' if rank == 5 else 'nonlinear', rank


def thermochemistry_analysis(data, result):
    """Molecular RRHO with explicit stationary-point and imaginary-mode checks."""
    from ase import Atoms
    from ase.thermochemistry import IdealGasThermo
    from ase.units import kB, invcm, _k, _Nav
    import inspect
    settings = data['thermochemistry']
    vibration = result.get('vibrations', {})
    if vibration.get('status') != 'completed':
        raise ValueError('熱化学量には完了した振動解析が必要です。')
    if len(result.get('energies', [])) != 1 or result.get('effectiveFmax', math.inf) > data['fmax']:
        raise ValueError('未収束構造の熱化学量は計算しません。先に最大力を指定閾値まで収束させてください。')
    if not np.allclose(vibration['positions'], result['images'][0], rtol=0, atol=1e-10):
        raise ValueError('振動解析とエネルギーの構造が一致しません。')
    projected = vibration.get('projected')
    if projected is None:  # Existing results contain only the full Cartesian modes.
        quanta, geometry, rigid_count = projected_vibrational_quanta(vibration)
    else:
        quanta = np.asarray(projected['frequenciesCM']) * invcm
        geometry, rigid_count = projected['geometry'], projected['removedRigidMotions']
    significant = quanta < -max(vibration.get('settings', {}).get('imaginaryThreshold', 20), .001)*invcm
    expected = 1 if settings['state'] == 'ts' else 0
    if int(np.sum(significant)) != expected:
        raise ValueError(f'射影後の有意な虚振動は{int(np.sum(significant))}個です。{settings["state"]}には{expected}個必要です。')
    retained = quanta[~significant]
    if np.any(retained < -.001*invcm):
        raise ValueError('微小な虚振動が残っています。差分幅・精度・収束を確認し、実振動として確認してください。')
    if len(retained) and np.min(retained) <= 1e-6*invcm:
        raise ValueError('内部振動にゼロ周波数があります。非結合フラグメントを分けるか、構造と振動解析を確認してください。')
    atoms = Atoms(data['symbols'], positions=result['images'][0], masses=vibration['masses'])
    energy = float(result['energies'][0])
    if not math.isfinite(energy):
        raise ValueError('熱化学量の基準エネルギーが非有限値です。')
    common = dict(geometry=geometry, potentialenergy=energy, atoms=atoms,
                  symmetrynumber=settings['symmetryNumber'], spin=(data['multiplicity']-1)/2,
                  ignore_imag_modes=False)
    # Newer ASE can explicitly keep the 3N-7 TS spectrum. Older ASE only slices
    # spectra longer than 3N-6, so the already projected list is unchanged.
    if 'vib_selection' in inspect.signature(IdealGasThermo).parameters:
        common['vib_selection'] = 'all'
    thermo = IdealGasThermo(vib_energies=retained.tolist(), **common)
    temperature, pressure = settings['temperature'], settings['pressure']
    enthalpy = float(thermo.get_enthalpy(temperature, verbose=False))
    entropy = float(thermo.get_entropy(temperature, pressure, verbose=False))
    notes = ['並進・回転を質量重み付きHessianから射影除去した分子RRHO近似です。',
             '回転対称数は入力値を使用します。電子状態の熱励起は含めません。']
    if settings['lowFrequency'] == 'floor':
        entropy_thermo = IdealGasThermo(vib_energies=np.maximum(retained, settings['frequencyCutoff']*invcm).tolist(), **common)
        entropy = float(entropy_thermo.get_entropy(temperature, pressure, verbose=False))
        notes.append('低振動数の下限は振動エントロピーのみに適用し、ZPEとエンタルピーは元の実振動数を使用します。')
    standard_correction = 0.
    if settings['standardState'] == '1M':
        # 1 mol/L = 1000 mol/m³, ideal reference pressure cRT.
        standard_correction = kB*temperature*math.log(1000*_Nav*_k*temperature/pressure)
        entropy -= standard_correction/temperature
        notes.append('1 mol/Lへの標準状態換算を理想気体の並進項に適用しています。')
    if data.get('solvation'):
        notes.append('基準値はUMA+AnySolvです。溶媒補正と分子RRHO補正の和による推定であり、溶液中の全自由エネルギーを厳密に与えるものではありません。標準状態の整合性を確認してください。')
    gibbs = enthalpy-temperature*entropy
    answer = dict(schema='molecule-thermochemistry/1', status='completed', **settings, geometry=geometry,
        electronicEnergyEV=energy, zpeEV=float(np.sum(retained)/2), enthalpyEV=enthalpy,
        entropyEVPerK=entropy, gibbsEV=gibbs, thermalCorrectionEV=gibbs-energy,
        standardStateCorrectionEV=float(standard_correction), frequenciesCM=(quanta/invcm).tolist(),
        retainedVibrations=len(retained), removedRigidMotions=rigid_count, imaginaryModesRemoved=expected,
        notes=notes, units={'energy':'eV', 'entropy':'eV/K', 'temperature':'K', 'pressure':'Pa', 'frequency':'cm^-1'})
    if not all(math.isfinite(answer[key]) for key in ('enthalpyEV', 'entropyEVPerK', 'gibbsEV', 'zpeEV')):
        raise ValueError('熱化学量が非有限値です。振動数と温度を確認してください。')
    return answer


def sella_version():
    try:
        return importlib.metadata.version('sella')
    except importlib.metadata.PackageNotFoundError:
        return None


def validate_force_field(settings, data):
    if data['mode'] not in ('md', 'evaluate', 'optimize'):
        raise ValueError('RDKitは固定結合の単点計算・構造最適化・分子動力学に対応します。')
    if data['cell'] and any(data['cell']['pbc']):
        raise ValueError('RDKit古典力場は非周期分子専用です。')
    if data['multiplicity'] != 1:
        raise ValueError('RDKit古典力場は閉殻分子（多重度1）に対応します。')
    if not isinstance(settings, dict) or set(settings) != {'model', 'bonds', 'formalCharges'}:
        raise ValueError('古典力場の種類、結合次数、各原子の形式電荷を指定してください。')
    if settings['model'] not in RDKIT_FORCE_FIELDS:
        raise ValueError('古典力場にはMMFF94、MMFF94sまたはUFFを指定してください。')
    count = len(data['symbols'])
    charges, bonds = settings['formalCharges'], settings['bonds']
    if not isinstance(charges, list) or len(charges) != count or any(type(q) is not int or abs(q)>100 for q in charges):
        raise ValueError('全原子の形式電荷を原子順に整数で指定してください。')
    if sum(charges) != data['charge']:
        raise ValueError('形式電荷の和と全電荷が一致しません。')
    if not isinstance(bonds, list) or len(bonds) > count * (count-1) // 2:
        raise ValueError('重複のない結合リストを指定してください。')
    seen = set()
    for row in bonds:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError('結合は始点、終点、結合次数の3項目です。')
        a, b, order = row
        if any(type(i) is not int or not 0 <= i < count for i in (a, b)) or a == b:
            raise ValueError('結合には異なる2原子を0始まりの番号で指定してください。')
        if type(order) not in (int, float) or order not in (1, 1.5, 2, 3):
            raise ValueError('結合次数は1、1.5（芳香族）、2、3のいずれかです。')
        pair = (min(a, b), max(a, b))
        if pair in seen:
            raise ValueError('同じ原子対の結合が重複しています。')
        seen.add(pair)
    return copy.deepcopy(settings)


def rdkit_packages():
    try:
        from rdkit import Chem
        from rdkit.Chem import rdForceFieldHelpers
        # Registers the Python ForceField wrapper used by the helpers.
        from rdkit.ForceField import rdForceField
    except ImportError as error:
        raise ValueError('RDKit古典力場には同じ環境で python -m pip install rdkit を実行してください。') from error
    return Chem, rdForceFieldHelpers


class RDKitEngine:
    """Fixed user-provided molecular graph, with all nonbonded pairs included."""
    def __init__(self, data, config, directory):
        chem, helpers = rdkit_packages()
        settings = data['forceField']
        graph = chem.RWMol()
        for symbol, charge in zip(data['symbols'], settings['formalCharges']):
            atom = chem.Atom(symbol)
            atom.SetFormalCharge(charge)
            graph.AddAtom(atom)
        kinds = {1:chem.BondType.SINGLE, 2:chem.BondType.DOUBLE, 3:chem.BondType.TRIPLE, 1.5:chem.BondType.AROMATIC}
        for a, b, order in settings['bonds']:
            graph.AddBond(a, b, kinds[order])
        self.mol = graph.GetMol()
        try:
            chem.SanitizeMol(self.mol)
        except (ValueError, RuntimeError) as error:
            raise ValueError('RDKitで結合次数・形式電荷を解釈できません。原子価と芳香族環を確認してください。') from error
        for atom, charge in zip(self.mol.GetAtoms(), settings['formalCharges']):
            if atom.GetNumImplicitHs() or atom.GetNumExplicitHs():
                raise ValueError(f'原子{atom.GetIdx()+1}の水素が不足しています。水素座標と結合次数を明示してください。')
            if atom.GetNumRadicalElectrons() or atom.GetFormalCharge() != charge:
                raise ValueError('ラジカルまたは形式電荷の補正を要する分子には対応していません。')
        self.count = self.mol.GetNumAtoms()
        conf = chem.Conformer(self.count)
        for i, xyz in enumerate(data['images'][0]):
            conf.SetAtomPosition(i, tuple(xyz))
        self.mol.AddConformer(conf)
        model = settings['model']
        # RDKit otherwise drops fragment interactions and builds a fixed pair
        # list from an initial-distance cutoff. Keep even initially distant pairs
        # so fragments that later approach each other exert the proper force.
        if model == 'UFF':
            if not helpers.UFFHasAllMoleculeParams(self.mol):
                raise ValueError('UFFでパラメータを割り当てられない原子があります。')
            self.field = helpers.UFFGetMoleculeForceField(self.mol, vdwThresh=1.e6, ignoreInterfragInteractions=False)
        else:
            properties = helpers.MMFFGetMoleculeProperties(self.mol, mmffVariant=model)
            if properties is None:
                raise ValueError(f'{model}でパラメータを割り当てられない原子があります。')
            self.field = helpers.MMFFGetMoleculeForceField(self.mol, properties, nonBondedThresh=1.e6,
                                                          ignoreInterfragInteractions=False)
        if self.field is None:
            raise ValueError(f'{model}の力場を構築できませんでした。')
        self.field.Initialize()

    def __call__(self, index, positions):
        xyz = np.asarray(positions, dtype=float)
        if xyz.shape != (self.count, 3) or not np.isfinite(xyz).all():
            raise ValueError('RDKitに渡す座標が不正です。')
        coords = tuple(xyz.ravel())
        # Native energy is kcal/mol and CalcGrad is +dE/dx in kcal/(mol Å).
        factor = 4.184 / KJ_MOL_PER_EV
        energy = self.field.CalcEnergy(coords) * factor
        forces = -np.asarray(self.field.CalcGrad(coords)).reshape(self.count, 3) * factor
        if not math.isfinite(energy) or not np.isfinite(forces).all():
            raise ValueError('古典力場のエネルギーまたは力が有限値ではありません。構造と時間刻みを確認してください。')
        return energy, forces


class TBLiteEngine:
    def __init__(self, data, config, directory):
        check_tblite_pbc(data.get('cell'))
        from tblite.interface import Calculator
        self.Calculator, self.data, self.config = Calculator, data, config
        self.calculators, self.results = {}, {}

    def with_cell(self, index, positions, lattice):
        return self._evaluate(index,positions,lattice,True)

    def __call__(self, index, positions):
        return self._evaluate(index,positions,None,False)

    def _evaluate(self, index, positions, lattice, stress):
        if index not in self.calculators:
            cell = self.data['cell']
            calc = self.Calculator(self.config['method'], np.array([atomic_numbers[s] for s in self.data['symbols']]),
                positions / Bohr, charge=float(self.data['charge']), uhf=self.data['multiplicity']-1,
                lattice=None if cell is None else np.array(cell['vectors']) / Bohr,
                periodic=None if cell is None else np.array(cell['pbc'], dtype=bool))
            calc.set('verbosity', 0)
            calc.set('max-iter', 250)
            calc.set('accuracy', .01 if self.data['mode'] in ('ts', 'irc') or 'vibrations' in self.data else 1.0)
            self.calculators[index] = calc
        calc = self.calculators[index]
        calc.update(positions / Bohr, lattice=None if lattice is None else np.asarray(lattice)/Bohr)
        if getattr(self,'vibration_reference',None) is not None:
            from tblite.interface import Result
            restart=Result(self.vibration_reference)
        else:restart=self.results.get(index)
        result = calc.singlepoint(restart)
        self.results[index] = result
        energy=float(result.get('energy'))*Hartree;forces=-np.asarray(result.get('gradient'))*Hartree/Bohr
        if stress:return energy,forces,np.asarray(result.get('virial'))*Hartree/abs(np.linalg.det(lattice))
        return energy,forces

    def prepare_vibrations(self, positions):
        # All displacement forces use the same SCC starting state, regardless
        # of lane count/scheduling. Fresh reference avoids job-history effects.
        answer=self._evaluate(-1,positions,None,False)
        self.vibration_reference=self.results.pop(-1)
        self.calculators.pop(-1,None)
        return answer

    def finish_vibrations(self):
        self.vibration_reference=None



def parse_gradient(text, symbols, positions):
    """Strict reader for the Turbomole $grad output of xtb --gxtb --grad."""
    blocks = re.findall(r'cycle\s*=.*?(?=\n\s*cycle\s*=|\n\s*\$end|\Z)', text, re.S | re.I)
    if '$grad' not in text or not blocks:
        raise ValueError('g-xTBのgradient出力を読み取れません。--grad対応版を確認してください。')
    lines = [line.strip() for line in blocks[-1].splitlines() if line.strip()]
    match = re.search(r'(?:SCF\s+)?energy\s*=\s*([-+\d.eEdD]+)', lines[0], re.I)
    n = len(symbols)
    if not match or len(lines) != 1 + 2*n:
        raise ValueError('g-xTB gradientの原子数またはエネルギーが不正です。')
    convert = lambda token: float(token.replace('D', 'E').replace('d', 'e'))
    coords, gradient = [], []
    for i in range(n):
        fields = lines[1+i].split()
        if len(fields) != 4 or fields[3].lower() != symbols[i].lower():
            raise ValueError('g-xTB gradientの元素・File-orderが一致しません。')
        coords.append([convert(v) for v in fields[:3]])
        fields = lines[1+n+i].split()
        if len(fields) != 3:
            raise ValueError('g-xTB gradientの成分数が不正です。')
        gradient.append([convert(v) for v in fields])
    if not np.allclose(np.array(coords)*Bohr, positions, atol=2e-5, rtol=0):
        raise ValueError('g-xTBが返した座標が入力と一致しません。')
    energy, force = convert(match[1])*Hartree, -np.array(gradient)*Hartree/Bohr
    if not math.isfinite(energy) or not np.isfinite(force).all():
        raise ValueError('g-xTBが非有限値を返しました。')
    return energy, force


class SCFConvergenceError(ValueError):
    """The electronic solve did not converge at this geometry."""


def run_gxtb_process(command, work, timeout):
    """Wait for a single g-xTB calculation and read a bounded combined log tail."""
    with (work/'engine.log').open('w+b') as log:
        with subprocess.Popen(command, cwd=work, stdin=subprocess.DEVNULL, stdout=log,
                              stderr=subprocess.STDOUT, shell=False) as process:
            deadline = time.monotonic() + timeout
            try:
                # A timed Popen.wait() on older POSIX Python polls with increasing
                # sleeps. A Linux pidfd signals exit immediately, even if the child
                # finishes before registration. Never relaunch on fallback.
                if hasattr(os, 'pidfd_open'):
                    try:
                        fd = os.pidfd_open(process.pid)
                        try:
                            with selectors.PollSelector() as poller:
                                poller.register(fd, selectors.EVENT_READ)
                                poller.select(max(0., deadline - time.monotonic()))
                        finally:
                            os.close(fd)
                    except OSError:
                        # Old kernels or sandbox rules may disallow pidfd_open.
                        pass
                returncode = process.wait(timeout=max(0., deadline - time.monotonic()))
            except BaseException:
                process.kill()
                raise  # Popen.__exit__ reaps the child before the workdir is removed.
        size = log.seek(0, 2)
        log.seek(max(0, size-16000))
        output = log.read(16000).decode('utf-8', errors='replace')
    return returncode, output


class GXTBEngine:
    def __init__(self, data, config, directory):
        self.data, self.config, self.directory = data, config, Path(directory)

    def __call__(self, index, positions):
        # Fresh directory per evaluation prevents stale gradients/restart files.
        with tempfile.TemporaryDirectory(prefix='image-', dir=self.directory) as name:
            work = Path(name)
            symbols = self.data['symbols']
            (work/'input.xyz').write_text(str(len(symbols))+'\nMolecule Studio\n'+''.join(
                f'{s} {p[0]:.12f} {p[1]:.12f} {p[2]:.12f}\n' for s, p in zip(symbols, positions)))
            command = [self.config['binary'], 'input.xyz', '--gxtb', '--grad', '--chrg', str(self.data['charge'])]
            if self.data['multiplicity'] > 1:
                command += ['--uhf', str(self.data['multiplicity']-1)]
            returncode, output = run_gxtb_process(command, work, self.config['evaluationTimeout'])
            if re.search(r'\bSCF\s+(?:not\s+converged|failed\s+to\s+converge)\b', output, re.I):
                raise SCFConvergenceError('g-xTB計算に失敗しました。'+output[-1500:])
            if returncode != 0 or re.search(r'(?:failed\s+to\s+converge|not\s+converged|abnormal\s+termination|SCF\s+NOT\s+CONVERGED)', output, re.I):
                raise ValueError('g-xTB計算に失敗しました。'+output[-1500:])
            gradient = work/'gradient'
            if not gradient.is_file() or gradient.stat().st_size > 1024*1024:
                raise ValueError('g-xTBのgradientファイルがありません。--gxtb --grad対応のxtb実行ファイルを指定してください。'+output[-500:])
            return parse_gradient(gradient.read_text(), symbols, positions)


def device_name(value):
    if not isinstance(value, str) or not re.fullmatch(r'cpu|cuda(?::(?:0|[1-9][0-9]?))?', value):
        raise ValueError('デバイスはcpuまたはcuda:0、cuda:1の形式で指定してください。')
    return 'cuda:0' if value == 'cuda' else value


def device_inventory(torch):
    """UI ordinals refer to the parent's visible CUDA devices, including masks/UUIDs."""
    devices = [{'id':'cpu', 'label':'CPU'}]
    masks = {}
    visible = os.environ.get('CUDA_VISIBLE_DEVICES')
    tokens = visible.split(',') if visible is not None else None
    for i in range(torch.cuda.device_count() if torch.cuda.is_available() else 0):
        key = f'cuda:{i}'
        devices.append({'id':key, 'label':f'{key} · {torch.cuda.get_device_name(i)}'})
        masks[key] = tokens[i].strip() if tokens is not None else str(i)
    return devices, masks


def isolate_device(config, key):
    """Call in a freshly spawned process BEFORE torch/fairchem imports."""
    device = device_name(config[key])
    if device == 'cpu':
        os.environ['CUDA_VISIBLE_DEVICES'] = ''
        return 'cpu'
    os.environ['CUDA_VISIBLE_DEVICES'] = config['cudaMasks'][device]
    return 'cuda'  # fairchem accepts only cpu/cuda; this process sees one GPU.


def anysolv_catalog(config, checkpoint=None):
    if package_version('anysolv') != '0.1.0':
        raise ValueError('AnySolvには anysolv==0.1.0 を同じPython環境へ導入してください。')
    try:
        import anysolv
        from anysolv.solvent import list_solvents
        root = Path(anysolv.__file__).resolve().parent / 'models'
        paths = {m:str(root/f'{m}.pt') for m in ANYSOLV_MODELS if (root/f'{m}.pt').is_file()}
        if checkpoint:
            path = Path(checkpoint)
            if not path.is_absolute() or not path.is_file():
                raise ValueError('checkpoint')
            paths[config['anysolvModel']] = str(path.resolve())
        if config['anysolvModel'] not in paths:
            raise ValueError('model missing')
        config['anysolvPaths'] = paths
        config['anysolvHashes'] = {}
        for model, path in paths.items():
            digest = hashlib.sha256()
            with open(path, 'rb') as stream:
                for chunk in iter(lambda:stream.read(1024*1024), b''):
                    digest.update(chunk)
            config['anysolvHashes'][model] = digest.hexdigest()
        config['anysolvSolvents'] = list_solvents()
    except Exception as error:
        raise ValueError('AnySolvの溶媒表・モデルを確認できません。--anysolv-model と --anysolv-checkpoint のローカルファイルを確認してください。モデルの自動切り替えは行いません。') from error


LLMLIP_SOURCE_REVISION = '6bfb0418cc5aba0a13416fd783994fa82552cc34'
# PyO3 capabilities() does not expose boundary-condition support in this revision.
# Conservative table from model.rs::external_graph_capabilities; Rust still validates
# each actual prediction. New architectures are disabled until their contract is checked.
LLMLIP_PBC = {
    'synthetic-local-v1':'partial', 'synthetic-equivariant-v1':'none',
    'nequip-lite-v1':'partial', 'nequip-oam-l-v1':'partial', 'nequix-v1':'partial',
    'mace-lite-v1':'partial', 'mace-mh1-v1':'partial', 'mace-polar-v1':'none',
    'allegro-oam-l-v1':'full', 'pet-lite-v1':'full', 'esen-oam-v1':'partial',
    'uma-v1':'partial', 'orb-v3-conservative-omol-v1':'none',
}


def cpu_plan(data, config):
    """One CPU budget, sized to the independent evaluations available in a job."""
    workers = 1
    if config['engine'] in ('tblite', 'gxtb', 'llmlip'):
        mode = data.get('mode')
        if mode == 'vibrations' or data.get('vibrations'):
            available = 1 + 3*len(data.get('symbols', []))*data.get('vibrations', {}).get('nfree', 2)
        elif mode in (*PATH_MODES, 'evaluate'):
            available = len(data.get('images', []))
            if mode in PATH_MODES and data.get('adaptiveNEB', {}).get('enabled'):
                available = max(available, data['adaptiveNEB']['maxImages'])
        else:
            available = 1
        workers = max(1, min(config.get('workers', 1), config['threads'], available))
    return {'evaluationWorkers':workers, 'threadsPerEvaluation':max(1, config['threads']//workers)}


def configure_cpu_runtime(data, config):
    # Also called in the parent BEFORE spawn: NumPy/OpenBLAS may initialize at
    # module import, before worker() runs. Keep the requested total in config.
    plan = cpu_plan(data, config)
    if config['engine'] == 'llmlip':
        configure_llmlip_cpu(config['threads'], plan['evaluationWorkers'])
    else:
        os.environ['OMP_MAX_ACTIVE_LEVELS'] = '1'
        for key in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS'):
            os.environ[key] = str(plan['threadsPerEvaluation'])
    return plan


def configure_llmlip_cpu(threads, workers=1):
    # Set before importing native code. Rayon owns parallelism; nested BLAS stays serial.
    for name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS'):
        os.environ[name] = '1'
    os.environ['OMP_MAX_ACTIVE_LEVELS'] = '1'
    os.environ['RAYON_NUM_THREADS'] = str(max(1, threads // workers))
    for name in ('LLMLIP_MACE_METAL', 'LLMLIP_MACE_MP0B_METAL', 'LLMLIP_MACE_POLAR_METAL', 'LLMLIP_PET_METAL', 'LLMLIP_PET_METAL_VJP'):
        os.environ[name] = '0'


def llmlip_model_class():
    try:
        from llmlip._llmlip import Model
        return Model
    except ImportError as error:
        raise ValueError('llmlip.rsのネイティブPythonバインディングがありません。READMEのCPUビルド手順で導入してください。CLIへの自動切替は行いません。') from error


def llmlip_artifact(path, digest=False):
    """A self-contained, immutable directory; fingerprint includes all model bytes."""
    root = Path(path)
    if not root.is_dir() or not (root/'manifest.toml').is_file():
        raise ValueError('manifest.tomlを含む.e3rsモデルディレクトリが必要です。')
    rows = []; sha = hashlib.sha256()
    for file in sorted(root.rglob('*')):
        if file.is_symlink():
            raise ValueError('モデルはシンボリックリンクを含まない自己完結したディレクトリに配置してください。')
        if not file.is_file():
            continue
        relative = file.relative_to(root).as_posix(); stat = file.stat()
        rows.append((relative, stat.st_size, stat.st_mtime_ns))
        if digest:
            sha.update(relative.encode()+b'\0'+str(stat.st_size).encode()+b'\0')
            with file.open('rb') as source:
                for chunk in iter(lambda: source.read(1024*1024), b''):
                    sha.update(chunk)
    return sha.hexdigest() if digest else rows


def llmlip_inspect(path):
    try:
        import tomllib
    except ImportError:
        import tomli as tomllib
    manifest = tomllib.loads((Path(path)/'manifest.toml').read_text(encoding='utf-8'))
    if (manifest.get('length_unit'), manifest.get('energy_unit'), manifest.get('force_unit')) != ('angstrom', 'eV', 'eV/angstrom'):
        raise ValueError('llmlipモデルの単位はangstrom / eV / eV/angstromである必要があります。')
    model = llmlip_model_class()(str(path))
    caps = model.capabilities()
    architecture = caps.architecture
    if architecture not in LLMLIP_PBC:
        raise ValueError('このモデル形式はllmlip.rs β接続では未検証です。')
    if not caps.supports_energy or not caps.supports_forces:
        raise ValueError('このモデルはエネルギー・力の推論に必要な実装または重みが不足しています。')
    species = list(caps.supported_species) or manifest.get('species', {}).get('symbols', [])
    if not species or any(s not in atomic_numbers or atomic_numbers[s] < 1 for s in species):
        raise ValueError('モデルの対応元素を判定できません。')
    heads = list(caps.supported_heads)
    dtype = [name for name in ('float64', 'float32') if getattr(caps, 'supports_'+name)]
    if not dtype:
        raise ValueError('対応する計算精度がありません。')
    pbc = LLMLIP_PBC[architecture]
    # Dispersion wrappers have narrower PBC support than their base architecture.
    if manifest.get('dispersion') and pbc == 'partial':
        pbc = 'full'
    stress = pbc != 'none' and bool(getattr(caps, 'supports_stress', False))
    head_options = {}
    if architecture == 'uma-v1':
        head_options['stressHeads'] = [head for head in heads if stress and head in UMA_STRESS_TASKS]
    return dict(architecture=architecture, species=species, heads=heads, dtypes=dtype,
                defaultHead='omol' if architecture=='uma-v1' and 'omol' in heads else heads[0] if heads else None,
                periodic=pbc, charge=bool(caps.input_requirements.total_charge),
                spin=bool(caps.input_requirements.spin_multiplicity), synthetic=architecture.startswith('synthetic-'),
                stress=stress, available=True, sha256=llmlip_artifact(path, digest=True), **head_options)


def llmlip_catalog(specs):
    configure_llmlip_cpu(1)
    llmlip_model_class()  # Missing native module is a startup error, not an empty catalog.
    paths = {}; catalog = []
    for spec in specs:
        identifier, sep, value = spec.partition('=')
        if not sep or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', identifier) or identifier in paths:
            raise ValueError('--llmlip-modelは重複しないID=/absolute/path/model.e3rsで指定してください。')
        path = Path(value).expanduser()
        if not path.is_absolute():
            raise ValueError('--llmlip-modelのパスは絶対パスにしてください。')
        paths[identifier] = str(path.resolve())
        try:
            item = llmlip_inspect(paths[identifier])
        except Exception as error:
            # ModelLoadError can expose local paths. Only the exception class crosses HTTP.
            item = dict(available=False, error='モデルを使用できません（'+type(error).__name__+'）。重み・形式・対応ビルドを確認してください。')
        catalog.append(dict(id=identifier, **item))
    if not any(item['available'] for item in catalog):
        raise ValueError('利用可能なllmlipモデルがありません。変換済みの重みとPythonバインディングを確認してください。')
    return paths, catalog


def llmlip_job_config(data, config):
    selection = data.get('llmlip', config.get('llmlipSelection', {}))
    identifier = selection.get('model', config['llmlipDefaultModel'])
    item = next((m for m in config['llmlipModels'] if m['id']==identifier), None)
    if not item or not item['available']:
        raise ValueError('選択したllmlipモデルを利用できません。登録モデル一覧を確認してください。')
    dtype = selection.get('dtype', item['dtypes'][0])
    if dtype not in item['dtypes']:
        raise ValueError('選択したllmlipモデルは指定の計算精度に対応していません。')
    head = selection.get('head', item['defaultHead'])
    if (item['heads'] and head not in item['heads']) or (not item['heads'] and head is not None):
        raise ValueError('選択したllmlipモデルのheadに対応していません。')
    threads = number(selection.get('threads', config['threads']), 'CPUスレッド数', 1, config.get('llmlipMaxThreads', config['threads']), True)
    if threads < config.get('workers', 1):
        raise ValueError('CPUスレッド数は起動時の--workers以上にしてください。')
    conditioned = item['architecture']=='uma-v1' and head=='omol'
    charge, spin = item['charge'] or conditioned, item['spin'] or conditioned
    if data.get('symbols'):
        if set(data['symbols'])-set(item['species']):
            raise ValueError('選択したllmlipモデルの対応外元素が含まれています。')
        if (not charge and data['charge']!=0) or (not spin and data['multiplicity']!=1):
            raise ValueError('このllmlipモデル/headは電荷・スピンを指定できません。電荷0・多重度1の入力だけを受け付けます（スピン状態の識別はしません）。')
        # For a spin-independent solid the UI multiplicity is a placeholder;
        # the primitive cell may contain an odd number of electrons.
        if spin:
            electrons = sum(atomic_numbers[s] for s in data['symbols']) - data['charge']
            if electrons <= 0 or electrons < data['multiplicity'] - 1 or (electrons - data['multiplicity'] + 1) % 2:
                raise ValueError('電子数・電荷・スピン多重度の偶奇または大きさが一致しません。')
        pbc = data['cell']['pbc'] if data.get('cell') else [False]*3
        # UMA molecular head is deliberately limited to molecules in this integration.
        policy = 'none' if conditioned else item['periodic']
        if any(pbc) and (policy=='none' or (policy=='full' and not all(pbc))):
            raise ValueError('選択したllmlipモデル/headは指定の周期境界条件に対応していません。')
        variable_cell = data.get('cellOptimization', {}).get('mode', 'fixed') != 'fixed'
        if (md_needs_stress(data) or variable_cell) and (not all(pbc) or not llmlip_stress_supported(item, head)):
            raise ValueError('セル最適化・NPT・圧力測定には3方向周期セルと応力に対応したllmlipモデルが必要です。')
        if dtype!='float64' and (data['mode'] in ('ts', 'irc', 'vibrations') or data.get('vibrations')):
            raise ValueError('llmlip.rs β版のTS・IRC・有限差分振動解析にはfloat64を指定してください。')
        if data.get('modelF'):
            raise ValueError('llmlip.rs β版ではModelFは未対応です。')
    return {**config, 'threads':threads, 'llmlipSelection':dict(model=identifier, head=head, dtype=dtype, threads=threads),
            'llmlipCapabilities':item, 'llmlipCharge':charge, 'llmlipSpin':spin}


class LLMLIPEngine:
    """Persistent PyO3 model, one conservative energy+force call per geometry.

    The existing ASE-facing bridge consumes __call__; no duplicate optimizers or
    separate mutable ASE calculators are needed. PyO3 releases the GIL and owns
    each request's Rust Structure, allowing independent image evaluations.
    """
    def __init__(self, data, config, directory):
        config = llmlip_job_config(data, config)
        self.runtime_threads = configure_cpu_runtime(data, config)['threadsPerEvaluation']
        self.path = config['llmlipPaths'][config['llmlipSelection']['model']]
        self.digest = config['llmlipCapabilities']['sha256']
        if llmlip_artifact(self.path, digest=True) != self.digest:
            raise ValueError('llmlipモデルが起動後に変更されています。bridgeを再起動してください。')
        try:
            self.model = llmlip_model_class()(self.path)
        except Exception as error:
            raise ValueError('llmlipモデルの読み込みに失敗しました。ローカルの重み・形式・メモリを確認してください。') from error
        self.stamp = llmlip_artifact(self.path)
        self.reset(data, config, directory)

    def reset(self, data, config, directory):
        config = llmlip_job_config(data, config)
        if cpu_plan(data, config)['threadsPerEvaluation'] != self.runtime_threads:
            raise ValueError('llmlipのCPU配分が変わりました。新しい計算プロセスが必要です。')
        if llmlip_artifact(self.path) != self.stamp:
            raise ValueError('常駐中のllmlipモデルファイルが変更されました。bridgeを再起動してください。')
        self.data, self.config = data, config

    def __call__(self, index, positions):
        return self._predict(positions)

    def with_cell(self, index, positions, lattice):
        return self._predict(positions, lattice)

    def _predict(self, positions, lattice=None):
        data, config = self.data, self.config
        p = np.asarray(positions, dtype=np.float64)
        if p.shape != (len(data['symbols']), 3) or not np.isfinite(p).all():
            raise ValueError('llmlipへ渡す座標が不正です。')
        cell = data.get('cell'); settings = config['llmlipSelection']
        need_stress = lattice is not None
        if need_stress and (not cell or not all(cell['pbc']) or not llmlip_stress_supported(config['llmlipCapabilities'], settings['head'])):
            raise ValueError('選択したllmlipモデルはこのセルで応力を計算できません。')
        vectors = lattice if need_stress else cell['vectors'] if cell else None
        try:
            prediction = self.model.predict(species=data['symbols'], positions=p,
                cell=np.asarray(vectors, dtype=np.float64) if vectors is not None else None,
                pbc=tuple(cell['pbc']) if cell else (False, False, False),
                energy=True, forces=True, stress=need_stress, virial=False,
                dtype=settings['dtype'], head=settings['head'],
                total_charge=float(data['charge']) if config['llmlipCharge'] else None,
                spin_multiplicity=float(data['multiplicity']) if config['llmlipSpin'] else None)
            energy = float(prediction.energy); force = np.asarray(prediction.forces, dtype=float)
        except Exception as error:
            if 'PBC cutoff' in str(error) and 'minimum-image limit' in str(error):
                raise ValueError('llmlipの周期セルがモデルのカットオフに対して小さすぎます。十分な大きさのスーパーセルを指定してください。') from error
            raise ValueError('llmlipの推論に失敗しました（'+type(error).__name__+'）。モデルの実装・適用範囲・入力条件を確認してください。') from error
        if not math.isfinite(energy) or force.shape != p.shape or not np.isfinite(force).all():
            raise ValueError('llmlipが不正なエネルギー・力を返しました。計算を停止しました。')
        if need_stress:
            # Native Cauchy stress uses ASE's tensile-positive convention in eV/Å³.
            stress = np.asarray(getattr(prediction, 'stress', None), dtype=float)
            if stress.shape != (3, 3) or not np.isfinite(stress).all():
                raise ValueError('llmlipが不正な応力テンソルを返しました。計算を停止しました。')
            return energy, force.copy(), stress.copy()
        return energy, force.copy()  # Already eV and -dE/dR in eV/angstrom.


def uma_model_tasks(model):
    return UMA_TASKS if model in ('uma-s-1p2', 'uma-s-1p2p1') else UMA_BASE_TASKS


def job_config(data, config):
    result = dict(config)
    if config['engine'] == 'uma':
        task = data.get('umaTask', config.get('umaTask', 'omol'))
        if task not in uma_model_tasks(config['umaModel']):
            raise ValueError('このUMAモデルは選択したタスクに対応していません。OC22・OC25はUMA-S 1.2系を指定してください。')
        result['umaTask'] = task
    if config['engine'] == 'rdkit' and 'forceField' in data:
        result['rdkitModel'] = data['forceField']['model']
    if config['engine'] == 'llmlip':
        result = llmlip_job_config(data, result)
    if 'umaDevice' in data:
        if data['umaDevice'] not in [d['id'] for d in config.get('devices', [])]:
            raise ValueError('選択したUMAデバイスを利用できません。再接続してください。')
        result['umaDevice'] = data['umaDevice']
    if 'solvation' in data:
        s = data['solvation']
        if not config.get('anysolv') or s['model'] not in config.get('anysolvPaths', {}):
            raise ValueError('AnySolvモデルが有効ではありません。--anysolv で起動し、モデルを導入して再接続してください。')
        if s['solvent'] not in config['anysolvSolvents']:
            raise ValueError('AnySolvの溶媒一覧から選択してください。')
        if s['device'] not in [d['id'] for d in config['devices']]:
            raise ValueError('選択したAnySolvデバイスを利用できません。')
        result['solvation'] = dict(s)
    return result


class AnySolvEngine:
    def __init__(self, data, config, directory):
        import torch
        from anysolv.predict import predict_solvation_energy
        torch.set_num_threads(config['threads'])
        self.predict, self.data = predict_solvation_energy, data
        s = config['solvation']
        self.kwargs = dict(charge=data['charge'], spin=data['multiplicity'], solvent=s['solvent'],
            checkpoint=config['anysolvPaths'][s['model']], device=config['anysolvRuntimeDevice'],
            dtype=getattr(torch, config['umaPrecision']), inference_settings='default')
        self.numbers = np.array([atomic_numbers[s] for s in data['symbols']])

    def __call__(self, index, positions):
        # Reference conservative forces; no no_grad/TF32/compile/MoE merge.
        energy, forces = self.predict((self.numbers, positions), **self.kwargs)
        return float(energy), np.asarray(forces, dtype=float)


def anysolv_worker(data, config, directory, pipe):
    watch_parent_lifetime()
    try:
        local = dict(config, anysolvDevice=config['solvation']['device'])
        local['anysolvRuntimeDevice'] = isolate_device(local, 'anysolvDevice')
        engine = AnySolvEngine(data, local, directory)
        pipe.send(('ready', None))
        while True:
            request = pipe.recv()
            if request is None:
                break
            if isinstance(request, dict) and request.get('command') == 'configure':
                # The AnySolv prediction module retains its loaded model in this
                # process; molecule/solvent inputs are reset between jobs.
                local['solvation'] = request['config']['solvation']
                engine = AnySolvEngine(request['data'], local, request['directory'])
                pipe.send(('ready', None))
                continue
            pipe.send(('result', engine(*request)))
    except EOFError:
        pass
    except Exception:
        # Never expose package exceptions containing checkpoint paths or hub credentials.
        try:
            pipe.send(('error', 'AnySolvの読み込み・計算に失敗しました。選択モデル、溶媒、GPUメモリ、PyTorch環境を確認してください。補正なしの計算には切り替えません。'))
        except (EOFError, BrokenPipeError):
            pass
    finally:
        pipe.close()


class SolvatedUMAEngine:
    """UMA in the job process, AnySolv in a persistent spawn child on another GPU.

    Send the delta request before UMA evaluation, allowing concurrent inference.
    Only CPU coordinates/energies/forces cross the process boundary.
    """
    def __init__(self, data, config, directory):
        self.process = self.pipe = None
        self.data,self.config,self.directory=data,config,directory
        self.shared_state={'active':(data['charge'],data['multiplicity'])}
        self.owns_process=True
        self.components = {}
        self.timeout = config['jobTimeout']  # Includes first checkpoint load.
        context = mp.get_context('spawn')
        self.pipe, child = context.Pipe()
        self.process = context.Process(target=anysolv_worker, args=(data, config, directory, child))
        try:
            self.process.start()
            child.close()
            self._receive('ready')
            self.uma = UMAEngine(data, config, directory)
        except BaseException:
            child.close()
            self.close()
            raise

    def _receive(self, expected):
        started = time.monotonic()
        while not self.pipe.poll(.1):
            if not self.process.is_alive():
                raise ValueError('AnySolvプロセスが終了しました。GPUメモリと導入状態を確認してください。')
            if time.monotonic()-started > self.timeout:
                raise ValueError('AnySolvの計算時間上限に達しました。')
        kind, value = self.pipe.recv()
        if kind != expected:
            raise ValueError(value if kind == 'error' else 'AnySolvの応答が不正です。')
        return value

    def reset(self, data, config, directory):
        self.pipe.send({'command':'configure', 'data':data, 'config':config, 'directory':directory})
        self._receive('ready')
        self.data,self.config,self.directory=data,config,directory
        self.shared_state['active']=(data['charge'],data['multiplicity'])
        self.uma.reset(data, config, directory)
        self.components.clear()
        for name in ('component_forces', 'component_maxima'):
            getattr(self, name, {}).clear()

    def fork_state(self,data,config,directory):
        other=copy.copy(self)
        other.data,other.config,other.directory=data,config,directory
        other.uma=self.uma.fork_state(data,config,directory)
        other.components={};other.component_forces={};other.component_maxima={}
        other.owns_process=False
        return other

    @staticmethod
    def key(positions):
        return hashlib.sha256(np.asarray(positions, dtype=np.float64).tobytes()).digest()

    def __call__(self, index, positions):
        state=(self.data['charge'],self.data['multiplicity'])
        if self.shared_state['active']!=state:
            self.pipe.send({'command':'configure','data':self.data,'config':self.config,'directory':self.directory})
            self._receive('ready');self.shared_state['active']=state
        self.pipe.send((index, np.asarray(positions, dtype=float)))
        gas, force = self.uma(index, positions)
        delta, correction = self._receive('result')
        correction = np.asarray(correction, dtype=float)
        if not math.isfinite(delta) or correction.shape != np.shape(positions) or not np.isfinite(correction).all():
            raise ValueError('AnySolvが不正なエネルギー・力を返しました。計算を停止しました。')
        key = self.key(positions)
        self.components[key] = dict(uma=gas, solvation=delta)
        if not hasattr(self, 'component_forces'):
            self.component_forces, self.component_maxima = {}, {}
        self.component_maxima[key] = {'uma':force_max(force), 'solvation':force_max(correction)}
        self.component_forces[key] = {'uma':np.asarray(force).tolist(), 'solvation':correction.tolist()}
        # MD records annotated samples in its trajectory. Unsampled scalar
        # decompositions are only needed briefly by the current evaluation.
        if self.data['mode'] == 'md' and len(self.components) > 256:
            oldest = next(iter(self.components))
            self.components.pop(oldest)
            self.component_maxima.pop(oldest)
        # Keep vectors for one complete band, not every finite-difference probe.
        if len(self.component_forces) > 200:
            del self.component_forces[next(iter(self.component_forces))]
        return gas+delta, force+correction

    def annotate(self, result):
        if 'positions' in result:
            key = self.key(result['positions'])
            result['energyComponents'] = self.components[key].copy()
            if key in getattr(self, 'component_maxima', {}):
                result.setdefault('componentFmax', {}).update(self.component_maxima[key])
        elif 'images' in result:
            keys = [self.key(p) for p in result['images']]
            previous = result.get('energyComponents', {})
            rows = []
            for i, key in enumerate(keys):
                if key in self.components:
                    rows.append(self.components[key])
                else:
                    # Resumed scans retain evaluated prefix nodes without recalculation.
                    try:
                        row = {name:previous[name][i] for name in ('uma', 'solvation')}
                        if not all(math.isfinite(v) for v in row.values()) or abs(sum(row.values())-result['energies'][i])>1e-7:
                            raise ValueError('component mismatch')
                    except (KeyError, IndexError, TypeError, ValueError) as error:
                        raise ValueError('保存した構造のUMA・溶媒補正成分が一致しません。') from error
                    rows.append(row)
            result['energyComponents'] = {key:[r[key] for r in rows] for key in ('uma', 'solvation')}
            maxima = getattr(self, 'component_maxima', {})
            if keys and all(key in maxima for key in keys):
                result.setdefault('componentFmax', {}).update({name:max(maxima[key][name] for key in keys) for name in ('uma', 'solvation')})
            vectors = getattr(self, 'component_forces', {})
            vector_keys = [keys[i] for i in result.get('forceComponentImageIndices', range(len(keys)))]
            if vector_keys and all(key in vectors for key in vector_keys):
                result.setdefault('forceComponents', {}).update({name:[vectors[key][name] for key in vector_keys] for name in ('uma', 'solvation')})
        if 'trajectory' in result:
            self.annotate(result['trajectory'])

    def close(self):
        if not getattr(self,'owns_process',True):return
        if self.pipe:
            try:
                self.pipe.send(None)
            except (EOFError, BrokenPipeError, OSError):
                pass
            self.pipe.close()
        if self.process and self.process.pid:
            self.process.join(timeout=1)
            stop_process(self.process)


def uma_settings(config):
    # A fixed numerical surface across MIN, AFIR, CI-NEB, TS and finite differences.
    # Do not use the changing upstream default/turbo presets or direct-force models.
    return dict(tf32=False, compile=False, merge_mole=False, auto_add_default_untrained_tasks=False,
                base_precision_dtype=config['umaPrecision'], execution_mode='general',
                torch_num_threads=config['threads'])


def uma_packages(config):
    version = package_version('fairchem-core')
    parts = re.match(r'^(\d+)\.(\d+)\.(\d+)', version or '')
    if not parts or not ( (2,23,0) <= tuple(map(int, parts.groups())) < (3,0,0) ):
        raise ValueError('UMAにはfairchem-core >=2.23,<3が必要です。専用環境で python -m pip install "fairchem-core>=2.23,<3" を実行してください。')
    try:
        import torch
        from fairchem.core import FAIRChemCalculator, pretrained_mlip
        from fairchem.core.units.mlip_unit.api.inference import InferenceSettings
    except Exception as error:
        raise ValueError('fairchem-core/PyTorchを読み込めません。UMA用Python環境の導入状態を確認してください。') from error
    if config['umaDevice'].startswith('cuda') and not torch.cuda.is_available():
        raise ValueError('CUDAを利用できません。対応するPyTorch・GPUドライバーを確認するか、--uma-device cpu で起動してください。')
    if config['umaModel'] not in pretrained_mlip.available_models:
        raise ValueError('指定したUMAモデルがfairchem-coreに登録されていません。パッケージを更新するか別の --uma-model を選んでください。')
    return torch, FAIRChemCalculator, pretrained_mlip, InferenceSettings


def uma_failure(error, local=False):
    # Upstream HTTP errors can contain credentials/URLs. Never send those to the UI/export.
    name = type(error).__name__
    if 'outofmemory' in name.lower() or 'out of memory' in str(error).lower():
        return 'UMAのメモリが不足しました。原子数を減らすか、--uma-device cpu を選んで再起動してください。'
    if local:
        return '指定のUMAチェックポイントとモデル名、fairchem-core、PyTorch、デバイスの対応を確認してください。'
    return ('UMAのモデル読み込み・計算に失敗しました。Hugging Faceのfacebook/UMA利用承認と、'
            '同じ端末環境での hf auth login、モデルのキャッシュ・通信・PyTorchの導入を確認してください。'
            '認証情報はページへ入力しないでください。')


class UMAEngine:
    """Local conservative UMA inference with ASE energy, force and stress units."""
    def __init__(self, data, config, directory):
        from ase import Atoms
        torch, Calculator, pretrained, Settings = uma_packages(config)
        torch.set_num_threads(config['threads'])
        os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
        try:
            options = dict(device=config.get('umaRuntimeDevice', config['umaDevice']),
                           inference_settings=Settings(**uma_settings(config)))
            if config.get('umaCheckpoint'):
                self.predictor = pretrained.load_predict_unit(config['umaCheckpoint'], **options)
            else:
                self.predictor = pretrained.get_predict_unit(config['umaModel'], **options)
        except Exception as error:
            raise ValueError(uma_failure(error, bool(config.get('umaCheckpoint')))) from error
        self.local_checkpoint = bool(config.get('umaCheckpoint'))
        self.Atoms, self.Calculator, self.data = Atoms, Calculator, data
        self.reset(data, config, directory)

    def reset(self, data, config, directory):
        """Keep the predictor, discard all geometry/charge-dependent ASE state."""
        self.data, self.atoms = data, {}
        self.task = data.get('umaTask', config.get('umaTask', 'omol'))
        available = getattr(self.predictor, 'dataset_to_tasks', None)
        if isinstance(available, dict) and self.task not in available:
            raise ValueError(f'指定した重みにUMAタスク {self.task} が含まれていません。')

    def fork_state(self,data,config,directory):
        other=copy.copy(self)
        other.reset(data,config,directory)
        return other

    def __call__(self, index, positions):
        return self._evaluate(index, positions, None)

    def with_cell(self, index, positions, lattice):
        if self.task not in UMA_STRESS_TASKS:
            raise ValueError('このUMAタスクでは応力を使った計算に対応していません。')
        return self._evaluate(index, positions, lattice)

    def _evaluate(self, index, positions, lattice):
        cell = self.data['cell']
        try:
            if index not in self.atoms:
                atoms = self.Atoms(self.data['symbols'], positions=positions,
                                   cell=None if cell is None else cell['vectors'],
                                   pbc=False if cell is None else cell['pbc'])
                if self.task == 'omol':
                    atoms.info.update(charge=self.data['charge'], spin=self.data['multiplicity'])
                atoms.calc = self.Calculator(self.predictor, task_name=self.task)
                self.atoms[index] = atoms
            atoms = self.atoms[index]
            if cell is not None:
                # Reset even after a variable-cell evaluation on the same lane.
                atoms.set_cell(cell['vectors'] if lattice is None else lattice)
            atoms.set_positions(positions)
            energy = float(atoms.get_potential_energy())
            force = np.asarray(atoms.get_forces(), dtype=float)
            if lattice is not None:
                stress = np.asarray(atoms.get_stress(voigt=False), dtype=float)
        except NotImplementedError as error:
            raise ValueError('このUMAチェックポイント・タスクには要求した物理量がありません。応力には対応するOMatまたはOMCの重みが必要です。') from error
        except Exception as error:
            raise ValueError(uma_failure(error, self.local_checkpoint)) from error
        if not math.isfinite(energy) or force.shape != (len(self.data['symbols']), 3) or not np.isfinite(force).all():
            raise ValueError('UMAが不正なエネルギー・力を返しました。計算を停止しました。')
        if lattice is not None:
            if stress.shape != (3, 3) or not np.isfinite(stress).all():
                raise ValueError('UMAが不正な応力を返しました。計算を停止しました。')
            return energy, force.copy(), stress.copy()
        return energy, force.copy()


def engine_method(config, data=None):
    if data is not None:
        config = job_config(data, config)
    if config['engine'] == 'uma':
        s = config.get('solvation')
        return f"UMA / {config['umaModel']} / {config.get('umaTask', 'omol')}" + (f" + AnySolv / {s['model']} / {s['solvent']}" if s else '')
    if config['engine'] == 'llmlip':
        s = config.get('llmlipSelection', {})
        return 'llmlip.rs（CPU・β） / '+s.get('model', config['llmlipDefaultModel'])+((' / '+s['head']) if s.get('head') else '')
    if config['engine'] == 'rdkit':
        return 'RDKit / '+config['rdkitModel'] if 'rdkitModel' in config else 'RDKit'
    return config['method'] if config['engine'] == 'tblite' else 'g-xTB'


def package_version(name):
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def watch_parent_lifetime():
    """Do not leave resident models/native children alive after a server crash."""
    parent = mp.parent_process()
    if parent is None:
        return
    def watch():
        while parent.is_alive():
            time.sleep(1)
        try:
            for child in psutil.Process(os.getpid()).children(recursive=True):
                try:
                    child.kill()
                except psutil.NoSuchProcess:
                    pass
        except psutil.NoSuchProcess:
            pass
        os._exit(1)
    threading.Thread(target=watch, daemon=True).start()


def residency_key(data, config):
    """Only immutable model/runtime settings; molecule state is reset each job."""
    c = job_config(data, config)
    s = c.get('solvation')
    identity = {'engine':c['engine'], 'model':c.get('umaModel'), 'task':c.get('umaTask', 'omol') if c['engine']=='uma' else None, 'device':c.get('umaDevice'),
                **({'umaCheckpointSHA256':c['umaCheckpointSHA256']} if c.get('umaCheckpointSHA256') else {}),
                'llmlip':c.get('llmlipSelection'), 'llmlipHash':c.get('llmlipCapabilities', {}).get('sha256'),
                'modelF':bool(data.get('modelF')),
                'precision':c.get('umaPrecision'), 'threads':c['threads'],
                'llmlipRuntimeThreads':cpu_plan(data,c)['threadsPerEvaluation'] if c['engine']=='llmlip' else None,
                'cudaMasks':c.get('cudaMasks', {}),
                'solvation':None if not s else {'model':s['model'], 'device':s['device'],
                    'hash':c.get('anysolvHashes', {}).get(s['model'])}}
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def calculation_identity(data, config):
    """Reproducibility identity without executable paths, tokens or hub credentials."""
    c = job_config(data, config)
    value = {'provenance':provenance(c), 'method':engine_method(c),
             'modelF':data.get('modelF'),
             'tbliteVersion':package_version('tblite') if c['engine']=='tblite' else None}
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


class ExactEvaluationCache:
    """Job-local, bounded, exact-coordinate reuse; no tolerance/rounded geometries."""
    def __init__(self, calculate, capacity=128, workers=1):
        self.lock = threading.RLock()
        self.workers = workers
        self.pool = ThreadPoolExecutor(max_workers=workers) if workers>1 else None
        self.calculate, self.capacity = calculate, capacity
        self.values = OrderedDict()
        self.calls = self.hits = 0
        self.seconds = 0.

    def with_cell(self, index, positions, lattice):
        if not hasattr(self.calculate, 'with_cell'):
            raise ValueError('この計算エンジンはセル応力に対応していません。')
        array=np.asarray(positions,dtype=np.float64);cell=np.asarray(lattice,dtype=np.float64)
        key=('cell',index,array.shape,array.tobytes(),cell.tobytes())
        if key in self.values:
            self.hits+=1;value=self.values.pop(key);self.values[key]=value
            if hasattr(self.calculate,'note_cache_hit'):self.calculate.note_cache_hit(index,array,value[0],cell)
            return value[0],value[1].copy(),value[2].copy()
        started=time.perf_counter();energy,forces,stress=self.calculate.with_cell(index,array,cell)
        self.seconds+=time.perf_counter()-started;self.calls+=1
        forces=np.asarray(forces,float);stress=np.asarray(stress,float)
        if math.isfinite(energy) and forces.shape==array.shape and stress.shape==(3,3) and np.isfinite(forces).all() and np.isfinite(stress).all():
            self.values[key]=(float(energy),forces.copy(),stress.copy())
            while len(self.values)>self.capacity:self.values.popitem(last=False)
        return energy,forces.copy(),stress.copy()

    def __call__(self, index, positions):
        array = np.asarray(positions, dtype=np.float64)
        key = (index, array.shape, array.tobytes())
        with self.lock:
            if key in self.values:
                self.hits += 1
                energy, force = self.values.pop(key)
                self.values[key] = (energy, force)
                if hasattr(self.calculate,'note_cache_hit'):self.calculate.note_cache_hit(index,array,energy)
                return energy, force.copy()
        started = time.perf_counter()
        try:
            energy, force = self.calculate(index, positions)
        except SCFConvergenceError:
            with self.lock:
                self.calls += 1
                self.seconds += time.perf_counter() - started
            raise
        seconds = time.perf_counter()-started
        force = np.asarray(force, dtype=float)
        with self.lock:
            self.seconds += seconds
            self.calls += 1
            if math.isfinite(energy) and force.shape == array.shape and np.isfinite(force).all():
                self.values[key] = (float(energy), force.copy())
                while len(self.values) > self.capacity:
                    self.values.popitem(last=False)
        return energy, force.copy()

    def map(self, evaluations, capture_scf=False):
        # Never schedule the same calculator index concurrently. Each index owns
        # its SCC restart state; ordering of the returned results is deterministic.
        items=list(evaluations)
        if len({i for i,p in items})!=len(items):
            raise ValueError('並列評価には独立した構造番号が必要です。')
        single = partial(evaluate_scf_trial, self) if capture_scf else self
        if self.pool is None: return [single(i,p) for i,p in items]
        futures=[self.pool.submit(single,i,p) for i,p in items]
        try:
            return [f.result() for f in futures]
        except BaseException:
            for f in futures:f.cancel()
            raise

    def prepare_vibrations(self, positions):
        if hasattr(self.calculate,'prepare_vibrations'):
            start=time.perf_counter()
            self.calculate.prepare_vibrations(positions)
            self.seconds+=time.perf_counter()-start;self.calls+=1
            self.values.clear() # preceding warm-start forces are not probe forces

    def finish_vibrations(self):
        if hasattr(self.calculate,'finish_vibrations'):self.calculate.finish_vibrations()
        self.values.clear()

    def close(self):
        if self.pool is not None:self.pool.shutdown(wait=True,cancel_futures=True)


def evaluate_scf_trial(calculate, index, positions):
    try:
        return calculate(index, positions)
    except SCFConvergenceError as error:
        return error


def evaluate_many(calculate, items):
    return calculate.map(items) if hasattr(calculate,'map') else [calculate(i,p) for i,p in items]


def execute_with_calculator(data, config, directory, messages, calculator):
    component_history = {}
    last_notification, last_phase = 0., None
    def progress(p):
        nonlocal last_notification, last_phase
        now = time.monotonic()
        phase = p.get('phase')
        if 'mdCheckpoint' in p:
            # Reuse the same component annotations, journal and periodic writes
            # as other sampled trajectories. Frames retain physical time/velocity.
            p['checkpoint'] = p.pop('mdCheckpoint')
        if (not any(k in p for k in ('checkpoint', 'bandCheckpoint', 'structureCheckpoint', 'preview'))
                and now-last_notification < .1 and phase == last_phase):
            return
        last_notification, last_phase = now, phase
        if isinstance(calculator,ModelFEngine):
            for key in ('checkpoint','bandCheckpoint','structureCheckpoint','preview'):
                if key in p:calculator.annotate(p[key])
            source=p.get('checkpoint') or p.get('bandCheckpoint') or p.get('structureCheckpoint') or p.get('preview') or {}
            if 'surfaceComponents' in source:
                p['modelF']=copy.deepcopy(calculator.settings)
                p['surfaceComponents']={k:v if isinstance(v,list) else [v] for k,v in source['surfaceComponents'].items()}
        if isinstance(calculator, SolvatedUMAEngine):
            for key in ('checkpoint', 'bandCheckpoint', 'structureCheckpoint', 'preview'):
                if key in p:
                    if key == 'preview' and p.get('structureCheckpoint', {}).get('images') == p[key].get('images') and 'energyComponents' in p['structureCheckpoint']:
                        p[key]['energyComponents'] = copy.deepcopy(p['structureCheckpoint']['energyComponents'])
                    calculator.annotate(p[key])
            source = p.get('checkpoint') or p.get('bandCheckpoint') or p.get('structureCheckpoint') or p.get('preview') or {}
            if 'componentFmax' in source:
                p.setdefault('componentFmax', {}).update(source['componentFmax'])
            if 'energyComponents' in source:
                values = source['energyComponents']
                p['energyComponents'] = {key:value if isinstance(value,list) else [value] for key,value in values.items()}
            if p.get('fmax') is not None and ('energies' in p or 'energyEV' in p):
                key = (p.get('step'), tuple(p.get('energies', [p.get('energyEV')])))
                component_history[key] = {name:copy.deepcopy(p[name]) for name in ('energyComponents','componentFmax') if name in p}
        messages.put(('progress', p))
    plan=cpu_plan(data,config);workers=plan['evaluationWorkers']
    cached = ExactEvaluationCache(calculator, capacity=1 if data['mode']=='md' else 128, workers=workers)
    metrics={};token=_metrics.set(metrics);started=time.perf_counter()
    try:
        result = calculate_job(data, cached, directory, progress)
    finally:
        cached.close();_metrics.reset(token)
    metrics['wallSeconds']=time.perf_counter()-started
    metrics.update(plan)
    try:
        import resource
        import sys
        metrics['peakRSSBytes']=int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)*(1 if sys.platform=='darwin' else 1024)
    except (ImportError,OSError):pass
    result['performance'] = {'engineCalls':cached.calls, 'exactCacheHits':cached.hits,
                             'engineSeconds':cached.seconds, **metrics}
    if isinstance(calculator,ModelFEngine):
        calculator.annotate(result)
        result['performance'].update(modelFEvaluations=cached.calls,stateEngineCalls=calculator.state_calls[:],engineCalls=sum(calculator.state_calls))
        result['surfaceInterpretation']='amf-model-surface-not-state-transition-dynamics'
    if isinstance(calculator, SolvatedUMAEngine):
        calculator.annotate(result)
        for row in result.get('history', []):
            key = (row.get('step'), tuple(row.get('energies', [row.get('energyEV')])))
            additions = component_history.get(key, {})
            row.setdefault('componentFmax', {}).update(additions.get('componentFmax', {}))
            if 'energyComponents' in additions:
                row['energyComponents'] = additions['energyComponents']
    if 'forceField' in data:
        result['forceField'] = copy.deepcopy(data['forceField'])
    result['engine'] = config['engine']
    result['method'] = engine_method(config)
    result['symbols'] = data['symbols']
    result.setdefault('cell',data['cell'])
    result['charge'], result['multiplicity'] = data['charge'], data['multiplicity']
    if 'atomIds' in data:
        result['atomIds'] = data['atomIds']
    result['conditionId'] = hashlib.sha256(json.dumps({'data':data, 'identity':calculation_identity(data, config)}, sort_keys=True).encode()).hexdigest()
    result['provenance'] = provenance(config,data)
    messages.put(('result', result))


def worker(data, config, directory, messages):
    watch_parent_lifetime()
    calculator = None
    try:
        config = job_config(data, config)
        configure_cpu_runtime(data, config)
        if config['engine'] == 'uma':
            messages.put(('progress', {'phase':'loading_model'}))
            config['umaRuntimeDevice'] = isolate_device(config, 'umaDevice')
        calculator = make_calculator(data,config,directory)
        if config['engine'] == 'uma':
            messages.put(('progress', {'phase':'calculating'}))
        execute_with_calculator(data, config, directory, messages, calculator)
    except Exception as error:
        messages.put(('error', str(error)[:2500]))
    finally:
        if isinstance(calculator, (SolvatedUMAEngine,ModelFEngine)):
            calculator.close()


class JobMessages:
    def __init__(self, queue_, identifier):
        self.queue, self.identifier = queue_, identifier

    def put(self, item):
        self.queue.put((self.identifier, *item))


def resident_worker(config, requests, messages):
    """One GPU visibility/model key per process; reuse weights across job boundaries."""
    calculator = None
    watch_parent_lifetime()
    try:
        while True:
            request = requests.get()
            if request is None:
                break
            identifier, data, directory = request
            output = JobMessages(messages, identifier)
            local = job_config(data, config)
            try:
                if calculator is None:
                    output.put(('progress', {'phase':'loading_model', 'modelReused':False}))
                    if local['engine']=='uma':
                        local['umaRuntimeDevice'] = isolate_device(local, 'umaDevice')
                    configure_cpu_runtime(data, local)
                    calculator = make_calculator(data,local,directory)
                else:
                    calculator.reset(data, local, directory)
                    output.put(('progress', {'phase':'calculating', 'modelReused':True}))
                output.put(('progress', {'phase':'calculating'}))
                execute_with_calculator(data, local, directory, output, calculator)
            except Exception as error:
                output.put(('error', str(error)[:2500]))
                # A failed CUDA/autograd/child state cannot serve another job.
                break
    finally:
        if isinstance(calculator, (SolvatedUMAEngine,ModelFEngine)):
            calculator.close()


def provenance(config, data=None):
    if data is not None:
        config = job_config(data, config)
    elif config['engine']=='llmlip' and 'llmlipSelection' not in config:
        config = job_config({}, config)
    s = config.get('solvation')
    return {'bridgeVersion':VERSION, 'engine':config['engine'], 'binarySHA256':config.get('binarySHA256'),
        **({'rdkit':{'version':package_version('rdkit'), 'model':config.get('rdkitModel'),
                     'fixedTopology':True, 'interfragmentInteractions':True}} if config['engine']=='rdkit' else {}),
        **({'llmlip':{**config['llmlipSelection'], 'beta':True, 'backend':'direct', 'device':'cpu',
            'version':package_version('llmlip'), 'adapterSourceRevision':LLMLIP_SOURCE_REVISION,
            'architecture':config['llmlipCapabilities']['architecture'], 'synthetic':config['llmlipCapabilities']['synthetic'],
            'modelSHA256':config['llmlipCapabilities']['sha256']}} if config['engine']=='llmlip' else {}),
        **({'modelF':copy.deepcopy(data['modelF'])} if data and data.get('modelF') else {}),
        'threads':config['threads'], 'workers':config.get('workers',1), 'solvent':s['solvent'] if s else 'gas', 'aseVersion':importlib.metadata.version('ase'),
        **({'cpuPlan':cpu_plan(data,config)} if data is not None else {}),
        'numpyVersion':np.__version__, 'sellaVersion':sella_version(),
        **({'uma':{'model':config['umaModel'], 'task':config.get('umaTask', 'omol'), 'device':config['umaDevice'],
                   **({'checkpointSHA256':config['umaCheckpointSHA256']} if config.get('umaCheckpointSHA256') else {}),
                   'inference':uma_settings(config), 'fairchemVersion':package_version('fairchem-core'),
                   'torchVersion':package_version('torch')}} if config['engine']=='uma' else {}),
        **({'anysolv':{**s, 'version':package_version('anysolv'), 'precision':config['umaPrecision'],
                       'inference':'default', 'checkpointSHA256':config['anysolvHashes'][s['model']]}} if s else {}),
        'afirReference':{'R0_A':3.8164,'epsilon_kJ_mol':1.0061,'power':6,'radii':'ASE covalent radii H-Cm'}}


def stop_process(process):
    if not process or not process.is_alive():
        return
    try:
        parent = psutil.Process(process.pid)
        parent.suspend()  # prevent new native children while collecting the tree
        children = parent.children(recursive=True)
        for child in children:
            try:
                child.kill()
            except psutil.NoSuchProcess:
                pass
        parent.kill()
        psutil.wait_procs(children, timeout=2)
    except psutil.NoSuchProcess:
        # Some containers expose a different PID namespace through psutil.
        # multiprocessing still owns a valid handle to the worker itself.
        if process.is_alive():
            process.kill()
    process.join(timeout=3)


def checkpoint_components(frames):
    answer={}
    if frames and all('energyComponents' in p for p in frames):
        answer['energyComponents']={key:[p['energyComponents'][key] for p in frames] for key in ('uma','solvation')}
    if frames and all('surfaceComponents' in p for p in frames):
        answer.update(modelF=copy.deepcopy(frames[0]['modelF']),surfaceComponents={key:[p['surfaceComponents'][key] for p in frames] for key in frames[0]['surfaceComponents']})
    return answer


def default_history_directory():
    if os.name == 'nt':
        base = Path(os.environ.get('LOCALAPPDATA', Path.home()/'AppData'/'Local'))
    elif __import__('sys').platform == 'darwin':
        base = Path.home()/'Library'/'Application Support'
    else:
        base = Path(os.environ.get('XDG_DATA_HOME', Path.home()/'.local'/'share'))
    return base/'molecule-studio'/'jobs'


def lock_history_directory(directory):
    """OS-owned lock releases automatically on exit, including an abrupt crash."""
    root = Path(directory)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    stream = open(root/'.bridge.lock', 'a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            if stream.seek(0, os.SEEK_END) == 0:
                stream.write(b'0'); stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        stream.close()
        raise
    return stream


class Jobs:
    TERMINAL = ('completed', 'cancelled', 'error', 'interrupted')
    PARTIAL_REASONS = {'cancelled':'cancelled', 'interrupted':'interrupted'}
    SAVED_KEYS = ('id', 'status', 'progress', 'result', 'error', 'data', 'createdAt', 'updatedAt',
                  'parentId', 'resumeKind', 'archived', 'configFingerprint', 'checkpoints',
                  'bandCheckpoint', 'structureCheckpoint', 'diagnosticsHistory', 'calculationProvenance', 'method', 'engine', '_storageSeconds')

    def __init__(self, config):
        self.config, self.lock, self.job = config, threading.RLock(), None
        self.jobs, self.pending = {}, []
        self.resident = None
        self.closing = False
        configured = config.get('historyDir')
        self.history_dir = Path(configured).expanduser().resolve() if configured else None
        self.storage_error = None
        if self.history_dir:
            self.history_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._load_history()

    @staticmethod
    def _read_record(path):
        saved=json.loads(path.read_text(encoding='utf-8'))
        digest=saved.pop('recordSHA256')
        canonical=json.dumps(saved,sort_keys=True,ensure_ascii=False,allow_nan=False)
        if not secrets.compare_digest(digest,hashlib.sha256(canonical.encode()).hexdigest()):
            raise ValueError('history checksum')
        return saved

    @staticmethod
    def _atomic_record(path, saved):
        encoded=json.dumps(saved,sort_keys=True,ensure_ascii=False,allow_nan=False)
        digest=hashlib.sha256(encoded.encode()).hexdigest()
        temporary=path.with_suffix('.tmp')
        with open(temporary,'w',encoding='utf-8') as stream:
            try:os.chmod(temporary,0o600)
            except OSError:pass
            stream.write(encoded[:-1]+', "recordSHA256": "'+digest+'"}')
            stream.flush();os.fsync(stream.fileno())
        os.replace(temporary,path)

    def _read_job(self,path):
        saved=self._read_record(path)
        if saved.get('schema')!='molecule-job-history/1' or saved.get('id')!=path.stem or not isinstance(saved.get('data'),dict):
            raise ValueError('history format')
        field = saved['data'].get('forceField')
        if field is not None and isinstance(saved.get('result'), dict) and 'forceField' not in saved['result']:
            # Older partial RDKit minima omitted the immutable input topology.
            saved['result']['forceField'] = copy.deepcopy(field)
        if 'journalBytes' in saved:
            end=saved['journalBytes']
            if type(end) is not int or end<0:raise ValueError('history journal')
            checkpoints=[];diagnostics=[]
            with open(path.with_suffix('.frames'),'rb') as stream:
                while stream.tell()<end:
                    line=stream.readline()
                    if not line or stream.tell()>end:raise ValueError('incomplete history journal')
                    block=json.loads(line);digest=block.pop('sha256')
                    if hashlib.sha256(json.dumps(block,sort_keys=True).encode()).hexdigest()!=digest:raise ValueError('journal checksum')
                    if block['from']!=len(checkpoints):raise ValueError('journal order')
                    checkpoints.extend(block['frames'])
                    diagnostics[block['diagnosticFrom']:]=block['diagnostics']
            if checkpoints and saved.get('checkpointOptimizerState') is not None:
                checkpoints[-1]['optimizerState']=saved['checkpointOptimizerState']
            saved['checkpoints']=checkpoints;saved['diagnosticsHistory']=diagnostics
        return {k:saved[k] for k in self.SAVED_KEYS if k in saved}

    def _summary(self,job):
        result=job.get('result',{})
        return {'steps':result.get('steps',job.get('progress',{}).get('step',0)),
                'hasResult':bool(result),'optimizerState':bool(result.get('optimizerState'))}

    @staticmethod
    def _input_summary(data):
        small = {'mode':data.get('mode', 'evaluate'), 'symbols':data.get('symbols', [])}
        if small['mode'] == 'md':
            settings = data['md']
            ensemble = settings['ensemble']
            small['md'] = {'ensemble':ensemble}
            if ensemble != 'nve':
                # Journals from 1.21 recorded Langevin friction but no thermostat name.
                small['md']['thermostat'] = settings.get('thermostat', 'langevin')
        return small

    def _write_summary(self,job):
        path=self.history_dir/(job['id']+'.json');stat=path.stat()
        small={k:job[k] for k in self.SAVED_KEYS if k in job and k not in ('result','checkpoints','bandCheckpoint','structureCheckpoint','diagnosticsHistory')}
        small['data']=self._input_summary(job['data'])
        small['_resultSummary']=self._summary(job)
        self._atomic_record(path.with_suffix('.summary'),{'size':stat.st_size,'mtime':stat.st_mtime_ns,'job':small})

    def _load_history(self):
        for path in sorted(self.history_dir.glob('*.json')):
            if not re.fullmatch(r'[a-f0-9]{32}\.json',path.name):continue
            try:
                job=None
                if path.with_suffix('.summary').exists():
                    try:
                        summary=self._read_record(path.with_suffix('.summary'));stat=path.stat()
                        if summary['size']==stat.st_size and summary['mtime']==stat.st_mtime_ns:
                            small=summary['job']
                            # Rebuild pre-1.22 MD indexes from the original ensemble settings once.
                            if (small['id']==path.stem and small['status'] in self.TERMINAL and
                                    (small['data']['mode'] != 'md' or 'md' in small['data'])):
                                job={**small,'_lazy':True}
                    except (OSError,ValueError,KeyError,TypeError):pass # rebuild from the authoritative record
                if job is None:job=self._read_job(path)
                job.setdefault('progress',{});job.setdefault('checkpoints',[])
                if job['status'] not in self.TERMINAL:
                    job['status'],job['error']='interrupted','サービス終了時に未完了でした。保存済みの構造・条件から再開できます。'
                    self._recover_partial(job);self._persist(job,force=True)
                elif not job.get('_lazy'):
                    self._write_summary(job)
                    job['_resultSummary']=self._summary(job)
                    for k in ('result','checkpoints','bandCheckpoint','structureCheckpoint','diagnosticsHistory'):job.pop(k,None)
                    job['data']=self._input_summary(job['data'])
                    job['_lazy']=True
                self.jobs[job['id']]=job
            except (OSError,ValueError,KeyError,TypeError):
                self.storage_error='読み込めない履歴があります。元のファイルは保持しています。'

    def _evict_results(self,keep=None):
        if not self.history_dir:return
        candidates=[j for j in self.jobs.values() if j['status'] in self.TERMINAL and not j.get('_active') and not j.get('_lazy') and j.get('id')!=keep and not j.get('storageError')]
        # Keep only two recently accessed completed results, independent of total history.
        for job in sorted(candidates,key=lambda j:j.get('_access',0))[:-1]:
            if not (self.history_dir/(job['id']+'.summary')).exists():continue
            job['_resultSummary']=self._summary(job)
            for key in ('result','checkpoints','bandCheckpoint','structureCheckpoint','diagnosticsHistory','preview'):job.pop(key,None)
            job['data']=self._input_summary(job['data'])
            job['_lazy']=True

    def _persist(self, job, force=False):
        if not self.history_dir:
            return
        now = time.monotonic()
        if not force and now-job.get('_lastPersist', 0) < 1:
            return
        keys = self.SAVED_KEYS
        if job['status'] in self.TERMINAL and job.get('result'):
            if 'performance' in job['result']:job['result']['performance'].setdefault('historyWriteSecondsBeforeFinal',job.get('_storageSeconds',0.))
            # Terminal results already contain the complete retained trajectory.
            keys = tuple(k for k in keys if k not in ('checkpoints', 'bandCheckpoint', 'structureCheckpoint', 'diagnosticsHistory'))
        saved = {'schema':'molecule-job-history/1', **{k:job[k] for k in keys if k in job}}
        saved['updatedAt'] = time.time()*1000
        started=time.perf_counter()
        try:
            target=self.history_dir/(job['id']+'.json')
            journal=target.with_suffix('.frames')
            checkpoints=job.get('checkpoints',[]);diagnostics=job.get('diagnosticsHistory',[])
            journal_end=None
            if job['status'] not in self.TERMINAL and (checkpoints or diagnostics):
                begin=job.get('_journalCount',0);diag=max(0,job.get('_diagnosticCount',0)-1)
                frames=[{k:v for k,v in frame.items() if k!='optimizerState'} for frame in checkpoints[begin:]]
                block={'from':begin,'frames':frames,'diagnosticFrom':diag,'diagnostics':diagnostics[diag:]}
                digest=hashlib.sha256(json.dumps(block,sort_keys=True).encode()).hexdigest()
                with open(journal,'r+b' if journal.exists() else 'w+b') as stream:
                    try:os.chmod(journal,0o600)
                    except OSError:pass
                    stream.seek(job.get('_journalBytes',0));stream.truncate()
                    stream.write((json.dumps({**block,'sha256':digest})+'\n').encode())
                    stream.flush();os.fsync(stream.fileno());journal_end=stream.tell()
                saved.pop('checkpoints',None);saved.pop('diagnosticsHistory',None)
                saved.update(journalBytes=journal_end,checkpointOptimizerState=checkpoints[-1].get('optimizerState') if checkpoints else None)
            self._atomic_record(target,saved)
            if journal_end is not None:
                job.update(_journalBytes=journal_end,_journalCount=len(checkpoints),_diagnosticCount=len(diagnostics))
            job['updatedAt'],job['_lastPersist']=saved['updatedAt'],now
            if job['status'] in self.TERMINAL:
                self._write_summary(job)
                journal.unlink(missing_ok=True)
            job['_storageSeconds']=job.get('_storageSeconds',0.)+time.perf_counter()-started
        except (OSError,ValueError):
            self.storage_error='計算履歴を保存できません。空き容量・保存先の権限を確認してください。'
            job['storageError']=self.storage_error
            if force and job['status']=='queued':raise RuntimeError(self.storage_error)

    def _find(self, identifier):
        job = self.jobs.get(identifier)
        # Compatibility with programmatic preview fixtures predating the queue.
        if job is None and self.job and self.job['id'] == identifier:
            job = self.job
        if job is None:
            raise KeyError('計算が見つかりません。')
        if job.get('_lazy'):
            try:
                loaded=self._read_job(self.history_dir/(identifier+'.json'))
            except (OSError,ValueError,KeyError,TypeError) as error:
                raise ValueError('保存履歴を読み込めません。元のファイルは保持しています。') from error
            job.update(loaded);job.pop('_lazy',None)
        job['_access']=time.monotonic()
        self._evict_results(identifier)
        return job

    def start(self, data, parent_id=None, resume_kind=None):
        resolved = job_config(data, self.config)
        if self.config['engine']=='llmlip':
            data = {**data, 'llmlip':dict(resolved['llmlipSelection'])}
        with self.lock:
            if self.closing:
                raise RuntimeError('サービスの終了処理中です。')
            if len(self.pending) >= 100:
                raise RuntimeError('待機ジョブは最大100件です。')
            now = time.time()*1000
            job = {'id':secrets.token_hex(16), 'status':'queued', 'progress':{}, 'data':copy.deepcopy(data),
                   'checkpoints':[], 'createdAt':now, 'updatedAt':now, 'archived':False,
                   'configFingerprint':calculation_identity(data, self.config),
                   'calculationProvenance':provenance(self.config, data),
                   'method':engine_method(self.config, data), 'engine':self.config['engine']}
            if parent_id:
                job.update(parentId=parent_id, resumeKind=resume_kind)
            self._persist(job, force=True)
            self.jobs[job['id']] = job
            self.pending.append(job['id'])
            self._launch_next()
            return self.public(job)

    def _drop_resident(self):
        if self.resident:
            r, self.resident = self.resident, None
            stop_process(r['process'])
            r['process'].join(timeout=3)
            for q in (r['requests'], r['messages']):
                q.close()
                q.cancel_join_thread()

    def _launch_next(self):
        if self.closing or (self.job and (self.job.get('_active') or self.job.get('status') in ('running', 'stopping'))):
            return
        while self.pending:
            job = self.jobs[self.pending.pop(0)]
            if job['status'] != 'queued':
                continue
            try:
                self._launch_job(job)
                break
            except Exception:
                # A failed spawn/disk allocation must not strand an unlaunchable
                # queued job or leak a partially created model process.
                if self.resident and self.resident['process'] is job.get('process'):
                    self._drop_resident()
                process = job.get('process')
                if process and process.pid:
                    stop_process(process)
                    process.join(timeout=2)
                for key in ('queue', '_requests'):
                    resource = job.get(key)
                    if resource:
                        resource.close()
                        resource.cancel_join_thread()
                if job.get('directory'):
                    shutil.rmtree(job['directory'], ignore_errors=True)
                job.update(status='error', _active=False,
                           error='計算プロセスを起動できません。空き容量・メモリ・Python環境を確認してください。')
                self._persist(job, force=True)

    def _launch_job(self, job):
        context = mp.get_context('spawn')
        directory = job['directory'] = tempfile.mkdtemp(prefix='molecule-engine-')
        data = job['data']
        configure_cpu_runtime(data, job_config(data, self.config))
        use_resident = self.config['engine'] in ('uma','llmlip') and self.config.get('residentModels', True)
        if use_resident:
            key = residency_key(data, self.config)
            if self.resident and (self.resident['key'] != key or not self.resident['process'].is_alive()):
                self._drop_resident()
            if self.resident is None:
                requests, messages = context.Queue(), context.Queue()
                job['_requests'], job['queue'] = requests, messages
                process = context.Process(target=resident_worker, args=(self.config, requests, messages), daemon=False)
                job['process'] = process
                process.start()
                self.resident = {'key':key, 'requests':requests, 'messages':messages, 'process':process,
                                 'loadedAt':time.time()*1000, 'jobs':0, 'ready':False}
            r = self.resident
            process, messages = r['process'], r['messages']
            job['process'], job['queue'] = process, messages
            r['requests'].put((job['id'], data, directory))
            r['jobs'] += 1
        else:
            messages = job['queue'] = context.Queue()
            process = context.Process(target=worker, args=(data, self.config, directory, messages), daemon=False)
            job['process'] = process
            process.start()
        job.update(status='running', process=process, directory=directory, queue=messages,
                   started=time.monotonic(), resident=use_resident, _active=True)
        self.job = job
        self._persist(job, force=True)
        thread = job['thread'] = threading.Thread(target=self.monitor, args=(job,), daemon=True)
        thread.start()

    @staticmethod
    def public(job, compact=False):
        keys = ('id', 'status', 'progress', 'result', 'error', 'data', 'createdAt', 'updatedAt',
                'parentId', 'resumeKind', 'archived', 'storageError')
        result = copy.deepcopy({k:v for k,v in job.items() if k in keys and (k != 'data' or not compact)})
        if job.get('_active') and job['status'] in Jobs.TERMINAL:
            result['status'] = 'running'
        return result

    def listing(self):
        with self.lock:
            rows = []
            for job in sorted(self.jobs.values(), key=lambda j:j['createdAt'], reverse=True):
                row = {k:job[k] for k in ('id','status','createdAt','updatedAt','parentId','resumeKind','archived','error') if k in job}
                summary=job.get('_resultSummary',{}) if job.get('_lazy') else self._summary(job)
                row.update(mode=job['data']['mode'], atoms=len(job['data']['symbols']),
                           steps=summary.get('steps',0),
                           hasResult=summary.get('hasResult',False), resumable=job['status'] in self.TERMINAL and not job.get('_active'))
                if row['mode'] == 'md':
                    row['md'] = self._input_summary(job['data'])['md']
                row['resumeKind'] = ('optimizer_state' if summary.get('optimizerState') else 'scan_remaining' if job['data']['mode']=='scan' and summary.get('hasResult') else
                                     'geometry' if job['data']['mode'] in ('optimize','afir','ts', *PATH_MODES) and summary.get('hasResult') else 'restart')
                if job.get('_active') and job['status'] in self.TERMINAL:
                    row['status'] = 'running'
                rows.append(row)
            return {'jobs':rows, 'storage':{'enabled':bool(self.history_dir),
                    'directory':str(self.history_dir) if self.history_dir else None, 'error':self.storage_error}}

    def runtime(self):
        with self.lock:
            r = self.resident
            return {'engine':self.config['engine'], 'modelLoaded':bool(r and r['process'].is_alive() and r['ready']),
                    'residentEnabled':self.config['engine'] in ('uma','llmlip') and self.config.get('residentModels', True),
                    'runningId':self.job['id'] if self.job and (self.job.get('_active') or self.job['status'] in ('running','stopping')) else None,
                    'queuedCount':sum(self.jobs[i]['status']=='queued' for i in self.pending),
                    'residentKey':r['key'] if r else None, 'loadedAt':r['loadedAt'] if r else None,
                    'reusedJobs':max(0, r['jobs']-1) if r else 0,
                    'historyPath':str(self.history_dir) if self.history_dir else None,
                    'storageError':self.storage_error}

    def unload(self):
        with self.lock:
            if self.job and (self.job.get('_active') or self.job['status'] in ('running','stopping')):
                raise RuntimeError('モデルを解放する前に、実行中の計算を完了または中止してください。')
            self._drop_resident()
            return self.runtime()

    def monitor(self, job):
        try:
            while job['status'] == 'running':
                if time.monotonic()-job['started'] > self.config['jobTimeout']:
                    with self.lock:
                        if job['status'] == 'running':
                            job['status'], job['error'], job['terminalStatus'] = 'stopping', '計算時間の上限に達しました。', 'error'
                    break
                try:
                    item = job['queue'].get(timeout=.2)
                    if job.get('resident'):
                        identifier, kind, value = item
                        if identifier != job['id']:
                            continue
                    else:
                        kind, value = item
                except queue.Empty:
                    if not job['process'].is_alive():
                        with self.lock:
                            if job['status'] == 'running':
                                job['status'], job['error'], job['terminalStatus'] = 'stopping', '計算プロセスが終了しました。エンジンの導入状態を確認してください。', 'error'
                        break
                    continue
                with self.lock:
                    if job['status'] != 'running':
                        break
                    if kind == 'progress':
                        if 'step' in value and ('fmax' in value or 'energies' in value):
                            row = {k:copy.deepcopy(v) for k,v in value.items() if k not in
                                   ('checkpoint','bandCheckpoint','structureCheckpoint','preview')}
                            rows = job.setdefault('diagnosticsHistory', [])
                            if rows and rows[-1].get('step') == row['step'] and rows[-1].get('direction') == row.get('direction'):
                                rows[-1].update(row)
                            else:
                                rows.append(row)
                        checkpoint = value.pop('checkpoint', None)
                        if checkpoint is not None:
                            if job['data']['mode'] == 'md':
                                append_md_sample(job['checkpoints'], checkpoint)
                            else:
                                if job['checkpoints']:job['checkpoints'][-1].pop('optimizerState',None)
                                job['checkpoints'].append(checkpoint)
                        for key in ('bandCheckpoint','structureCheckpoint'):
                            saved = value.pop(key, None)
                            if saved is not None:
                                job[key] = saved
                        preview = value.pop('preview', None)
                        if preview is not None:
                            job['preview'] = preview
                            job['previewVersion'] = job.get('previewVersion', 0)+1
                        job['progress'].update(value)
                        if self.resident and value.get('phase') == 'calculating':
                            self.resident['ready'] = True
                        self._persist(job)
                    elif kind == 'result':
                        job['status'], job['result'] = 'completed', value
                    else:
                        job['status'], job['error'], job['terminalStatus'] = 'stopping', value, 'error'
        finally:
            with self.lock:
                keep_model = job.get('resident') and job['status'] == 'completed' and not self.closing
                if job.get('resident'):
                    if not keep_model:
                        self._drop_resident()
                else:
                    stop_process(job['process'])
                    job['process'].join(timeout=2)
                    job['queue'].close()
                    job['queue'].cancel_join_thread()
                shutil.rmtree(job['directory'], ignore_errors=True)
                if job['status'] == 'stopping':
                    job['status'] = job.get('terminalStatus', 'cancelled')
                    self._recover_partial(job)
                self._persist(job, force=True)
                # Completed results already contain the trajectory and restart state.
                if job.get('result'):
                    for key in ('checkpoints','bandCheckpoint','structureCheckpoint','diagnosticsHistory','preview'):job.pop(key,None)
                job['_active'] = False
                self._evict_results(job['id'])
                self._launch_next()

    def _recover_partial(self, job):
        if job.get('structureCheckpoint') or job.get('bandCheckpoint'):
            job['result'] = self.partial_structure(job)
        elif job['data']['mode'] == 'md' and job.get('checkpoints'):
            data = job['data']
            reason = self.PARTIAL_REASONS.get(job['status'], 'failed')
            result = md_result(data, job['checkpoints'], reason)
            identity = {'data':data, 'identity':job.get('configFingerprint') or calculation_identity(data, self.config)}
            job['result'] = dict(result, symbols=data['symbols'], cell=result.get('cell', data['cell']), charge=data['charge'],
                                 multiplicity=data['multiplicity'], error=job.get('error'),
                                 conditionId=hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest(),
                                 **self._record_identity(job))
            if 'atomIds' in data:
                job['result']['atomIds'] = data['atomIds']
        elif job['data']['mode'] == 'dsafir' and len(job.get('checkpoints', [])) >= 2:
            data = job['data']
            reason = self.PARTIAL_REASONS.get(job['status'], 'failed')
            result = dsafir_result(data, job['checkpoints'], reason)
            identity = {'data':data, 'identity':job.get('configFingerprint') or calculation_identity(data, self.config)}
            job['result'] = dict(result, symbols=data['symbols'], cell=data['cell'], charge=data['charge'],
                                 multiplicity=data['multiplicity'], error=job.get('error'),
                                 conditionId=hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest(),
                                 **self._record_identity(job))
        elif job['data']['mode'] == 'afir' and job.get('checkpoints'):
            job['result'] = self.partial_afir(job)
        elif job['data']['mode'] in ('optimize','ts') and job.get('checkpoints'):
            job['result'] = self.partial_optimization(job)

    def _record_identity(self, job):
        if 'calculationProvenance' in job:
            return dict(provenance=job['calculationProvenance'], method=job['method'], engine=job['engine'])
        return dict(provenance=provenance(self.config, job['data']),
                    method=engine_method(self.config, job['data']), engine=self.config['engine'])

    def partial_structure(self, job):
        data = job['data']
        result = copy.deepcopy(job.get('structureCheckpoint') or job['bandCheckpoint'])
        if 'scfStepRetries' in result and 'scfStepRetries' in job.get('progress', {}):
            latest = job['progress']
            result['scfStepRetries'] = latest['scfStepRetries']
            if latest.get('phase') == 'path_step_failed':
                result['scfFailedStep'] = latest['step']
            result['evaluations'] = max(result['evaluations'], latest.get('evaluations', 0))
            if 'optimizerState' in result:
                result['optimizerState']['scfStepRetries'] = result['scfStepRetries']
        reason = self.PARTIAL_REASONS.get(job['status'], 'failed')
        if 'structureCheckpoint' in job and 'vibrations' in data:
            result['vibrations'] = {'status':reason,
                                    'error':job.get('error', '振動解析を中止しました。構造の結果は保持しています。')}
        else:
            result.update(converged=False, reason=reason, maxTangentialStep=None, error=job.get('error'))
            result.setdefault('history', [])
        result['conditionId'] = hashlib.sha256(json.dumps({'data':data, 'identity':job.get('configFingerprint') or calculation_identity(data, self.config)}, sort_keys=True).encode()).hexdigest()
        result.update(mode=data['mode'], symbols=data['symbols'], cell=result.get('cell',data['cell']), charge=data['charge'], multiplicity=data['multiplicity'],
            **self._record_identity(job), units={**result.get('units', {}), 'length':'angstrom','energy':'eV','force':'eV/angstrom'})
        result['fixedAtoms'] = data.get('fixedAtoms', [])
        if 'forceField' in data:
            result['forceField'] = copy.deepcopy(data['forceField'])
        if job.get('diagnosticsHistory'):
            result['iterationHistory' if data['mode']=='scan' else 'history'] = copy.deepcopy(job['diagnosticsHistory'])
        if 'atomIds' in data:
            result['atomIds'] = data['atomIds']
        return result

    def partial_optimization(self, job):
        data, frames = job['data'], job['checkpoints']
        last = frames[-1]
        return dict(mode=data['mode'], optimizer=data.get('optimizer','fire'), **self._record_identity(job),
            fixedAtoms=data.get('fixedAtoms', []),
            **({'forceField':copy.deepcopy(data['forceField'])} if 'forceField' in data else {}),
            **{k:copy.deepcopy(last[k]) for k in ('internalConstraints','groupConstraints','constraintProjection','optimizerState','fixedComponents','rigidGroups','rigidGroupImages') if k in last},
            **({'atomIds':data['atomIds']} if 'atomIds' in data else {}),
            symbols=data['symbols'], cell=last.get('cell',data['cell']), charge=data['charge'], multiplicity=data['multiplicity'],
            **{k:copy.deepcopy(last[k]) for k in ('cells','stresses','cellOptimization','stressResidual','enthalpies') if k in last},
            images=[last['positions']], energies=[last['energy']], forces=[last['force']],
            imageFmax=[last['fmax']], effectiveFmax=last['fmax'], steps=len(frames)-1, evaluations=len(frames),
            converged=False, reason=self.PARTIAL_REASONS.get(job['status'], 'failed'), error=job.get('error'),
            climbingImage=None, maxTangentialStep=None,
            trajectory={'images':[p['positions'] for p in frames], 'energies':[p['energy'] for p in frames], **({'cells':[p['cell'] for p in frames]} if 'cellOptimization' in last else {}), **checkpoint_components(frames)},
            **checkpoint_components([last]),
            history=copy.deepcopy(job.get('diagnosticsHistory')) or [{'step':i, 'fmax':p['fmax'], 'energies':[p['energy']], 'climbingImage':None, 'evaluations':i+1} for i,p in enumerate(frames)],
            **({'componentFmax':copy.deepcopy(last['componentFmax'])} if 'componentFmax' in last else {}),
            conditionId=hashlib.sha256(json.dumps({'data':data, 'identity':job.get('configFingerprint') or calculation_identity(data, self.config)}, sort_keys=True).encode()).hexdigest(),
            units={'length':'angstrom', 'energy':'eV', 'force':'eV/angstrom'})

    def partial_afir(self, job):
        data, frames = job['data'], job['checkpoints']
        energies, biases = [p['energy'] for p in frames], [p['bias'] for p in frames]
        return dict(schema='molecule-afir-trajectory/1', mode='afir', **self._record_identity(job),
            fixedAtoms=data.get('fixedAtoms', []),
            **{k:copy.deepcopy(frames[-1][k]) for k in ('internalConstraints','groupConstraints','constraintProjection','optimizerState','fixedComponents','rigidGroups','rigidGroupImages') if k in frames[-1]},
            atomIds=data['atomIds'],
            symbols=data['symbols'], cell=data['cell'], charge=data['charge'], multiplicity=data['multiplicity'],
            images=[p['positions'] for p in frames], energies=energies, biasEnergies=biases,
            **checkpoint_components(frames),
            biasedEnergies=[e+b for e,b in zip(energies,biases)], forces=[p['force'] for p in frames],
            imageFmax=[p['fmax'] for p in frames], physicalFmax=[p['physicalFmax'] for p in frames],
            effectiveFmax=frames[-1]['fmax'], steps=len(frames)-1, evaluations=len(frames),
            converged=False, reason=self.PARTIAL_REASONS.get(job['status'], 'failed'),
            error=job.get('error'), validation='biased-trajectory-not-ts',
            history=copy.deepcopy(job.get('diagnosticsHistory', [])),
            conditionId=hashlib.sha256(json.dumps({'data':data, 'identity':job.get('configFingerprint') or calculation_identity(data, self.config)}, sort_keys=True).encode()).hexdigest(),
            units={'length':'angstrom','energy':'eV','force':'eV/angstrom'})

    def get(self, identifier, preview=False, after=0, since=None, compact=False):
        with self.lock:
            job = self._find(identifier)
            result = self.public(job, compact)
            if preview:
                if job['data']['mode'] == 'afir':
                    frames = job.get('checkpoints',[])
                    end = min(len(frames), after + 1000)
                    if 0 <= after < end:
                        part = frames[after:end]
                        result['preview'] = {'mode':'afir', 'from':after, 'next':end,
                            'energies':[p['energy'] for p in part], 'biasEnergies':[p['bias'] for p in part],
                            **checkpoint_components(part),
                            'positions':part[-1]['positions']}
                elif job.get('preview') is not None and (since is None or since != job.get('previewVersion', 0)):
                    result['preview'] = copy.deepcopy(job['preview'])
                    result['previewVersion'] = job.get('previewVersion', 0)
            return result

    def cancel(self, identifier):
        with self.lock:
            job = self._find(identifier)
            if job['status'] == 'running':
                job['status'], job['terminalStatus'] = 'stopping', 'cancelled'
            elif job['status'] == 'queued':
                job['status'] = 'cancelled'
                self.pending.remove(identifier)
                self._persist(job, force=True)
            return self.public(job)

    def resume(self, identifier):
        with self.lock:
            job = self._find(identifier)
            if job.get('_active') or job['status'] not in self.TERMINAL:
                raise RuntimeError('実行中・待機中の計算は再開できません。')
            data = copy.deepcopy(job['data'])
            data.pop('_scanResume', None)
            data.pop('_optimizerResume', None)
            data.pop('_pathWarningResume', None)
            data.pop('_scfRetriesResume', None)
            data.pop('_initialSymmetryCorrectionResume', None)
            if self.config['engine'] == 'uma' and 'umaTask' not in data:
                saved_task = (job.get('calculationProvenance') or {}).get('uma', {}).get('task')
                if saved_task:
                    data['umaTask'] = saved_task
            if job.get('configFingerprint') != calculation_identity(data, self.config):
                raise RuntimeError('保存時とエンジン・モデル・パッケージ・計算設定が異なります。同じ環境で再開するか、結果を新しい入力として実行してください。')
            # Revalidate stored public settings; no arbitrary paths or code can be restored.
            data = validate(data, self.config['engine'], uma_task=self.config.get('umaTask', 'omol'))
            result, kind = job.get('result'), 'restart'
            if result and data['mode'] in ('optimize','afir','ts', *PATH_MODES):
                if data['mode'] == 'ts' and data.get('fixedAtoms'):
                    fixed = data['fixedAtoms']
                    anchors = np.asarray(data['images'][0])[fixed]
                    saved = np.asarray(result['images'][-1])[fixed]
                    if not np.allclose(saved, anchors, rtol=0., atol=1.e-10):
                        raise ValueError('前回のTS構造で固定原子が移動しています。元の入力構造から再実行してください。')
                data['images'] = copy.deepcopy(result['images'] if data['mode'] in PATH_MODES else [result['images'][-1]])
                if data['mode'] in PATH_MODES and result.get('nodeIds'):
                    data['nodeIds'] = copy.deepcopy(result['nodeIds'])
                if data.get('cellOptimization',{}).get('mode','fixed')!='fixed':
                    data['cell']=copy.deepcopy(result['cell'])
                data = validate(data, self.config['engine'], uma_task=self.config.get('umaTask', 'omol'))
                kind = 'geometry'
                if result.get('optimizerState'):
                    data['_optimizerResume']=copy.deepcopy(result['optimizerState'])
                    kind='optimizer_state'
                else:
                    # A band interrupted during adaptive insertion is checkpointed
                    # before the new geometry has a complete optimizer state.
                    if 'pathConsistencyWarning' in result:
                        data['_pathWarningResume'] = copy.deepcopy(result['pathConsistencyWarning'])
                    if 'scfStepRetries' in result:
                        data['_scfRetriesResume'] = result['scfStepRetries']
                    if 'initialSymmetryCorrection' in result:
                        data['_initialSymmetryCorrectionResume'] = result['initialSymmetryCorrection']
            elif result and data['mode']=='scan' and result.get('scan', {}).get('nodes'):
                data['_scanResume'] = copy.deepcopy(result)
                kind = 'scan_remaining'
            return self.start(data, identifier, kind)

    def archive(self, identifier, archived=True):
        with self.lock:
            job = self._find(identifier)
            if job.get('_active') or job['status'] not in self.TERMINAL:
                raise RuntimeError('実行中・待機中の計算はアーカイブできません。')
            job['archived'] = archived
            self._persist(job, force=True)
            return self.public(job)

    def delete(self, identifier):
        with self.lock:
            job = self._find(identifier)
            if job.get('_active') or job['status'] not in self.TERMINAL:
                raise RuntimeError('実行中・待機中の計算は削除できません。')
            if self.history_dir:
                for suffix in ('.json','.summary','.frames'):
                    (self.history_dir/(identifier+suffix)).unlink(missing_ok=True)
            self.jobs.pop(identifier, None)
            if self.job is job:
                self.job = None
            return {'deleted':identifier}

    def close(self):
        with self.lock:
            self.closing = True
            for identifier in self.pending:
                job = self.jobs[identifier]
                job['status'] = 'interrupted'
                self._persist(job, force=True)
            self.pending.clear()
            current = self.job
            if current and current['status'] == 'running':
                current['status'], current['terminalStatus'] = 'stopping', 'interrupted'
        if current and current.get('thread'):
            current['thread'].join(timeout=8)
        with self.lock:
            self._drop_resident()



def stop_local_utility(process):
    if process.poll() is not None:
        return
    try:
        children = psutil.Process(process.pid).children(recursive=True)
    except psutil.Error:
        children = ()
    for child in children:
        try:
            child.kill()
        except psutil.Error:
            pass
    process.kill()


def format_checkpoint(binary, source, cancelled):
    """Run the operator-configured utility on an isolated copy of the selected file."""
    if cancelled.is_set():
        raise TimeoutError('チェックポイント変換を中止しました。')
    with tempfile.TemporaryDirectory(prefix='molecule-formchk-') as directory:
        work = Path(directory)
        input_file, output_file = work/'structure.chk', work/'structure.fchk'
        input_file.write_bytes(source)
        # Gaussian uses GAUSS_SCRDIR; keep any auxiliary files private too.
        environment = {**os.environ, 'GAUSS_SCRDIR': directory, 'TMPDIR': directory,
                       'TEMP': directory, 'TMP': directory}
        deadline = time.monotonic() + FORMCHK_TIMEOUT
        with subprocess.Popen([str(binary), input_file.name, output_file.name],
                              cwd=work, env=environment, shell=False,
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL) as process:
            try:
                while True:
                    if output_file.is_symlink():
                        raise ValueError('変換結果のファイル形式が不正です。')
                    try:
                        output_size = output_file.stat().st_size
                    except FileNotFoundError:
                        output_size = 0
                    if output_size > MAX_FORMCHK_BYTES:
                        raise ValueError('変換したFCHKが50MiBを超えています。')
                    status = process.poll()
                    if status is not None:
                        if status or not output_file.is_file():
                            raise ValueError('formchkで変換できませんでした。Gaussianで作成した対応するCHKを選んでください。')
                        break
                    if cancelled.is_set() or time.monotonic() >= deadline:
                        raise TimeoutError('チェックポイント変換を中止しました。')
                    cancelled.wait(.025)
            finally:
                stop_local_utility(process)
        with output_file.open('rb') as result:
            payload = result.read(MAX_FORMCHK_BYTES + 1)
        if len(payload) > MAX_FORMCHK_BYTES:
            raise ValueError('変換したFCHKが50MiBを超えています。')
        try:
            text = payload.decode('utf-8')
        except UnicodeDecodeError:
            raise ValueError('変換結果をFCHKテキストとして読み取れません。') from None
        if not re.search(r'^Number of atoms[ \t]+I[ \t]+[1-9][0-9]*[ \t\r]*$', text, re.MULTILINE) or not re.search(
                r'^Current cartesian coordinates[ \t]+R[ \t]+N=[ \t]*[1-9][0-9]*[ \t\r]*$', text, re.MULTILINE):
            raise ValueError('変換結果にFCHKの原子座標がありません。')
        return text


def convert_drawing(binary, source, source_format, target_format, cancelled):
    """Convert one drawing with the configured local ReShiki CLI."""
    if cancelled.is_set():
        raise TimeoutError
    command = [str(binary), '--cli', 'convert', '-', '--from', source_format, '--to', target_format]
    with tempfile.TemporaryDirectory(prefix='molecule-reshiki-') as directory:
        work = Path(directory)
        environment = {**os.environ, 'TMPDIR': directory, 'TEMP': directory, 'TMP': directory}
        with (work/'drawing.in').open('w+b') as input_file, (work/'drawing.out').open('w+b') as output_file:
            input_file.write(source)
            input_file.seek(0)
            deadline = time.monotonic() + RESHIKI_TIMEOUT
            with subprocess.Popen(command, cwd=work, env=environment, shell=False,
                                  stdin=input_file, stdout=output_file, stderr=subprocess.DEVNULL) as process:
                try:
                    while True:
                        if os.fstat(output_file.fileno()).st_size > MAX_DRAWING_OUTPUT:
                            raise ValueError('ReShikiの変換結果が16 MiBを超えています。')
                        status = process.poll()
                        if status is not None:
                            if status:
                                raise ValueError('ReShikiで変換できませんでした。元のファイルや描画の結合・立体指定を確認してください。')
                            break
                        if cancelled.is_set() or time.monotonic() >= deadline:
                            raise TimeoutError
                        cancelled.wait(.025)
                finally:
                    stop_local_utility(process)
            output_file.seek(0)
            payload = output_file.read(MAX_DRAWING_OUTPUT + 1)
    if len(payload) > MAX_DRAWING_OUTPUT:
        raise ValueError('ReShikiの変換結果が16 MiBを超えています。')
    if target_format in DRAWING_SIGNATURES:
        if payload.startswith(DRAWING_SIGNATURES[target_format]):
            return {'base64': base64.b64encode(payload).decode('ascii')}
    else:
        try:
            text = payload.decode('utf-8')
        except UnicodeDecodeError:
            raise ValueError('ReShikiの変換結果をUTF-8として読み取れません。') from None
        # A successful exit alone does not identify the expected file format.
        if target_format == 'mol':
            valid = 'V2000' in text or 'V3000' in text
            valid = valid and re.search(r'^M[ \t]+END[ \t\r]*$', text, re.MULTILINE)
        else:
            tag = 'CDXML' if target_format == 'cdxml' else 'svg'
            valid = re.search(r'<'+tag+r'[\s>]', text[:4096])
        if valid and '\x00' not in text:
            return {'text': text}
    raise ValueError('ReShikiの変換結果が指定した形式と一致しません。')


@lru_cache(maxsize=1)
def drawing_3d_available():
    try:
        rdkit_packages()
        from rdkit.Chem.rdDistGeom import ETKDGv3
        return callable(ETKDGv3)
    except (ImportError, OSError, ValueError):
        return False


def drawing_3d_request(data):
    if (not isinstance(data, dict) or set(data)-{'mol', 'smiles', 'conformers'}
            or ('mol' in data) == ('smiles' in data)):
        raise ValueError('MOLまたはSMILESを1つ指定してください。')
    count = data.get('conformers', 8)
    if type(count) is not int or not 1 <= count <= DRAWING_3D_MAX_CONFORMERS:
        raise ValueError('配座数は1〜32の整数で指定してください。')
    kind = 'mol' if 'mol' in data else 'smiles'
    source = data[kind]
    if not isinstance(source, str) or not source.strip() or '\x00' in source:
        raise ValueError('空でないMOLまたはSMILESが必要です。')
    if kind == 'smiles':
        source = source.strip()
        if len(source.encode()) > 8192 or re.search(r'[\s|>]', source):
            raise ValueError('分子名や拡張情報を含まない8 KiB以下のSMILESを指定してください。')
    else:
        if len(source.encode()) > DRAWING_3D_MAX_BYTES:
            raise OverflowError('MOLは256 KiB以下にしてください。')
        source = source.removeprefix('\ufeff').replace('\r\n', '\n').replace('\r', '\n').rstrip()+'\n'
        lines = source.splitlines()
        if (len(lines) < 5 or not re.fullmatch(r'M[ \t]+END', lines[-1])
                or re.search(r'^(?:M[ \t]+END\b|\$\$\$\$)', '\n'.join(lines[:-1]), re.M)):
            raise ValueError('1構造のMOL V2000またはV3000を指定してください。')
        # Check declared sizes before passing the connection table to native code.
        if lines[3].rstrip().endswith('V3000'):
            counts = re.findall(r'^M[ \t]+V30[ \t]+COUNTS[ \t]+(\d{1,6})[ \t]+(\d{1,6})\b', source, re.M)
            if len(counts) != 1:
                raise ValueError('V3000のCOUNTS行が不正です。')
            atoms, bonds = map(int, counts[0])
        elif lines[3].rstrip().endswith('V2000') and re.fullmatch(r'[ 0-9]{6}', lines[3][:6]):
            atoms, bonds = int(lines[3][:3]), int(lines[3][3:6])
        else:
            raise ValueError('MOL V2000またはV3000の原子数と結合数を確認してください。')
        if not 1 <= atoms <= DRAWING_3D_MAX_ATOMS or bonds > 4*atoms:
            raise ValueError('水素を含めて256原子以下の分子を指定し、結合数を確認してください。')
    return {kind:source, 'conformers':count}


class Drawing3DError(ValueError):
    """Safe, user-facing diagnostic. Do not expose native exceptions or input."""


def drawing_3d_molecule(chem, data):
    if 'mol' in data:
        molecule = chem.MolFromMolBlock(data['mol'], sanitize=False, removeHs=False, strictParsing=True)
    else:
        params = chem.SmilesParserParams()
        params.parseName = params.allowCXSMILES = params.sanitize = params.removeHs = False
        molecule = chem.MolFromSmiles(data['smiles'], params)
    if molecule is None or molecule.GetNumAtoms() == 0:
        raise Drawing3DError('分子を読み取れません。元素、結合、立体指定を確認してください。')
    if molecule.GetNumAtoms() > DRAWING_3D_MAX_ATOMS:
        raise Drawing3DError('水素を含めて256原子以下の分子を指定してください。')
    if len(chem.GetMolFrags(molecule)) != 1:
        raise Drawing3DError('分離した成分を含んでいます。3Dにする分子を1つ選んでください。')
    types = (chem.BondType.SINGLE, chem.BondType.DOUBLE, chem.BondType.TRIPLE, chem.BondType.AROMATIC)
    if (chem.GetMolSubstanceGroups(molecule)
            or any(a.HasQuery() or not a.GetAtomicNum() for a in molecule.GetAtoms())
            or any(b.HasQuery() or b.GetBondType() not in types for b in molecule.GetBonds())):
        raise Drawing3DError('クエリや略記を展開し、元素と共有結合が確定した分子を指定してください。')
    if chem.SanitizeMol(molecule, catchErrors=True) != chem.SanitizeFlags.SANITIZE_NONE:
        raise Drawing3DError('分子の原子価、形式電荷、芳香族結合を確認してください。')
    if any(a.GetNumRadicalElectrons() for a in molecule.GetAtoms()):
        raise Drawing3DError('この3D生成法ではラジカルを扱えません。')
    # Preserve input atom order, including explicit H and isotopes. New hydrogens
    # are appended only after interpreting wedges and double-bond geometry.
    chem.AssignStereochemistry(molecule, cleanIt=True, force=True)
    molecule.RemoveAllConformers()
    molecule = chem.AddHs(molecule)
    if not 2 <= molecule.GetNumAtoms() <= DRAWING_3D_MAX_ATOMS:
        raise Drawing3DError('水素追加後に2〜256原子となる分子を指定してください。')
    return molecule


def drawing_stereo_matches(chem, molecule, conformer):
    # Compare indexed local tags on the same graph, not CIP strings. Derive
    # the candidate tags solely from 3D positions, without the input wedges.
    probe = chem.Mol(molecule, False, conformer)
    chem.RemoveStereochemistry(probe)
    chem.AssignStereochemistryFrom3D(probe, confId=conformer, replaceExistingTags=True)
    chem.AssignStereochemistry(probe, cleanIt=True, force=True)
    for atom in molecule.GetAtoms():
        tag = atom.GetChiralTag()
        if tag != chem.ChiralType.CHI_UNSPECIFIED and tag != probe.GetAtomWithIdx(atom.GetIdx()).GetChiralTag():
            return False
    for bond in molecule.GetBonds():
        tag = bond.GetStereo()
        if tag not in (chem.BondStereo.STEREONONE, chem.BondStereo.STEREOANY):
            other = probe.GetBondWithIdx(bond.GetIdx())
            if tag != other.GetStereo() or list(bond.GetStereoAtoms()) != list(other.GetStereoAtoms()):
                return False
    return True


def generate_drawing_3d(data):
    """Seeded ETKDG search with explicit H and verified final stereo."""
    from rdkit import rdBase
    from rdkit.Chem import rdDistGeom
    chem, ff = rdkit_packages()
    molecule = drawing_3d_molecule(chem, data)
    params = rdDistGeom.ETKDGv3()
    params.randomSeed = DRAWING_3D_SEED
    params.numThreads = 1
    params.maxIterations = 50
    params.enforceChirality = True
    params.useSmallRingTorsions = True
    params.pruneRmsThresh = .25
    ids = list(rdDistGeom.EmbedMultipleConfs(molecule, data['conformers'], params))
    if not ids:
        params.useRandomCoords = True
        ids = list(rdDistGeom.EmbedMultipleConfs(molecule, data['conformers'], params))
    if not ids:
        raise Drawing3DError('配座を生成できません。環構造や立体指定を確認してください。')
    # MMFF typing may change the aromaticity model. Keep the source graph
    # separate and transfer only the optimized coordinates to the output.
    work = chem.Mol(molecule)
    if ff.MMFFHasAllMoleculeParams(work):
        method = 'MMFF94s'
        results = ff.MMFFOptimizeMoleculeConfs(work, numThreads=1, maxIters=500, mmffVariant=method)
    elif ff.UFFHasAllMoleculeParams(work):
        method = 'UFF'
        results = ff.UFFOptimizeMoleculeConfs(work, numThreads=1, maxIters=500)
    else:
        raise Drawing3DError('この分子に必要なMMFF94s・UFFの力場パラメータがありません。')
    valid = []
    for index, (status, energy) in zip(ids, results, strict=True):
        if status not in (0, 1) or not math.isfinite(energy):
            continue
        coordinates = work.GetConformer(index).GetPositions()
        if (not np.isfinite(coordinates).all() or np.max(np.abs(coordinates)) > 1e4
                or has_atomic_collision(coordinates, threshold=.4)):
            continue
        molecule.GetConformer(index).SetPositions(coordinates)
        if drawing_stereo_matches(chem, molecule, index):
            valid.append((status, energy, index))
    if not valid:
        raise Drawing3DError('入力の立体指定を満たし、原子の重なりがない配座を得られませんでした。')
    status, energy, selected = min(valid)
    block = chem.MolToV3KMolBlock(molecule, confId=selected, kekulize=False)
    return dict(mol=block, method='ETKDGv3', forceField=method, energyKcalMol=float(energy),
                requested=data['conformers'], embedded=len(ids), converged=sum(s==0 for s,e,i in valid),
                selectedConverged=status==0, seed=DRAWING_3D_SEED, rdkitVersion=rdBase.rdkitVersion)


def drawing_3d_worker(channel):
    from rdkit import rdBase
    # Keep the native libraries warm but never cache or log individual drawings.
    with channel, rdBase.BlockLogs():
        while True:
            try:
                data = channel.recv()
            except EOFError:
                return
            if data is None:
                return
            try:
                result = generate_drawing_3d(data)
            except Drawing3DError as error:
                result = {'error':str(error)}
            except Exception:
                result = {'error':'RDKitで3D構造を生成できませんでした。結合・立体指定を確認してください。'}
            channel.send_bytes(json.dumps(result, allow_nan=False).encode())
            del data, result


class Drawing3DService:
    """At most one isolated conversion, with a hard deadline and idle shutdown."""
    def __init__(self):
        self.lock = threading.Lock()
        self.process = self.channel = None
        self.last_used = 0.

    def close(self):
        if self.channel:
            self.channel.close()
            self.channel = None
        if self.process:
            if self.process.is_alive():
                self.process.kill()
            self.process.join(timeout=1)
            self.process = None

    def run(self, data, cancelled):
        deadline = time.monotonic() + DRAWING_3D_TIMEOUT
        if cancelled.is_set():
            raise TimeoutError
        if self.process is None or not self.process.is_alive():
            self.close()
            ctx = mp.get_context('spawn')
            self.channel, child = ctx.Pipe()
            process = ctx.Process(target=drawing_3d_worker, args=(child,), daemon=True)
            try:
                process.start()
                self.process = process
            finally:
                child.close()
        try:
            self.channel.send(data)
            while not cancelled.is_set() and time.monotonic() < deadline:
                if self.channel.poll(.05):
                    result = json.loads(self.channel.recv_bytes(MAX_DRAWING_OUTPUT))
                    self.last_used = time.monotonic()
                    return result
            raise TimeoutError
        except (EOFError, OSError, ValueError):
            self.close()
            raise


class BridgeServer(ThreadingHTTPServer):
    def __init__(self, address, handler, formchk_binary, reshiki_binary):
        self.formchk_binary = formchk_binary
        self.formchk_lock = threading.Lock()
        self.reshiki_binary = reshiki_binary
        self.reshiki_lock = threading.Lock()
        self.drawing_3d = Drawing3DService()
        self.utilities_stop = threading.Event()
        super().__init__(address, handler)

    def service_actions(self):
        super().service_actions()
        service = self.drawing_3d
        if service.process and service.lock.acquire(blocking=False):
            try:
                if time.monotonic() - service.last_used > 60:
                    service.close()
            finally:
                service.lock.release()

    def server_close(self):
        self.utilities_stop.set()
        super().server_close()
        for lock in (self.formchk_lock, self.reshiki_lock):
            if lock.acquire(timeout=2):
                lock.release()
        with self.drawing_3d.lock:
            self.drawing_3d.close()


class Handler(BaseHTTPRequestHandler):
    server_version = 'MoleculeBridge/1'

    def log_message(self, *args):
        pass  # Never log tokens, coordinates, or full request paths.

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def response(self, status, payload, mime='application/json; charset=utf-8'):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode() if isinstance(payload, dict) else payload
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        origin = self.headers.get('Origin')
        if origin in self.server.origins:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def allowed(self, auth=True):
        if self.headers.get('Host') not in self.server.hosts:
            self.response(403, {'error': 'Host rejected'})
            return False
        origin = self.headers.get('Origin')
        if origin is not None and origin not in self.server.origins:
            self.response(403, {'error': 'Origin rejected'})
            return False
        if auth and not secrets.compare_digest(self.headers.get('Authorization', ''), 'Bearer '+self.server.token):
            self.response(401, {'error': '接続トークンが一致しません。ローカルサービス起動時の値を入力してください。'})
            return False
        return True

    def do_OPTIONS(self):
        if not self.allowed(False):
            return
        if not self.path.startswith('/api/') or self.headers.get('Access-Control-Request-Method') not in ('GET', 'POST'):
            self.response(403, {'error': 'Preflight rejected'})
            return
        requested = {v.strip().lower() for v in self.headers.get('Access-Control-Request-Headers', '').split(',') if v.strip()}
        if requested - {'authorization', 'content-type'}:
            self.response(403, {'error': 'Headers rejected'})
            return
        self.send_response(204)
        origin = self.headers.get('Origin')
        if origin in self.server.origins:
            self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST')
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        if self.headers.get('Access-Control-Request-Private-Network') == 'true':
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        if self.path.startswith('/api/'):
            if not self.allowed():
                return
            if self.path == '/api/info':
                config = self.server.config
                self.response(200, {'version': VERSION, 'engine': config['engine'],
                    'method': engine_method(config),
                    'gaussianFormchk': bool(self.server.formchk_binary),
                    'reshikiDrawing': bool(self.server.reshiki_binary),
                    'drawing3D': drawing_3d_available() and dict(method='ETKDGv3', smiles=True,
                        maxAtoms=DRAWING_3D_MAX_ATOMS, maxConformers=DRAWING_3D_MAX_CONFORMERS,
                        maxInputBytes=DRAWING_3D_MAX_BYTES, timeoutSeconds=DRAWING_3D_TIMEOUT),
                    **({'binarySHA256':config['binarySHA256']} if config.get('binarySHA256') else {}),
                    'periodic': config['engine'] in ('tblite', 'uma'), 'maxAtoms': 500, 'maxImages': 100,
                    **({'uma':{'model':config['umaModel'], 'task':config.get('umaTask', 'omol'), 'device':config['umaDevice'],
                               'tasks':list(uma_model_tasks(config['umaModel'])), 'stressTasks':list(UMA_STRESS_TASKS),
                               **({'checkpointSHA256':config['umaCheckpointSHA256']} if config.get('umaCheckpointSHA256') else {}),
                               'precision':config['umaPrecision'], 'tf32':False, 'compile':False, 'mergeMole':False},
                        'devices':config.get('devices', []),
                        'anysolv':{'enabled':bool(config.get('anysolv')), 'models':list(config.get('anysolvPaths', {})),
                                   'solvents':config.get('anysolvSolvents', []), 'model':config.get('anysolvModel'),
                                   'checkpointSHA256':config.get('anysolvHashes', {}),
                                   'device':config.get('anysolvDevice'), 'precision':config['umaPrecision']},
                        'maxMultiplicity':100, 'maxAtomicNumber':83} if config['engine']=='uma' else {}),
                    'molecularDynamics':md_capabilities({**config, 'umaTask':'omat'} if config['engine']=='uma' else config),
                    'sellaVersion':sella_version(), 'vibrations':1, 'vibrationProjection':True, 'periodicGammaPoint':config['engine'] in ('tblite','uma'), 'maxVibrationAtoms':200, 'pathCheckpoint':1, 'fixedAtoms':True, 'fixedAtomModes':list(FIXED_ATOM_MODES),
                    'fractionalConstraints':True, 'fractionalFixedComponents':True, 'periodicGroupImages':GROUP_IMAGE_CONVENTION,
                    'irc':bool(sella_version()), 'thermochemistry':True, 'internalConstraints':True, 'groupConstraints':True, 'scan':True, 'resourceOptimization':1, 'evaluationWorkers':config.get('workers',1), 'advancedOptimization':True, 'optimizerRestart':True, 'cellOptimization':config['engine'] in ('tblite','uma'),
                    'adaptiveNEB':True, 'pathSplit':True, 'history':True, 'queue':True, 'residentModels':True,
                    'modelF':{'version':1,'models':['amf'],'surfaces':['lower','upper'],'defaultAlphaKJMol':30,'sameCharge':True,'stateSelection':'multiplicity'},
                    'lup':True, 'ciFmax':True, 'pathOptimizers':{'neb':['band-lbfgs','fire'], 'cineb':['band-lbfgs','fire'], 'lup':['band-lbfgs','lbfgs','fire']},
                    'fixedMirrorPaths': True, 'periodicAFIR': True, 'periodicDSAFIR': True, 'plainString': True, 'pathFixedAtoms': True, 'pathEndpointModes':['fixed','relax'], 'pathSymmetryTypes':['mirror'],
                    'persistentHistory':bool(self.server.jobs.history_dir), 'jobQueue':True, 'modelResidency':True,
                    'modes': MODES, 'compactPolling':1, 'livePreview': 1, 'optimizationTrajectory': 1, 'maxSteps': 10000, 'maxAFIRSteps': 10000, 'jobTimeout': config['jobTimeout'],
                    'engineVersion': package_version('fairchem-core' if config['engine']=='uma' else 'tblite') if config['engine']!='gxtb' else 'locally configured binary',
                    **({'llmlip':{'beta':True, 'models':config['llmlipModels'], 'defaultModel':config['llmlipDefaultModel'],
                        'threads':config['threads'], 'maxThreads':config.get('llmlipMaxThreads', config['threads']),
                        'workers':config.get('workers',1), 'backend':'direct', 'device':'cpu'},
                        'engineVersion':package_version('llmlip'), 'modelF':None, 'cellOptimization':md_capabilities(config)['pressureMeasurement'],
                        'periodicGammaPoint':any(m.get('periodic')!='none' and 'float64' in m.get('dtypes', []) for m in config['llmlipModels'] if m['available']),
                        'periodic':any(m.get('periodic')!='none' for m in config['llmlipModels'] if m['available']),
                        'maxAtomicNumber':118} if config['engine']=='llmlip' else {}),
                    **({'forceFields':list(RDKIT_FORCE_FIELDS), 'engineVersion':package_version('rdkit'),
                        'modes':['evaluate','optimize','md'], 'minimizationOptimizers':['fire','lbfgs','bfgs'], 'maxAtomicNumber':118, 'maxMultiplicity':1, 'periodic':False,
                        'modelF':None, 'vibrations':False, 'vibrationProjection':False, 'irc':False, 'thermochemistry':False,
                        'fixedAtoms':True, 'fixedAtomModes':['optimize','md'], 'internalConstraints':False, 'groupConstraints':False,
                        'fractionalConstraints':False, 'fractionalFixedComponents':False, 'periodicGroupImages':None,
                        'scan':False, 'adaptiveNEB':False, 'pathSplit':False, 'lup':False, 'ciFmax':False,
                        'advancedOptimization':False, 'pathOptimizers':{}, 'pathSymmetryTypes':[],
                        'residentModels':False} if config['engine']=='rdkit' else {})})
            elif self.path == '/api/jobs':
                self.response(200, self.server.jobs.listing())
            elif self.path == '/api/runtime':
                self.response(200, self.server.jobs.runtime())
            elif re.fullmatch(r'/api/jobs/[a-f0-9]{32}(?:\?(?:preview=1&after=[0-9]{1,5}(?:&since=[0-9]{1,9})?(?:&compact=1)?|compact=1))?', self.path):
                try:
                    parts = self.path.rsplit('/', 1)[1].split('?', 1)
                    options = dict(parse_qsl(parts[1])) if len(parts) == 2 else {}
                    self.response(200, self.server.jobs.get(parts[0], options.get('preview') == '1',
                        int(options.get('after', 0)), int(options['since']) if 'since' in options else None,
                        options.get('compact') == '1'))
                except KeyError as error:
                    self.response(404, {'error': str(error)})
            else:
                self.response(404, {'error': 'Not found'})
        else:
            if not self.allowed(False):
                return
            self.static()

    def static(self):
        root = self.server.site_dir
        if not root:
            self.response(404, {'error': 'UIをローカル配信するには --site-dir を指定してください。'})
            return
        path = unquote(urlsplit(self.path).path)
        target = (root / path.lstrip('/')).resolve()
        if target.is_dir():
            target = (target/'index.html').resolve()
        extensions = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.data': 'application/octet-stream',
            '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
            '.xyz': 'chemical/x-xyz', '.vasp': 'text/plain; charset=utf-8', '.sdf': 'chemical/x-mdl-sdfile', '.cif': 'chemical/x-cif',
            '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8', '.gz': 'application/gzip'}
        if not target.is_relative_to(root) or any(p.startswith('.') for p in target.relative_to(root).parts) or not target.is_file() or (target.suffix not in extensions and not re.search(r'\.gz\.part[0-9]+$', target.name)):
            self.response(404, {'error': 'Not found'})
            return
        content = target.read_bytes()
        if target == root/'index.html' and content.startswith(b'---'):
            content = b'<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body>'+content.split(b'---', 2)[2]+b'</body></html>'
        self.response(200, content, extensions.get(target.suffix, 'application/octet-stream'))

    def do_POST(self):
        if not self.allowed():
            return
        if self.path == '/api/orbitals/formchk':
            self.serve_formchk()
            return
        if self.headers.get('Transfer-Encoding') or self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
            self.response(415, {'error': 'application/json required'})
            return
        try:
            size = int(self.headers.get('Content-Length', '-1'))
            if not 0 <= size <= MAX_BODY:
                self.response(413, {'error': 'Request too large or missing length'})
                return
            data = json.loads(self.rfile.read(size), parse_constant=lambda v: (_ for _ in ()).throw(ValueError(v)))
            if self.path == '/api/drawings/reshiki':
                self.serve_reshiki(data)
            elif self.path == '/api/drawings/3d':
                self.serve_drawing_3d(data)
            elif self.path == '/api/jobs':
                checked = validate(data, self.server.config['engine'], uma_task=self.server.config.get('umaTask', 'omol'))
                self.response(202, self.server.jobs.start(checked))
            elif re.fullmatch(r'/api/jobs/[a-f0-9]{32}/cancel', self.path):
                if data != {}:
                    raise ValueError('キャンセル操作の本文は空のJSONオブジェクトです。')
                self.response(200, self.server.jobs.cancel(self.path.split('/')[-2]))
            elif re.fullmatch(r'/api/jobs/[a-f0-9]{32}/resume', self.path):
                if data != {}:
                    raise ValueError('再開時の条件変更はできません。本文は空のJSONオブジェクトです。')
                self.response(202, self.server.jobs.resume(self.path.split('/')[-2]))
            elif re.fullmatch(r'/api/jobs/[a-f0-9]{32}/delete', self.path):
                if data != {}:
                    raise ValueError('削除操作の本文は空のJSONオブジェクトです。')
                self.response(200, self.server.jobs.delete(self.path.split('/')[-2]))
            elif re.fullmatch(r'/api/jobs/[a-f0-9]{32}/archive', self.path):
                if not isinstance(data, dict) or set(data) != {'archived'} or type(data['archived']) is not bool:
                    raise ValueError('archivedには真偽値が必要です。')
                self.response(200, self.server.jobs.archive(self.path.split('/')[-2], data['archived']))
            elif self.path == '/api/runtime/unload':
                if data != {}:
                    raise ValueError('モデル解放操作の本文は空のJSONオブジェクトです。')
                self.response(200, self.server.jobs.unload())
            else:
                self.response(404, {'error': 'Not found'})
        except RuntimeError as error:
            self.response(409, {'error': str(error)})
        except KeyError as error:
            self.response(404, {'error': str(error)})
        except (ValueError, TypeError, OverflowError) as error:
            self.response(400, {'error': str(error)[:500]})

    def serve_formchk(self):
        if not self.server.formchk_binary:
            self.response(404, {'error': 'bridge.pyを--formchk-binary付きで起動するか、ローカルのformchkでFCHKへ変換してください。'})
            return
        if (self.headers.get('Transfer-Encoding') or self.headers.get('Content-Encoding') or
                self.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/octet-stream'):
            self.response(415, {'error': 'application/octet-stream required'})
            return
        lengths = self.headers.get_all('Content-Length', [])
        if len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,10}', lengths[0]):
            self.response(400, {'error': 'チェックポイントのファイルサイズを読み取れません。'})
            return
        size = int(lengths[0])
        if not 0 < size <= MAX_FORMCHK_BYTES:
            self.response(413, {'error': 'チェックポイントは空でない50MiB以下のファイルを選んでください。'})
            return
        if not self.server.formchk_lock.acquire(blocking=False):
            self.response(409, {'error': '別のチェックポイントを変換しています。完了後にもう一度開いてください。'})
            return
        try:
            source = bytearray()
            deadline = time.monotonic() + FORMCHK_TIMEOUT
            while len(source) < size:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or self.server.utilities_stop.is_set():
                    raise TimeoutError
                self.connection.settimeout(min(10, remaining))
                chunk = self.rfile.read1(min(1024 * 1024, size - len(source)))
                if not chunk:
                    raise ValueError('チェックポイントの読み込みが途中で終了しました。')
                source.extend(chunk)
            self.connection.settimeout(10)
            text = format_checkpoint(self.server.formchk_binary, source, self.server.utilities_stop)
        except TimeoutError:
            self.response(504, {'error': 'チェックポイントの転送または変換が時間内に完了しませんでした。'})
        except ValueError as error:
            self.response(400, {'error': str(error)})
        except OSError:
            self.response(500, {'error': '設定したformchkを実行できません。ローカル環境と空き容量を確認してください。'})
        else:
            self.response(200, {'text': text})
        finally:
            self.server.formchk_lock.release()

    def serve_drawing_3d(self, data):
        if not drawing_3d_available():
            self.response(404, {'error':'3D生成にはbridge.pyのPython環境にRDKitが必要です。'})
            return
        try:
            data = drawing_3d_request(data)
        except OverflowError as error:
            self.response(413, {'error':str(error)})
            return
        service = self.server.drawing_3d
        if not service.lock.acquire(blocking=False):
            self.response(409, {'error':'別の分子の3D構造を生成しています。'})
            return
        try:
            result = service.run(data, self.server.utilities_stop)
        except TimeoutError:
            self.response(504, {'error':'3D生成が時間内に完了しませんでした。配座数を減らしてください。'})
        except (EOFError, OSError):
            self.response(500, {'error':'RDKitの3D生成処理が停止しました。'})
        else:
            self.response(400 if 'error' in result else 200, result)
        finally:
            service.lock.release()

    def serve_reshiki(self, data):
        if not self.server.reshiki_binary:
            self.response(404, {'error': 'ReShikiを使うには、bridge.pyを--reshiki-binary付きで起動してください。'})
            return
        if (not isinstance(data, dict) or set(data) != {'data', 'from', 'to'} or
                any(not isinstance(value, str) for value in data.values())):
            raise ValueError('変換元のデータ、入力形式、出力形式を指定してください。')
        if data['to'] not in DRAWING_CONVERSIONS.get(data['from'], ()):
            raise ValueError('指定した組み合わせの形式には変換できません。')
        source = data['data'].encode('utf-8')
        if not source.strip() or b'\x00' in source:
            raise ValueError('有効なMOLまたはCDXMLのデータを指定してください。')
        if len(source) > MAX_DRAWING_INPUT:
            self.response(413, {'error': 'ReShikiへの入力はUTF-8で4 MiBまでです。'})
            return
        if not self.server.reshiki_lock.acquire(blocking=False):
            self.response(409, {'error': '別の図を変換しています。完了後にもう一度お試しください。'})
            return
        try:
            result = convert_drawing(self.server.reshiki_binary, source, data['from'], data['to'], self.server.utilities_stop)
        except TimeoutError:
            self.response(504, {'error': 'ReShikiの変換が時間内に完了しませんでした。'})
        except OSError:
            self.response(500, {'error': '設定したReShikiを実行できません。ローカル環境と空き容量を確認してください。'})
        else:
            self.response(200, result)
        finally:
            self.server.reshiki_lock.release()


def make_server(config, token, port=8766, origins=(), site_dir=None, *, formchk_binary=None, reshiki_binary=None):
    server = BridgeServer(('127.0.0.1', port), Handler, formchk_binary, reshiki_binary)
    server.daemon_threads = True
    port = server.server_port
    server.hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
    server.origins = {f'http://127.0.0.1:{port}', f'http://localhost:{port}', *origins}
    server.token, server.config, server.jobs = token, config, Jobs(config)
    server.site_dir = Path(site_dir).resolve() if site_dir else None
    return server


def optional_utility_path(parser, value, option):
    if value is None:
        return None
    path = value.expanduser()
    if path.is_absolute():
        resolved = path.resolve()
        if resolved.is_file() and os.access(resolved, os.X_OK) and resolved.suffix.lower() not in ('.bat', '.cmd'):
            return resolved
    parser.error(f'{option} must be an absolute path to an executable (not .bat/.cmd)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('tblite', 'gxtb', 'uma', 'llmlip', 'rdkit'), default='tblite')
    parser.add_argument('--llmlip-model', action='append', default=[], metavar='ID=/absolute/path/model.e3rs', help='llmlip CPU beta; repeat to register local converted models')
    parser.add_argument('--method', choices=('GFN1-xTB', 'GFN2-xTB', 'IPEA1-xTB'), help='tblite only; default GFN2-xTB')
    parser.add_argument('--binary', help='Absolute path to the locally installed xtb with --gxtb --grad support')
    parser.add_argument('--formchk-binary', type=Path, help='Absolute path to the locally installed Gaussian formchk utility (optional)')
    parser.add_argument('--reshiki-binary', type=Path, help='Absolute path to the locally installed ReShiki executable (optional)')
    parser.add_argument('--uma-model', choices=UMA_MODELS, help='UMA only; default uma-s-1p2p1')
    parser.add_argument('--uma-task', choices=UMA_TASKS, help='Default UMA task for jobs without an explicit selection (default omol)')
    parser.add_argument('--uma-checkpoint', type=Path, help='Trusted local .pt matching --uma-model; do not download weights')
    parser.add_argument('--uma-device', type=device_name, help='UMA only; cpu (default), cuda:0, cuda:1, ...')
    parser.add_argument('--uma-precision', choices=('float32', 'float64'), help='UMA only; default float64 for TS/finite differences; float32 uses less memory')
    parser.add_argument('--anysolv', action='store_true', help='Enable optional AnySolv solvent correction for UMA')
    parser.add_argument('--anysolv-model', choices=ANYSOLV_MODELS, help='Default UI selection; model_compact unless specified')
    parser.add_argument('--anysolv-checkpoint', help='Absolute local .pt path for --anysolv-model; never accepted over HTTP')
    parser.add_argument('--anysolv-device', type=device_name, help='Default AnySolv device; separate GPU when available, otherwise cpu')
    parser.add_argument('--port', type=int, default=8766)
    parser.add_argument('--threads', type=int, default=1)
    parser.add_argument('--workers', type=int, default=1, help='Independent tblite/g-xTB/llmlip evaluations (1-8, at most --threads); path/vibrations/evaluate only')
    parser.add_argument('--job-timeout', type=int, default=1800, help='Maximum seconds per job')
    parser.add_argument('--evaluation-timeout', type=int, default=120, help='Maximum seconds per g-xTB evaluation')
    parser.add_argument('--allow-origin', action='append', default=[], help='Exact trusted origin, e.g. https://h-nabata.github.io')
    parser.add_argument('--site-dir', help='Optional molecule-visualizer folder to serve the UI locally')
    parser.add_argument('--history-dir', default=str(default_history_directory()), help='Local persistent job records; default OS user data/molecule-studio/jobs')
    parser.add_argument('--no-history', action='store_true', help='Keep job records only until this server exits')
    parser.add_argument('--no-resident-models', action='store_true', help='Release UMA/AnySolv/llmlip model processes after each job')
    args = parser.parse_args()
    if bool(args.llmlip_model) != (args.engine=='llmlip'):
        parser.error('--engine llmlipには--llmlip-model ID=/absolute/path/model.e3rsが必要です。他のエンジンには指定できません。')
    if args.engine != 'tblite' and args.method is not None:
        parser.error('--method is for tblite only. UMA uses --uma-model and --uma-task.')
    if args.engine != 'gxtb' and args.binary is not None:
        parser.error('--binary is for gxtb only. UMA uses the locally installed fairchem-core package.')
    if args.engine != 'uma' and any(x is not None for x in (args.uma_model, args.uma_device, args.uma_precision, args.uma_task, args.uma_checkpoint)):
        parser.error('--uma-model/--uma-device/--uma-precision/--uma-task/--uma-checkpoint require --engine uma')
    if args.anysolv and args.uma_task not in (None, 'omol'):
        parser.error('--anysolv requires molecular --uma-task omol')
    if args.anysolv and args.engine != 'uma':
        parser.error('--anysolv requires --engine uma')
    if not args.anysolv and any(x is not None for x in (args.anysolv_model, args.anysolv_checkpoint, args.anysolv_device)):
        parser.error('--anysolv-model/--anysolv-checkpoint/--anysolv-device require --anysolv')
    if not 1<=args.workers<=min(8,args.threads) or (args.engine=='uma' and args.workers!=1):
        parser.error('--workers は1〜min(8, threads)。UMAは1を指定してください。')
    if not 1 <= args.threads <= 64 or not 1 <= args.port <= 65535 or not 1 <= args.job_timeout <= 86400 or not 1 <= args.evaluation_timeout <= 3600:
        parser.error('Port/threads/timeouts are out of range')
    for origin in args.allow_origin:
        url = urlsplit(origin)
        if url.scheme not in ('http', 'https') or not url.netloc or url.path or url.query or url.fragment or url.username or url.password or '*' in origin:
            parser.error('--allow-origin requires an exact http(s) origin without a path or wildcard')
    if args.engine == 'gxtb':
        if not args.binary or not Path(args.binary).is_absolute() or not Path(args.binary).is_file() or not os.access(args.binary, os.X_OK) or Path(args.binary).suffix.lower() in ('.bat', '.cmd'):
            parser.error('--binary must be an absolute executable path (not a shell script wrapper .bat/.cmd)')
    elif args.engine == 'rdkit':
        try:
            rdkit_packages()
        except ValueError as error:
            parser.error(str(error))
    elif args.engine == 'tblite':
        try:
            importlib.metadata.version('tblite')
        except importlib.metadata.PackageNotFoundError:
            parser.error('Install tblite: python -m pip install tblite')
    if args.site_dir and not (Path(args.site_dir)/'index.html').is_file():
        parser.error('--site-dir must contain the Molecule Studio index.html')
    formchk_binary = optional_utility_path(parser, args.formchk_binary, '--formchk-binary')
    reshiki_binary = optional_utility_path(parser, args.reshiki_binary, '--reshiki-binary')
    config = {'engine': args.engine, 'method': args.method or 'GFN2-xTB', 'binary': args.binary, 'threads': args.threads, 'workers': args.workers,
              'jobTimeout': args.job_timeout, 'evaluationTimeout': args.evaluation_timeout,
              'historyDir':None if args.no_history else str(Path(args.history_dir).expanduser().resolve()),
              'residentModels':not args.no_resident_models}
    if args.engine == 'llmlip':
        try:
            paths, catalog = llmlip_catalog(args.llmlip_model)
            config.update(llmlipPaths=paths, llmlipModels=catalog, llmlipMaxThreads=args.threads,
                          llmlipDefaultModel=next(m['id'] for m in catalog if m['available']))
        except (ValueError, ImportError) as error:
            parser.error(str(error))
    if args.engine == 'uma':
        config.update(umaModel=args.uma_model or 'uma-s-1p2p1', umaDevice=args.uma_device or 'cpu',
                      umaPrecision=args.uma_precision or 'float64', umaTask=args.uma_task or 'omol')
        if config['umaTask'] not in uma_model_tasks(config['umaModel']):
            parser.error('--uma-task is unsupported for the selected --uma-model')
        if args.uma_checkpoint:
            path = args.uma_checkpoint.expanduser().resolve()
            if not path.is_file() or path.suffix.lower() != '.pt':
                parser.error('--uma-checkpoint requires a readable local .pt file')
            digest = hashlib.sha256()
            with path.open('rb') as stream:
                for block in iter(lambda: stream.read(4 * 1024 * 1024), b''):
                    digest.update(block)
            config.update(umaCheckpoint=str(path), umaCheckpointSHA256=digest.hexdigest())
        config['method'] = engine_method(config)
        try:
            torch, *_ = uma_packages(config)  # No weights or molecular inference at startup.
            config['devices'], config['cudaMasks'] = device_inventory(torch)
            if config['umaDevice'] not in [d['id'] for d in config['devices']]:
                raise ValueError('指定したUMAのCUDAデバイスを利用できません。')
            if args.anysolv:
                other = next((d['id'] for d in config['devices'] if d['id'].startswith('cuda:') and d['id'] != config['umaDevice']), 'cpu')
                config.update(anysolv=True, anysolvModel=args.anysolv_model or 'model_compact', anysolvDevice=args.anysolv_device or other)
                if config['anysolvDevice'] not in [d['id'] for d in config['devices']]:
                    raise ValueError('指定したAnySolvのCUDAデバイスを利用できません。')
                anysolv_catalog(config, args.anysolv_checkpoint)
        except ValueError as error:
            parser.error(str(error))
    if args.engine=='gxtb':
        digest=hashlib.sha256()
        with open(args.binary,'rb') as source:
            for chunk in iter(lambda:source.read(1024*1024),b''):
                digest.update(chunk)
        config['binarySHA256']=digest.hexdigest()
    token = secrets.token_urlsafe(32)
    history_lock = None
    if config['historyDir']:
        try:
            history_lock = lock_history_directory(config['historyDir'])
        except OSError:
            parser.error('履歴保存先を使用できません。別のbridgeが使用中の場合は、終了するか別の --history-dir を指定してください。保存先の権限も確認してください。')
    server = make_server(config, token, args.port, args.allow_origin, args.site_dir,
                         formchk_binary=formchk_binary, reshiki_binary=reshiki_binary)
    print(f'Molecule Studio bridge {VERSION}\nURL: http://127.0.0.1:{args.port}\nToken: {token}\nEngine: {args.engine}', flush=True)
    if args.engine == 'uma':
        print(f"Model: {config['umaModel']} / {config['umaTask']} / {config['umaDevice']} / {config['umaPrecision']} (TF32 off)\n"
              'Models stay loaded between compatible jobs unless --no-resident-models is set. First use may download weights.\n'
              'Hugging Face credentials stay in the local environment; do not enter them in the web page.', flush=True)
    print('History: '+(config['historyDir'] or 'disabled (memory only)'), flush=True)
    print('Only keep this service running while you use it. Ctrl+C to stop.', flush=True)
    try:
        server.serve_forever(poll_interval=.2)
    except KeyboardInterrupt:
        pass
    finally:
        server.jobs.close()
        server.server_close()
        if history_lock:
            history_lock.close()


if __name__ == '__main__':
    mp.freeze_support()
    main()
