"""Physical regression systems for projected fixed-cell paths."""
import unittest

import numpy as np

from test_engine import b


class FixedSurfacePath(unittest.TestCase):
    cell = dict(vectors=[[10., 0., 0.], [2., 8., 0.], [0., 0., 12.]], pbc=[True]*3)

    def request(self, mode, **changes):
        images = [[[1., 5., 2.], [x, .12*np.sin(np.pi*(x+1)/2), 3.]] for x in (-1., -.60, .15, .55, 1.)]
        return dict(mode=mode, symbols=['He', 'He'], cell=self.cell, images=images, fixedAtoms=[0],
                    spring=1., fmax=.001, maxSteps=800, climbAfter=2, maxMove=.04, **changes)

    @staticmethod
    def surface(i, p):
        # Constrained support would move under a reaction force. The mobile
        # adsorbate sees a 1 eV central barrier independent of that force.
        x, y, z = p[1]
        return (x*x-1)**2 + y*y + (z-3)**2 + 2*p[0, 2], np.array(
            [[0., 0., -2.], [-4*x*(x*x-1), -2*y, -2*(z-3)]])

    def test_fixed_substrate_and_chemical_force_remain_distinguishable(self):
        for mode in ('perpendicular', 'neb', 'cineb', 'lup'):
            for optimizer in (['fire'] if mode == 'perpendicular' else
                              ['fire','band-lbfgs'] if mode != 'lup' else ['fire','lbfgs','band-lbfgs']):
                with self.subTest(mode=mode, optimizer=optimizer):
                    req = self.request(mode, optimizer=optimizer)
                    if mode in ('cineb','lup'):
                        req.update(endpointMode='relax', adaptiveNEB={'maxImages':6, 'maxSpacing':.35, 'interval':5})
                    data = b.validate(req, 'tblite')
                    result = b.relax(data, self.surface)
                    self.assertTrue(result['converged'], result['diagnostics'])
                    coords = np.array(result['images'])
                    np.testing.assert_array_equal(coords[:,0], np.broadcast_to(req['images'][0][0], coords[:,0].shape))
                    np.testing.assert_allclose(np.asarray(result['forces'])[:,0,2], -2.)
                    np.testing.assert_allclose(np.asarray(result['forceComponents']['effective'])[:,0], 0.)
                    if mode in ('cineb', 'lup'):
                        self.assertEqual(len(coords), 6)
                        peak = result['climbingImage']
                        self.assertAlmostEqual(result['energies'][peak]-result['energies'][0], 1., places=5)
                        self.assertGreater(result['diagnostics']['climbingPhysicalFmax'], 1.)
                        self.assertLessEqual(result['diagnostics']['climbingAllowedFmax'], req['fmax'])

    def test_disagreeing_fixed_anchors_rejected_and_roundoff_normalized(self):
        req = self.request('neb')
        req['images'][1][0][0] += 1e-10
        checked = b.validate(req, 'tblite')
        self.assertEqual(checked['images'][1][0], req['images'][0][0])
        req['images'][1][0][0] += .001
        with self.assertRaisesRegex(ValueError, '全ノード'):
            b.validate(req, 'tblite')

    def test_evaluate_three_identical_geometries_needs_no_tangent(self):
        req = self.request('neb')
        checked = b.validate(dict(mode='evaluate', symbols=req['symbols'], images=[req['images'][0]]*3), 'tblite')
        result = b.relax(checked, self.surface)
        self.assertEqual(result['reason'], 'evaluated')
        self.assertEqual(len(result['energies']), 3)

    def test_projected_forces_match_ase_improved_tangent(self):
        from ase import Atoms
        from ase.calculators.singlepoint import SinglePointCalculator
        from ase.constraints import FixAtoms
        from ase.mep import NEB

        for climb in (False, True):
            data = b.validate(self.request('cineb' if climb else 'neb'), 'tblite')
            coords = np.asarray(data['images'])
            chain = []
            values, forces = [], []
            for i, p in enumerate(coords):
                e, f = self.surface(i, p)
                atoms = Atoms('He2', positions=p, cell=self.cell['vectors'], pbc=True)
                atoms.set_constraint(FixAtoms(indices=[0]))
                atoms.calc = SinglePointCalculator(atoms, energy=e, forces=f)
                chain.append(atoms)
                values.append(e)
                forces.append(atoms.get_forces())
            reference = NEB(chain, k=data['spring'], method='improvedtangent', climb=climb).get_forces()
            expected_peak = int(np.argmax(values[1:-1])) + 1 if climb else None
            effective, _ = b.band_forces(coords, values, np.asarray(forces), data['mode'],
                                         data['spring'], expected_peak)
            np.testing.assert_allclose(effective[1:-1].reshape(-1,3), reference, rtol=0, atol=1e-12)

    def test_plain_string_equal_arclength_without_climbing_matches_exact_images(self):
        # Six equidistant images have no node at the saddle. The ordinary
        # string can converge with nonzero tangential physical force there.
        x = np.array([-1., -.8, -.25, .10, .5, 1.])
        images = np.zeros((len(x), 1, 3))
        images[:,0,0] = x
        images[1:-1,0,1] = .10
        def well(i, p):
            x,y,z = p[0]
            return (x*x-1)**2+y*y+z*z,np.array([[-4*x*(x*x-1),-2*y,-2*z]])
        params = dict(mode='lup', symbols=['He'], images=images.tolist(), fmax=.0005, maxSteps=600,
                      endpointMode='fixed', lup={'climbing':False, 'redistributeEvery':3,
                                                 'redistributionTolerance':.0001})
        data = b.validate(params,'tblite')
        result = b.relax(data, well)
        self.assertTrue(result['converged'])
        self.assertEqual(result['pathMethod'], 'string')
        self.assertTrue(all(entry['climbingImage'] is None for entry in result['history']))
        self.assertIsNone(result['climbingImage'])
        np.testing.assert_allclose(np.asarray(result['images'])[:,0,0], np.linspace(-1,1,6), atol=.0002)
        self.assertAlmostEqual(max(result['energies']), (1-.2**2)**2, places=3)
        self.assertGreater(result['diagnostics']['physicalFmax'], .5)
        self.assertTrue(b.validate({**params, 'maxSteps':1},'tblite'))
        with self.assertRaises(ValueError):
            b.validate({**params, 'lup':{'climbing':'false'}},'tblite')
        short = b.relax({**data,'maxSteps':3}, well)
        continued = b.relax({**data, 'images':short['images'], '_optimizerResume':short['optimizerState']}, well)
        np.testing.assert_allclose(continued['images'], result['images'], atol=1e-13, rtol=0)
        with self.assertRaisesRegex(ValueError, '登坂設定'):
            b.relax({**data, 'lup':{}, '_optimizerResume':short['optimizerState']}, well)

    def test_copper_adatom_emt_barrier_against_independent_ase_neb(self):
        from pathlib import Path
        from ase.calculators.emt import EMT
        from ase.constraints import FixAtoms
        from ase.io import read
        from ase.mep import NEB
        from ase.optimize import BFGS

        fixture = Path(__file__).resolve().parents[1] / 'examples/materials/copper-adatom-path.xyz'
        frames = read(fixture, index=':')
        frozen = list(range(8))
        raw = [a.positions.tolist() for a in frames]
        for a in frames:
            a.calc = EMT()
            a.set_constraint(FixAtoms(indices=frozen))
        reference = NEB(frames, method='improvedtangent', k=1., climb=True)
        self.assertTrue(BFGS(reference, logfile=None).run(fmax=.001, steps=400))
        reference_barrier = max(a.get_potential_energy() for a in frames)-frames[0].get_potential_energy()
        self.assertAlmostEqual(reference_barrier, .43237, places=4)

        def energy_forces(i, p):
            frames[i].positions = p
            return frames[i].get_potential_energy(), frames[i].get_forces(apply_constraint=False)

        for mode in ('cineb','lup'):
            data = b.validate(dict(mode=mode, symbols=frames[0].get_chemical_symbols(), images=raw,
                             cell=dict(vectors=frames[0].cell.tolist(),pbc=frames[0].pbc.tolist()),
                             endpointMode='fixed', fixedAtoms=frozen, maxSteps=400, climbAfter=3,
                             spring=1., maxMove=.03, fmax=.001), 'llmlip')
            result = b.relax(data, energy_forces)
            self.assertTrue(result['converged'])
            self.assertAlmostEqual(max(result['energies'])-result['energies'][0], reference_barrier, places=6)
            peak = result['climbingImage']
            self.assertGreater(result['diagnostics']['climbingPhysicalFmax'], .1)
            self.assertLess(result['diagnostics']['climbingAllowedFmax'], .001)
            np.testing.assert_array_equal(np.asarray(result['images'])[peak, frozen], np.asarray(raw)[0, frozen])
