"""Pair old and current CI updates on public fixed- and mobile-end inputs.

From the repository root, with the same Python environment for both engines:
  git show 0f5018b:molecule-visualizer/local-engine/bridge.py > /tmp/ci_old.py
  GXTB_TEST_BINARY=/path/to/xtb python molecule-visualizer/tests/benchmark_ci_updates.py \
    --baseline /tmp/ci_old.py --engine gxtb --json /tmp/ci-comparison.json

The baseline is a trusted local Python source file. Timing covers calculate_job
including force evaluations, excluding imports, validation and postprocessing.
Peak differences compare two computed structures, not absolute errors relative
to a verified saddle. No machine-dependent timing threshold gates this check.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
from statistics import median
import sys
import tempfile
import time

for variable in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS'):
    os.environ[variable] = '1'

import numpy as np
import benchmark_butadiene as bd
from test_path_optimizer_controls import ethane_input, muller_brown_input
from test_dsafir import mb_geometry, mb_coordinates, mb_potential


def read_baseline(path):
    spec = importlib.util.spec_from_file_location('ci_baseline', path)
    if not spec or not spec.loader:
        raise ValueError('Expected the baseline bridge.py path.')
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def settings(case, mode):
    optimizer = 'fire' if mode == 'cineb' else 'lbfgs'
    if case == 'ethane':
        return ethane_input(mode, optimizer)
    symbols, images = bd.band('con', 0)
    return dict(symbols=symbols, images=images.tolist(), mode=mode, optimizer=optimizer,
                fmax=.05, maxMove=.03, climbAfter=5, endpointMode='fixed',
                spring=1., maxSteps=100)


def mapped_rmsd(first, second):
    """All atoms, with a proper rotation, translation and unchanged atom order."""
    first, second = first - first.mean(axis=0), second - second.mean(axis=0)
    u, _, vt = np.linalg.svd(first.T @ second)
    if np.linalg.det(u @ vt) < 0:
        u[:, -1] *= -1
    return float(np.sqrt(np.mean(np.sum((first @ u @ vt - second)**2, axis=1))))


def measure(bridge, engine, job):
    data = bridge.validate(job, engine)
    with tempfile.TemporaryDirectory() as directory:
        if engine == 'gxtb':
            config = dict(binary=str(Path(os.environ['GXTB_TEST_BINARY']).resolve()), evaluationTimeout=120)
            calculator = bridge.GXTBEngine(data, config, directory)
        else:
            calculator = bridge.TBLiteEngine(data, {'method':'GFN2-xTB'}, directory)
        cache = bridge.ExactEvaluationCache(calculator, workers=1)
        try:
            start = time.perf_counter()
            result = bridge.calculate_job(data, cache, directory)
            seconds = time.perf_counter() - start
        finally:
            cache.close()
    images = np.asarray(result['images'])
    energies = np.asarray(result['energies'])
    peak = result['climbingImage']
    info = result['diagnostics']
    if not result['converged'] or result['steps'] > data['maxSteps'] or peak is None:
        raise AssertionError(f"{bridge.VERSION} {job['mode']} {result['reason']} after "
                             f"{result['steps']} steps, fmax={result['effectiveFmax']}")
    if images.shape != np.shape(job['images']) or not np.isfinite(images).all() or not np.isfinite(energies).all():
        raise AssertionError('Invalid output band.')
    residual = bridge.force_max(np.asarray(result['forces'][peak]))
    if not (info['climbingBracketed'] and result['effectiveFmax'] <= data['fmax'] and residual <= data['fmax']):
        raise AssertionError('Peak or effective force convergence failed.')
    if job['endpointMode'] == 'fixed':
        np.testing.assert_array_equal(images[[0,-1]], np.asarray(job['images'])[[0,-1]])
        if bd.branch(bd.terminal_angles(images[peak])) != 'con':
            raise AssertionError('The peak changed electrocyclic branch.')
    elif not max(info['endpointPhysicalFmax']) <= data['fmax']:
        raise AssertionError('Mobile endpoints failed to converge.')
    if job['mode'] == 'lup' and not info['redistributionResidual'] <= data['lup']['redistributionTolerance']:
        raise AssertionError('String spacing failed to converge.')
    values = dict(seconds=seconds, steps=result['steps'], evaluations=result['evaluations'],
                  calls=cache.calls, fmaxEVPerA=result['effectiveFmax'], peakFmaxEVPerA=residual,
                  barrierEV=float(energies[peak]-energies[0]))
    if job['mode'] == 'lup':
        values['redistributionResidualA'] = info['redistributionResidual']
    return values, images[peak]


def summarize(rows):
    return {key:median(row[key] for row in rows) for key in rows[0]}


def compare(bridges, case, mode, args):
    job = settings(case, mode)
    runs = []
    for repeat in range(args.repeats):
        order = list(bridges)
        if repeat % 2:
            order.reverse()
        pair, peaks = {}, {}
        for label in order:
            pair[label], peaks[label] = measure(bridges[label], args.engine, job)
            print(case, mode, repeat+1, label, json.dumps(pair[label]), flush=True)
        pair['difference'] = dict(
            savedSeconds=pair['baseline']['seconds']-pair['current']['seconds'],
            barrierDeltaEV=pair['current']['barrierEV']-pair['baseline']['barrierEV'],
            peakRmsdA=mapped_rmsd(peaks['current'], peaks['baseline']))
        runs.append(pair)
    medians = {key:summarize([run[key] for run in runs]) for key in runs[0]}
    medians['savedSeconds'] = medians['baseline']['seconds'] - medians['current']['seconds']
    print(case, mode, 'converged', 'medians', json.dumps(medians), flush=True)
    return dict(case=case, job=job, converged=True, runs=runs, medians=medians)


def analytic_comparison(bridges):
    """Independent stationarity target in the two coordinates of the test PES."""
    from scipy.optimize import root
    def gradient(q):
        return -np.sqrt(2.) * mb_potential(0, mb_geometry(*q))[1][[0,2],[0,1]]
    ref = root(gradient, [-.822, .624], tol=1e-12)
    if not ref.success or np.linalg.norm(ref.fun) > 1e-10:
        raise AssertionError('Müller–Brown reference failed to converge.')
    rows = []
    for mode, optimizer in [('cineb','fire'), ('lup','lbfgs')]:
        for ends in ('fixed','relax'):
            raw = muller_brown_input(mode, optimizer, ends)
            for name in ('baseline','current','strict'):
                bridge = bridges['current' if name == 'strict' else name]
                job = dict(raw,ciFmax=.0001) if name == 'strict' else raw
                r = bridge.relax(bridge.validate(job,'tblite'), mb_potential)
                peak = r['climbingImage']
                if not r['converged'] or r['diagnostics']['climbingPhysicalFmax'] > job.get('ciFmax', job['fmax']):
                    raise AssertionError(f'{name} {mode} did not meet its force targets')
                q = mb_coordinates(np.array(r['images'][peak]))
                row = dict(method=mode, endpoints=ends, version=name,
                           coordinates=q.tolist(), error=float(np.linalg.norm(q-ref.x)),
                           steps=r['steps'], evaluations=r['evaluations'],
                           peakFmaxEVPerA=r['diagnostics']['climbingPhysicalFmax'])
                print(json.dumps(row))
                rows.append(row)
    return dict(reference=ref.x.tolist(), results=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', required=True, type=Path)
    parser.add_argument('--engine', choices=('gxtb', 'tblite'), default='tblite')
    parser.add_argument('--case', choices=('both', 'butadiene', 'ethane', 'analytic'), default='both')
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--json', type=Path)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('Choose at least one repeat.')
    if args.case != 'analytic' and args.engine == 'gxtb' and not os.getenv('GXTB_TEST_BINARY'):
        parser.error('Set GXTB_TEST_BINARY to the local g-xTB executable.')
    bridges = dict(baseline=read_baseline(args.baseline), current=bd.bridge)
    versions = {name:dict(version=b.VERSION, sha256=hashlib.sha256(Path(b.__file__).read_bytes()).hexdigest())
                for name, b in bridges.items()}
    if args.case == 'analytic':
        report = dict(bridges=versions, **analytic_comparison(bridges))
        if args.json:
            args.json.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')
        return
    report = dict(engine=args.engine, bridges=versions, threads=1, workers=1, repeats=args.repeats, results=[])
    cases = ('butadiene', 'ethane') if args.case == 'both' else (args.case,)
    for case in cases:
        for mode in ('cineb', 'lup'):
            report['results'].append(compare(bridges, case, mode, args))
            if args.json:
                args.json.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')


if __name__ == '__main__':
    main()
