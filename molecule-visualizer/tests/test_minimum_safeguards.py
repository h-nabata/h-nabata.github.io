"""Analytic minima, flat gradients, staged switching and exact restarts."""
import json
import unittest

import numpy as np

from test_engine import b


def minimum(method, **options):
    return b.validate(dict(symbols=['He'], images=[[[1., 0., 0.]]],
                           mode='optimize', optimizer=method, maxMove=.04,
                           fmax=1e-5, maxSteps=100) | options, 'tblite')


def harmonic(index, p):
    return .5 * np.sum(p*p), -p


def linear(index, p):
    return p[0, 0], np.array([[-1., 0., 0.]])


class MinimumSafeguards(unittest.TestCase):
    def test_decreasing_force_does_not_trigger_periodic_stalls(self):
        for window in (5, 15):
            with self.subTest(window=window):
                data = minimum('staged', stagedOptimization={'switchForce':.3, 'stallSteps':window})
                result = b.calculate_job(data, harmonic, None)
                self.assertTrue(result['converged'])
                self.assertLess(result['evaluations'], 40)
                self.assertEqual([s['method'] for s in result['optimizationStages']], ['fire', 'lbfgs'])
                self.assertEqual(result['optimizationStages'][1]['reason'], 'switch_force')
                self.assertEqual(result['optimizationStages'][1]['maxMove'], data['maxMove'])

    def test_true_stall_and_resume_on_the_last_sample_of_the_longest_window(self):
        data = minimum('staged', maxSteps=102, stagedOptimization={'switchForce':.3, 'stallSteps':100})
        whole = b.calculate_job(data, linear, None)
        self.assertEqual(whole['optimizationStages'][-1],
                         dict(method='fire', step=100, reason='stall', maxMove=.02))
        first = b.calculate_job({**data, 'maxSteps':100}, linear, None)
        second = b.calculate_job({**data, 'images':first['images'], 'maxSteps':2,
                                  '_optimizerResume':first['optimizerState']}, linear, None)
        self.assertEqual(second['optimizationStages'], whole['optimizationStages'])
        self.assertEqual(second['images'], whole['images'])
        self.assertEqual(second['reason'], 'step_limit')

    def test_minimizers_skip_zero_curvature_without_fabricating_convergence(self):
        for method in ('bfgs', 'lbfgs', 'staged', 'precon-lbfgs'):
            with self.subTest(method=method), np.errstate(invalid='raise', divide='raise'):
                data = minimum(method, maxSteps=12)
                if method == 'staged':
                    data['stagedOptimization'] = {'switchForce':1.1, 'stallSteps':5}
                result = b.calculate_job(data, linear, None)
                self.assertFalse(result['converged'])
                self.assertEqual(result['reason'], 'step_limit')
                self.assertEqual(result['effectiveFmax'], 1.)
                self.assertTrue(np.all(np.diff(result['trajectory']['energies']) < 0))
                json.dumps(result['optimizerState'], allow_nan=False)

    def test_minimization_avoids_uphill_steps_to_the_double_well_maximum(self):
        def double_well(index, p):
            x = p[0, 0]
            return (x*x-4)**2, np.array([[-4*x*(x*x-4), 0., 0.]])

        for method in ('lbfgs', 'bfgs'):
            with self.subTest(method=method):
                result = b.calculate_job(minimum(method), double_well, None)
                self.assertTrue(result['converged'])
                self.assertAlmostEqual(result['images'][0][0][0], 2., places=5)
                self.assertAlmostEqual(result['energies'][0], 0., places=8)

    def test_constrained_lbfgs_resumes_from_flat_segment_and_uses_curvature_again(self):
        def spring(index, p):
            # A continuous force, constant between 0.2 and 0.99 Å.
            x = p[0, 0]
            if x < .2:
                energy, gradient = 2.5*x*x, 5*x
            else:
                dx = max(0., x-.99)
                energy, gradient = x-.1+5*dx*dx, 1+10*dx
            return energy, np.array([[-gradient, 0., 0.]])

        data = minimum('lbfgs', fixedComponents=[dict(atom=0, axes=[False, True, True])])
        whole = b.calculate_job(data, spring, None)
        first = b.calculate_job({**data, 'maxSteps':5}, spring, None)
        second = b.calculate_job({**data, 'images':first['images'],
                                  '_optimizerResume':first['optimizerState']}, spring, None)
        self.assertTrue(whole['converged'] and second['converged'])
        self.assertEqual(whole['trajectory']['images'][5:], second['trajectory']['images'])
        self.assertAlmostEqual(second['images'][0][0][0], 0., places=5)
        self.assertLessEqual(np.abs(np.diff(whole['trajectory']['images'], axis=0)).max(), .04+1e-12)
