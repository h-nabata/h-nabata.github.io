"""Test the local bridge on supplied geometries. Run with one BLAS/OpenMP thread.

python molecule-visualizer/tests/benchmark_materials.py [singlepoints|surface|copper]
Requires ASE and tblite. The slower 'surface' mode uses the ordinary job queue.
"""
import argparse
import json
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from ase.io import read

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / 'local-engine'))
import bridge

EXAMPLES = PROJECT / 'examples'
SYSTEMS = {
    'materials/water.xyz': 'GFN2-xTB',
    'materials/dry-ice.xyz': 'GFN2-xTB',
    'materials/copper.xyz': 'GFN1-xTB',
    'materials/halite.xyz': 'GFN2-xTB',
    'materials/mgo-surface.xyz': 'GFN1-xTB',
    'materials/mgo-water.xyz': 'GFN1-xTB',
    'materials/graphene-epoxide-path.xyz': 'GFN2-xTB',
    'polyethylene-periodic.xyz': 'GFN2-xTB',
    'materials/polyethylene-disordered.xyz': 'GFN2-xTB',
    'materials/silica-glass.xyz': 'GFN1-xTB',
    'materials/liquid-argon.xyz': 'GFN2-xTB',
}


def job_input(frames, mode='evaluate', **settings):
    at = frames[0]
    cell = {'vectors': at.cell.tolist(), 'pbc': at.pbc.tolist()} if at.pbc.any() else None
    return {'symbols': at.get_chemical_symbols(), 'images': [a.positions.tolist() for a in frames],
            'mode': mode, 'charge': 0, 'multiplicity': 1, 'cell': cell, **settings}


def compare_singlepoint(filename, method):
    from tblite.ase import TBLite

    at = read(EXAMPLES / filename, index=0)
    data = bridge.validate(job_input([at]), 'tblite')
    calc = bridge.TBLiteEngine(data, {'method': method}, '.')
    if at.pbc.any():
        energy, force, stress = calc.with_cell(0, at.positions, at.cell.array)
    else:
        energy, force = calc(0, at.positions)
    at.calc = TBLite(method=method, verbosity=0, max_iterations=250, accuracy=1.0)
    de = abs(float(energy - at.get_potential_energy()))
    df = float(np.max(np.abs(force - at.get_forces())))
    ds = float(np.max(np.abs(stress - at.get_stress(voigt=False)))) if at.pbc.any() else None
    if not (de <= 5e-5 and df <= 1e-3 and (ds is None or ds <= 1e-5)):
        raise AssertionError(f'{filename}: energy={de}, force={df}, stress={ds}')
    return dict(file=filename, atoms=len(at), method=method, energyEV=energy,
                fmaxEVPerA=float(np.linalg.norm(force, axis=1).max()),
                deltaEnergyEV=de, deltaForceEVPerA=df, deltaStressEVPerA3=ds)


def run_surface(case):
    if case == 'mgo':
        frames = [read(EXAMPLES / 'materials/mgo-water.xyz')]
        fixed = np.flatnonzero(frames[0].positions[:, 2] < 13).tolist()
        req = job_input(frames, mode='optimize', optimizer='lbfgs', fmax=.04,
                        maxSteps=120, maxMove=.04, fixedAtoms=fixed)
        method = 'GFN1-xTB'
    else:
        frames = read(EXAMPLES / 'materials/graphene-epoxide-path.xyz', ':')
        req = job_input(frames, mode='cineb', optimizer='fire', fmax=.04, maxSteps=100,
                        maxMove=.04, spring=.5, climbAfter=2, endpointMode='relax')
        method = 'GFN2-xTB'

    with tempfile.TemporaryDirectory() as workdir:
        config = dict(engine='tblite', method=method, binary=None, workers=1, threads=1,
                      jobTimeout=1200, evaluationTimeout=180, historyDir=workdir)
        jobs = bridge.Jobs(config)
        try:
            job = jobs.start(bridge.validate(req, 'tblite'))
            while job['status'] in ('queued', 'running', 'stopping'):
                time.sleep(.2)
                job = jobs.get(job['id'])
            if job['status'] != 'completed':
                raise RuntimeError(f"{job['status']}: {job.get('error')}")
            result = job['result']
        finally:
            jobs.close()
    if result['reason'] != 'converged' or result['effectiveFmax'] > req['fmax']:
        raise AssertionError(f"{case}: {result['reason']} ({result['effectiveFmax']} eV/Å)")
    stats = dict(case=case, steps=result['steps'], fmax=result['effectiveFmax'])
    if case == 'mgo':
        movement = np.asarray(result['images'][0])[fixed] - frames[0].positions[fixed]
        stats['fixedMaxDisplacementA'] = float(np.linalg.norm(movement, axis=1).max())
        assert stats['fixedMaxDisplacementA'] < 1e-9
    else:
        energies = np.asarray(result['energies'])
        stats['barrierEV'] = float(energies.max() - energies[0])
        assert abs(stats['barrierEV'] - 2.2371) < .015
    return stats


def copper_scan():
    from ase.calculators.emt import EMT

    conventional_cell = read(EXAMPLES / 'materials/copper.xyz')
    for replication in [1, 2]:
        for lattice in np.arange(35, 44) / 10:
            atoms = conventional_cell.copy()
            atoms.set_cell(np.eye(3) * lattice, scale_atoms=True)
            atoms = atoms.repeat((replication,) * 3)
            data = bridge.validate(job_input([atoms]), 'tblite')
            calc = bridge.TBLiteEngine(data, {'method': 'GFN1-xTB'}, '.')
            energy, _ = calc(0, atoms.positions)
            atoms.calc = EMT()
            yield dict(atoms=len(atoms), latticeA=lattice, tbliteEVPerAtom=energy/len(atoms),
                       emtEVPerAtom=atoms.get_potential_energy()/len(atoms))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('suite', choices=['singlepoints', 'surface', 'copper'], nargs='?', default='singlepoints')
    args = parser.parse_args()
    if args.suite == 'surface':
        for case in ('mgo', 'epoxide'):
            print(json.dumps(run_surface(case)), flush=True)
    elif args.suite == 'copper':
        for row in copper_scan():
            print(json.dumps(row), flush=True)
    else:
        for filename, method in SYSTEMS.items():
            print(json.dumps(compare_singlepoint(filename, method)), flush=True)


if __name__ == '__main__':
    main()
