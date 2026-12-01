"""NH3 inversion on one electronic surface, through independent optimizers."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

os.environ['OMP_NUM_THREADS'] = os.environ['OPENBLAS_NUM_THREADS'] = '1'
import numpy as np
from ase.io import read, write
from ase.units import Bohr, Hartree

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'local-engine'))
import bridge

SEED = ROOT / 'examples/ammonia-inversion-ts-guess.xyz'


def nitrogen_height(positions):
    n, h1, h2, h3 = np.asarray(positions)
    normal = np.cross(h2 - h1, h3 - h1)
    return (n - h1) @ normal / np.linalg.norm(normal)


def run_job(positions, **options):
    raw = dict(symbols=['N', 'H', 'H', 'H'], images=[np.asarray(positions).tolist()],
               fmax=.002, maxSteps=110, **options)
    data = bridge.validate(raw, 'tblite')
    with tempfile.TemporaryDirectory() as directory:
        engine = bridge.TBLiteEngine(data, {'method':'GFN2-xTB'}, directory)
        return bridge.calculate_job(data, engine, directory)


@unittest.skipUnless(all(importlib.util.find_spec(n) for n in ('sella', 'tblite')),
                     'optional Sella and native tblite required')
class AmmoniaInversion(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ts = run_job(read(SEED).positions, mode='ts', vibrations={'nfree':4, 'delta':.001})
        cls.irc = run_job(cls.ts['images'][0], mode='irc', irc={'stepSize':.07})

    def test_internal_umbrella_mode_connects_opposite_pyramids(self):
        ts = self.ts
        self.assertTrue(ts['converged'])
        self.assertLess(abs(nitrogen_height(ts['images'][0])), .001)
        projected = ts['vibrations']['projected']
        self.assertEqual(projected['significantImaginaryCount'], 1)
        self.assertLess(projected['frequenciesCM'][0], -900)
        irc = self.irc
        self.assertTrue(irc['converged'])
        heights = sorted(nitrogen_height(irc['images'][i]) for i in (0, -1))
        np.testing.assert_allclose(heights, [-.36684, .36684], atol=.003)
        for i in (0, -1):
            barrier = (ts['energies'][0] - irc['energies'][i]) * bridge.KJ_MOL_PER_EV
            # Regression for this specific Hamiltonian, not an experimental value.
            self.assertAlmostEqual(barrier, 25.565, delta=.1)
            end = run_job(irc['images'][i], mode='vibrations')
            self.assertEqual(end['vibrations']['projected']['significantImaginaryCount'], 0)

    @unittest.skipUnless(importlib.util.find_spec('geometric'), 'optional geomeTRIC required')
    def test_independent_geometric_dlc_saddle(self):
        from geometric.ase_engine import EngineASE
        from geometric.molecule import Molecule
        from geometric.optimize import run_optimizer
        from tblite.ase import TBLite

        with tempfile.TemporaryDirectory() as directory:
            seed = Path(directory) / 'ammonia.xyz'
            seed.write_bytes(SEED.read_bytes())
            engine = EngineASE(Molecule(str(seed)), TBLite(method='GFN2-xTB', accuracy=.01, verbosity=0))
            ref = run_optimizer(input=str(seed), customengine=engine, transition=True,
                                coordsys='dlc', converge=['set','GAU_TIGHT'], maxiter=80)
        self.assertAlmostEqual(self.ts['energies'][0], ref.qm_energies[-1] * Hartree, delta=1e-5)
        positions = np.asarray(self.ts['images'][0])
        np.testing.assert_allclose(np.linalg.norm(positions[1:] - positions[0], axis=1),
                                   np.linalg.norm(ref.xyzs[-1][1:] - ref.xyzs[-1][0], axis=1), atol=.0002)
        self.assertLess(abs(nitrogen_height(ref.xyzs[-1])), .001)

    @unittest.skipUnless(importlib.util.find_spec('pysisyphus'), 'optional pysisyphus required')
    def test_independent_euler_predictor_corrector_endpoints(self):
        # pysisyphus writes logs and trajectories to its working directory.
        # Run its normal CLI in a private directory, including its own FD Hessian.
        import h5py
        atoms = read(SEED)
        atoms.positions = self.ts['images'][0]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write(root / 'ts.xyz', atoms, format='xyz')
            # EulerPC limits path length in unweighted coordinates (bohr).
            request = {'geom':{'fn':'ts.xyz'}, 'calc':{'type':'tblite', 'gfn':2, 'acc':.01},
                       'irc':{'type':'eulerpc', 'step_length':.07/Bohr,
                              'max_cycles':75, 'rms_grad_thresh':1e-5}}
            (root / 'input.yaml').write_text(json.dumps(request))
            completed = subprocess.run([sys.executable, '-m', 'pysisyphus.run', 'input.yaml'],
                                       cwd=root, capture_output=True, text=True, timeout=180)
            self.assertEqual(completed.returncode, 0, completed.stderr[-2500:])
            with h5py.File(root / 'finished_irc_data.h5') as reference:
                ends = reference['coords'][[0,len(reference['coords'])-1]].reshape(2,4,3) * Bohr
                energies = reference['energies'][[0,len(reference['energies'])-1]] * Hartree
        heights = sorted(nitrogen_height(p) for p in ends)
        mine = sorted(nitrogen_height(self.irc['images'][i]) for i in (0, -1))
        np.testing.assert_allclose(heights, mine, atol=.003)
        np.testing.assert_allclose(energies, [self.irc['energies'][i] for i in (0,-1)], atol=.0001)
