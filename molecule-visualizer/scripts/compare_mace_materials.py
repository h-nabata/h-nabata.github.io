"""Compare a local MACE-MP-0b3 conversion with the source MACE calculator.

No download is performed. Requires mace-torch, llmlip and the bridge dependencies.
Run with --help for paths. Errors are reported in ASE units for identical cells.
"""
import argparse
import hashlib
from importlib.metadata import version
import json
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from ase.io import read

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'local-engine'))
import bridge


def compare(atoms, calculator, config):
    atoms = atoms.copy()
    # Break site symmetry so the test exercises forces as well as total energies.
    atoms.positions[0] += [.031, -.014, .017]
    raw = dict(symbols=atoms.get_chemical_symbols(), images=[atoms.positions.tolist()],
               cell=dict(vectors=atoms.cell.tolist(), pbc=atoms.pbc.tolist()))
    raw['llmlip'] = {'model':config['llmlipDefaultModel'], 'dtype':'float64'}
    data = bridge.validate(raw, 'llmlip')
    atoms.calc = calculator
    e_ref = atoms.get_potential_energy()
    f_ref = atoms.get_forces()
    s_ref = atoms.get_stress(voigt=False)
    with tempfile.TemporaryDirectory() as directory:
        model = bridge.LLMLIPEngine(data, config, directory)
        if not model.config['llmlipCapabilities']['stress']:
            raise ValueError('This MACE-MP material benchmark requires native stress support.')
        start = time.perf_counter()
        e, f, s = model.with_cell(0, atoms.positions, atoms.cell.array)
        elapsed = time.perf_counter() - start
        dx = np.zeros_like(atoms.positions)
        dx[0, 0] = .001
        fd = (model(0, atoms.positions-dx)[0] - model(0, atoms.positions+dx)[0]) / .002
        strain_step = 1e-4
        stress_errors = {}
        for label, direction in [('xx', np.diag([1., 0., 0.])),
                                 ('xy', np.array([[0., .5, 0.], [.5, 0., 0.], [0., 0., 0.]]))]:
            energies = []
            for sign in (-1, 1):
                transform = np.eye(3) + sign * strain_step * direction
                energy, _, _ = model.with_cell(0, atoms.positions @ transform, atoms.cell.array @ transform)
                energies.append(energy)
            derivative = (energies[1] - energies[0]) / (2 * strain_step * atoms.get_volume())
            stress_errors[label] = abs(derivative - np.sum(s * direction))
    delta_e, delta_f = abs(e-e_ref), float(np.max(abs(f-f_ref)))
    delta_s = float(np.max(abs(s-s_ref)))
    result = dict(atoms=len(atoms), energyEV=e, sourceEnergyEV=e_ref, energyErrorEV=delta_e,
                  maxForceErrorEVPerA=delta_f, maxStressErrorEVPerA3=delta_s,
                  forceDerivativeErrorEVPerA=abs(fd-f[0, 0]), stressDerivativeErrorsEVPerA3=stress_errors,
                  predictionSeconds=elapsed)
    result['passed'] = bool(delta_e < 1e-4 and delta_f < 1e-4 and delta_s < 1e-5
                            and abs(fd-f[0, 0]) < 1e-3 and max(stress_errors.values()) < 1e-5)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-checkpoint', type=Path, required=True)
    parser.add_argument('--converted-model', type=Path, required=True)
    parser.add_argument('--threads', type=int, default=1)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.threads < 1:
        parser.error('--threads must be positive')
    from mace.calculators import MACECalculator
    import torch
    torch.set_num_threads(args.threads)
    reference = MACECalculator(model_paths=str(args.source_checkpoint), device='cpu', default_dtype='float64')
    paths, catalog = bridge.llmlip_catalog(['mp0b='+str(args.converted_model.resolve())])
    config = dict(engine='llmlip', threads=args.threads, workers=1, llmlipDefaultModel='mp0b',
                  llmlipPaths=paths, llmlipModels=catalog)
    examples = ROOT / 'examples' / 'materials'
    results = {}
    for name in ('copper', 'halite', 'mgo-water', 'silica-glass'):
        results[name] = compare(read(examples / (name+'.xyz')), reference, config)
    with args.source_checkpoint.open('rb') as source:
        source_digest = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b''):
            source_digest.update(block)
    report = dict(modelSHA256=catalog[0]['sha256'], sourceCheckpointSHA256=source_digest.hexdigest(),
                  architecture=catalog[0]['architecture'], llmlipSourceRevision=bridge.LLMLIP_SOURCE_REVISION,
                  versions={name: version(name) for name in ('ase', 'mace-torch', 'torch', 'llmlip')},
                  conditions=dict(atomOneDisplacementA=[.031, -.014, .017], dtype='float64', device='CPU',
                                  threads=args.threads, positionDifferenceStepA=.001, strainDifferenceStep=1e-4),
                  cases=results)
    text = json.dumps(report, indent=2, allow_nan=False) + '\n'
    print(text, end='')
    if args.output:
        args.output.write_text(text, encoding='utf-8')
    if any(not case['passed'] for case in results.values()):
        raise SystemExit('Energy, force, stress or finite-difference tolerance exceeded.')


if __name__ == '__main__':
    main()
