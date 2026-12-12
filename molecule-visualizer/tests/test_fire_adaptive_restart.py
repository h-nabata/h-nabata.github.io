"""Regression tests for single-structure FIRE and resumable adaptive bands."""
import json
import unittest

import numpy as np

from test_engine import b
from test_adaptive_neb import band, well


def single(mode, distance, periodic=False):
    cell = dict(pbc=[True]*3, vectors=(2*np.eye(3)).tolist()) if periodic else None
    x = 2.-distance if periodic else distance
    settings = dict(charge=0, multiplicity=1, maxMove=.04, maxSteps=1, fmax=.001)
    req = dict(mode=mode, symbols=['He','He'], images=[[[0.,0.,0.],[x,0.,0.]]],
               fixedAtoms=[0], cell=cell, **settings)
    if mode == 'afir':
        req['atomIds'] = ['a','b']
        req['afir'] = dict(schema='molecule-afir/1', **settings,
            fragments=[dict(id=id_, label=id_, atomIds=[id_]) for id_ in req['atomIds']],
            pairs=[dict(a='a', b='b', mode='attract', gamma=1.)])
    return b.validate(req, 'tblite')


class SingleFire(unittest.TestCase):
    def run_case(self, data, calls, checkpoints):
        fx = 64. if data['cell'] else -64.

        def potential(index, positions):
            self.assertFalse(b.has_atomic_collision(positions, data['cell']))
            calls.append(positions.copy())
            return -fx*positions[1,0], np.array([[0.,0.,0.],[fx,0.,0.]])

        return b.calculate_job(data, potential, None,
            lambda event: checkpoints.append(event['checkpoint']) if 'checkpoint' in event else None)

    def test_overlap_is_cut_back_before_evaluation(self):
        for mode in ('optimize','afir'):
            for periodic in (False, True):
                with self.subTest(mode=mode, periodic=periodic):
                    data = single(mode, .125, periodic)
                    calls, saved = [], []
                    result = self.run_case(data, calls, saved)
                    self.assertEqual((len(calls), len(saved), result['evaluations']), (2,2,2))
                    self.assertFalse(result['converged'])
                    self.assertAlmostEqual(abs(calls[1][1,0]-calls[0][1,0]), .02)
                    np.testing.assert_array_equal(calls[1][0], calls[0][0])
                    np.testing.assert_array_equal(calls[1], result['images'][-1])
                    np.testing.assert_array_equal(saved[-1]['optimizerState']['velocity'], 0.)
                    self.assertEqual(result['optimizerState']['positive'], 0)
                    if mode == 'afir':
                        np.testing.assert_allclose(result['biasedEnergies'],
                            np.array(result['energies'])+result['biasEnergies'])
                        self.assertEqual(result['validation'], 'biased-trajectory-not-ts')

    def test_no_valid_step_retains_the_last_complete_structure(self):
        for mode in ('optimize','afir'):
            with self.subTest(mode=mode):
                data = single(mode, .10001)
                calls, saved = [], []
                with self.assertRaisesRegex(ValueError, '原子衝突'):
                    self.run_case(data, calls, saved)
                self.assertEqual((len(calls),len(saved)), (1,1))
                self.assertEqual(saved[-1]['positions'], data['images'][0])


class AdaptiveRestart(unittest.TestCase):
    def test_deferred_insertion_matches_uninterrupted_path(self):
        for mode, optimizers in [('cineb', ('fire','band-lbfgs')),
                                 ('lup', ('fire','lbfgs','band-lbfgs'))]:
            for optimizer in optimizers:
                with self.subTest(mode=mode, optimizer=optimizer):
                    data = b.validate(dict(band(), mode=mode, optimizer=optimizer, maxSteps=6,
                                           symbols=['He'], climbAfter=1), 'tblite')
                    full = b.relax(data, well)
                    first = b.relax(dict(data,maxSteps=5), well)
                    self.assertEqual(len(first['images']), 5)
                    self.assertTrue(first['optimizerState']['insertionPending'])
                    state = json.loads(json.dumps(first['optimizerState']))
                    resumed = b.relax(dict(data, maxSteps=1, images=first['images'],
                                           nodeIds=first['nodeIds'], _optimizerResume=state), well)
                    self.assertEqual(len(resumed['images']), 9)
                    self.assertEqual(resumed['insertions'], full['insertions'])
                    self.assertEqual(resumed['nodeIds'], full['nodeIds'])
                    np.testing.assert_allclose(resumed['images'], full['images'], rtol=0, atol=1e-13)
                    np.testing.assert_allclose(resumed['energies'], full['energies'], rtol=0, atol=1e-13)

    def test_checkpoint_after_insertion_is_not_refined_twice(self):
        data = b.validate(dict(band(), symbols=['He'], maxSteps=2, climbAfter=0), 'tblite')
        saved = []
        full = b.relax(data, well, lambda event: saved.append(event['bandCheckpoint'])
            if 'optimizerState' in event.get('bandCheckpoint', {}) else None)
        first = saved[0]
        self.assertEqual(len(first['images']), 5)
        self.assertNotIn('insertionPending', first['optimizerState'])
        resumed = b.relax(dict(data, images=first['images'], nodeIds=first['nodeIds'],
                               _optimizerResume=first['optimizerState']), well)
        self.assertEqual(resumed['insertions'], full['insertions'])
        np.testing.assert_allclose(resumed['images'], full['images'], rtol=0, atol=1e-13)
