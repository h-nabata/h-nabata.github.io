"""CI moves, transverse quasi-Newton memory and exact continuation on model surfaces."""
import json
import unittest

import numpy as np

from test_engine import b, well
from test_lup import curved_well, path


class ClimbingUpdates(unittest.TestCase):
    def test_stricter_peak_target_and_persistent_state(self):
        for mode in ('cineb','lup'):
            raw = dict(mode=mode, symbols=['He'], images=[[[-1.,0.,0.]], [[.004,0.,0.]], [[1.,0.,0.]]],
                       climbAfter=0, maxSteps=150, fmax=.05, maxMove=.03, spring=1.)
            default = b.relax(b.validate(raw,'tblite'), well)
            self.assertTrue(default['converged'])
            self.assertEqual(default['steps'], 0)
            self.assertGreater(default['diagnostics']['climbingPhysicalFmax'], .001)
            data = b.validate(dict(raw, ciFmax=.001), 'tblite')
            strict = b.relax(data, well)
            self.assertTrue(strict['converged'])
            self.assertLessEqual(strict['diagnostics']['climbingPhysicalFmax'], .001)
            self.assertLess(abs(strict['images'][1][0][0]), .00026)
            first = b.relax(dict(data, maxSteps=1), well)
            self.assertFalse(first['converged'])
            self.assertEqual(first['ciFmax'], .001)
            restart = dict(data, images=first['images'], _optimizerResume=first['optimizerState'])
            np.testing.assert_array_equal(b.relax(restart, well)['images'], strict['images'])
            with self.assertRaisesRegex(ValueError, '閾値'):
                b.relax(dict(restart,ciFmax=.002),well)
            for value in (False, None, -1, 0, .06, float('nan')):
                with self.assertRaises(ValueError):
                    b.validate(dict(raw, ciFmax=value), 'tblite')
        for kwargs in (dict(mode='lup',lup={'climbing':False}),dict(mode='neb')):
            with self.assertRaisesRegex(ValueError, '登坂ノード'):
                b.validate(dict(raw,ciFmax=.001,**kwargs), 'tblite')

    def test_near_flat_extremum_uses_the_energy_ratio(self):
        # Unequal lengths and perpendicular segments distinguish both weights
        # from the fallback to a sum of unit vectors on an exactly flat trio.
        images = np.array([[[0., 0., 0.]], [[2., 0., 0.]], [[2., 3., 0.]]])
        expected = np.array([[2., 6., 0.]]) / np.sqrt(40.)
        for scale in (1., 1e-18, 1e6):
            energies = np.array([0., 2., 1.]) * scale
            np.testing.assert_allclose(b.tangent(images, energies, 1), expected, atol=1e-14)
            np.testing.assert_allclose(b.tangent(images[::-1], energies[::-1], 1), -expected, atol=1e-14)
        np.testing.assert_allclose(b.tangent(images, [1.]*3, 1), [[2**-.5, 2**-.5, 0.]])

    def test_low_force_node_reactivates_when_its_neighbor_changes(self):
        # A low but nonzero transverse force. The CI moves to the right,
        # creating spring imbalance at *both* currently stationary neighbors.
        calls, bands = [], []
        def surface(i, p):
            calls.append(i)
            force = [-.4, 0., 0.] if i == 2 else [0., .00005, 0.]
            return 2. - abs(i-2) - np.dot(p[0]-[i, 0., 0.], force), np.array([force])
        data = dict(images=[[[float(i), 0., 0.]] for i in range(5)], mode='cineb',
                    spring=1., fmax=.0001, maxMove=.03, climbAfter=0, maxSteps=2)
        b.relax(data, surface, lambda p: bands.append(p['bandCheckpoint']) if 'bandCheckpoint' in p else None)
        self.assertEqual(calls, [0, 1, 2, 3, 4, 2, 1, 2, 3])
        self.assertAlmostEqual(bands[0]['imageFmax'][1], .00005)
        self.assertGreater(bands[1]['imageFmax'][1], data['fmax'])
        self.assertEqual(bands[0]['images'][1], bands[1]['images'][1])
        self.assertGreater(bands[2]['images'][1][0][0], bands[1]['images'][1][0][0])
        self.assertAlmostEqual(bands[1]['images'][2][0][0], 2. + .05**2 * .4)
        self.assertAlmostEqual(bands[1]['optimizerState']['dt'], .05)

    def test_string_slides_even_when_local_updates_are_held(self):
        data = dict(images=[[[x,0.,0.]] for x in (-1.,-.7,0.,.7,1.)], mode='lup',
                    spring=1., fmax=.001, maxMove=.03, climbAfter=0, maxSteps=1,
                    lup={'redistributeEvery':1})
        def surface(i, p):
            return 1. - p[0,0]**2, np.array([[2*p[0,0], .0001, 0.]])
        r = b.relax(data, surface)
        self.assertFalse(r['converged'])
        self.assertEqual(r['climbingImage'], 2)
        self.assertGreater(r['images'][1][0][0], -.7)
        self.assertLess(r['images'][3][0][0], .7)
        self.assertLessEqual(b.force_max(np.asarray(r['images'])-data['images']), .03+1e-12)
        self.assertGreater(r['diagnostics']['redistributionResidual'], .001)
        self.assertEqual(r['evaluations'], 8)
        self.assertTrue(all(str(i) not in r['optimizerState']['lupStates'] for i in (1, 3)))

    def test_transported_pairs_preserve_positive_curvature_only(self):
        # Pair 1 loses its positive curvature under projection. Pair 2 keeps
        # a valid transverse secant but must have its reciprocal updated.
        x = np.zeros((4,1,3))
        f = np.zeros_like(x)
        f[1,0,1] = 1.
        t = np.zeros_like(x)
        t[1:3,0,0] = 1.
        state = {1:{'pairs':[(np.array([2.,1.,0.]), np.array([2.,-1.,0.]), 1./3),
                             (np.array([1.,2.,0.]), np.array([1.,3.,0.]), 1./7)]}}
        direction = b.lup_lbfgs_direction(x, f, t, 2, state)
        self.assertEqual(len(state[1]['pairs']), 1)
        s, y, rho = state[1]['pairs'][0]
        self.assertAlmostEqual(rho, 1./6)
        self.assertEqual(s[0], 0.)
        self.assertEqual(y[0], 0.)
        np.testing.assert_allclose(direction[1], [[0., 2./3, 0.]], atol=1e-14)

    def test_resume_matches_the_uninterrupted_band_after_redistribution(self):
        for mode, optimizer in [('cineb','fire'), ('lup','lbfgs'), ('lup','fire')]:
            with self.subTest(mode=mode, optimizer=optimizer):
                data = dict(path(optimizer, curved=True), mode=mode, maxSteps=30, fmax=1e-5)
                full = b.relax(data, curved_well)
                partial = b.relax(dict(data, maxSteps=25), curved_well)
                state = json.loads(json.dumps(partial['optimizerState'], allow_nan=False))
                if optimizer == 'lbfgs':
                    self.assertGreater(state['redistributions'], 0)
                    self.assertTrue(any(s['pairs'] for s in state['lupStates'].values()))
                resumed = b.relax(dict(data, images=partial['images'], maxSteps=5,
                                       _optimizerResume=state), curved_well)
                self.assertEqual(full['nodeIds'], resumed['nodeIds'])
                self.assertEqual(full['climbingImage'], resumed['climbingImage'])
                np.testing.assert_allclose(resumed['images'], full['images'], rtol=0, atol=1e-13)
                np.testing.assert_allclose(resumed['energies'], full['energies'], rtol=0, atol=1e-13)


if __name__ == '__main__':
    unittest.main()
