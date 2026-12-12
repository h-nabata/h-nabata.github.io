"""Exact reuse, adaptive batch contracts and collision-safe FIRE steps."""
import unittest

import numpy as np

from test_engine import b, well


class BatchSurface:
    """Only provide map, just as a batch-only external evaluator would."""
    def __init__(self):
        self.batches = []

    def map(self, items):
        if not items:
            raise AssertionError('empty batch')
        self.batches.append([(index, p.copy()) for index, p in items])
        return [well(index, p) for index, p in items]


def job(mode, xs=(-1., 0., 1.), **settings):
    data = dict(symbols=['He'], images=[[[x, 0., 0.]] for x in xs], mode=mode, maxSteps=4,
                climbAfter=3, maxMove=.04, fmax=.0001, spring=1.)
    return b.validate({**data, **settings}, 'tblite')


class BandEvaluation(unittest.TestCase):
    def test_checkpoint_history_is_bounded_and_independent_of_results(self):
        checkpoints = []
        data = job('cineb', maxSteps=103, climbAfter=102)
        result = b.relax(data, well, lambda event: checkpoints.append(event['bandCheckpoint'])
                         if 'bandCheckpoint' in event else None)
        first = checkpoints[-1]['history'][0]
        self.assertEqual(len(checkpoints[-1]['history']), 100)
        self.assertEqual(first['step'], 3)
        first['energies'][1] = 99.
        first['nodeIds'][1] = 'changed'
        first['diagnostics']['componentFmax']['physical'] = 99.
        first['diagnostics']['endpointPhysicalFmax'][0] = 99.
        for row in (result['history'][3], checkpoints[-2]['history'][1]):
            self.assertEqual(row['energies'][1], 1.)
            self.assertEqual(row['nodeIds'][1], 'node-1')
            self.assertEqual(row['diagnostics']['componentFmax']['physical'], 0.)
            self.assertEqual(row['diagnostics']['endpointPhysicalFmax'], [0., 0.])

    def test_delayed_climb_reuses_only_complete_nodes(self):
        for mode in ('cineb', 'lup'):
            for optimizer in ('fire', 'band-lbfgs'):
                with self.subTest(mode=mode, optimizer=optimizer):
                    batch = BatchSurface()
                    data = job(mode, optimizer=optimizer, endpointMode='relax')
                    result = b.relax(data, batch)
                    self.assertTrue(result['converged'])
                    self.assertEqual(result['steps'], 3)
                    self.assertEqual(result['evaluations'], 3)
                    self.assertEqual(len(batch.batches), 1)
                    self.assertEqual(result['diagnostics']['cacheHits'], 9)
                    self.assertEqual(result['energies'], [0., 1., 0.])

    def test_sub_picometre_change_is_evaluated_and_exactly_stationary_node_is_not(self):
        for mode in ('perpendicular', 'neb'):
            calls = []
            def potential(i, p):
                calls.append(i)
                force = np.array([[0., 0., [0., 1.e-10, 0., 1., 0.][i]]])
                return -float(np.sum(force*p)), force
            result = b.relax(job(mode, (-1., -.5, 0., .5, 1.), maxSteps=1), potential)
            self.assertEqual(calls, [0, 1, 2, 3, 4, 1, 3])
            self.assertEqual(result['diagnostics']['cacheHits'], 3)
            self.assertTrue(0. < result['images'][1][0][2] < 1.e-12)
            self.assertLess(result['energies'][1], 0.)

    def test_midpoints_share_one_batch_ordered_by_new_index_not_interval_rank(self):
        for mode in ('cineb', 'lup'):
            with self.subTest(mode=mode):
                data = job(mode, (-1., -.125, 1.), adaptiveNEB=dict(
                    maxImages=5, maxSpacing=.6, energyGap=10.), climbAfter=0, maxSteps=1)
                batch = BatchSurface()
                checkpoints = []
                result = b.relax(data, batch, lambda p: checkpoints.append(p['bandCheckpoint'])
                                 if 'bandCheckpoint' in p else None)
                self.assertEqual([i for i, _ in batch.batches[1]], [1, 3])
                self.assertEqual([p[0, 0] for _, p in batch.batches[1]], [-.5625, .4375])
                self.assertEqual(result['evaluations'], sum(map(len, batch.batches)))
                self.assertEqual([len(cp['images']) for cp in checkpoints], [3, 5, 5])
                for cp in checkpoints:
                    for i, p in enumerate(cp['images']):
                        energy, force = well(i, np.asarray(p))
                        self.assertEqual(energy, cp['energies'][i])
                        np.testing.assert_array_equal(force, cp['forces'][i])

    def test_invalid_midpoint_cannot_replace_the_last_complete_band(self):
        class Broken(BatchSurface):
            def map(self, items):
                answers = super().map(items)
                if len(self.batches) == 2:
                    answers[-1] = (np.nan, np.zeros((1, 3)))
                return answers
        checkpoints = []
        data = job('cineb', adaptiveNEB=dict(maxImages=5, maxSpacing=.6))
        with self.assertRaisesRegex(ValueError, '追加ノード'):
            b.relax(data, Broken(), lambda p: checkpoints.append(p['bandCheckpoint'])
                    if 'bandCheckpoint' in p else None)
        self.assertEqual(len(checkpoints), 1)
        self.assertEqual(checkpoints[0]['images'], data['images'])
        self.assertEqual(checkpoints[0]['energies'], [0., 1., 0.])


class FireGeometry(unittest.TestCase):
    def test_backtrack_before_evaluating_an_overlap_including_periodic_images(self):
        for mode in ('perpendicular', 'neb', 'cineb'):
            for periodic in (False, True):
                with self.subTest(mode=mode, periodic=periodic):
                    cell = dict(vectors=(2*np.eye(3)).tolist(), pbc=[True]*3) if periodic else None
                    x, fx = (1.875, 64.) if periodic else (.125, -64.)
                    data = job(mode, symbols=['He', 'He'], fixedAtoms=[0], cell=cell,
                               images=[[[0., 0., 0.], [x, y, 0.]] for y in (-1., 0., 1.)],
                               maxSteps=1, climbAfter=0)
                    def potential(i, p):
                        self.assertFalse(b.has_atomic_collision(p, cell))
                        return -fx*p[1, 0], np.array([[0., 0., 0.], [fx, 0., 0.]])
                    result = b.relax(data, potential)
                    self.assertAlmostEqual(abs(result['images'][1][1][0]-x), .02)
                    self.assertEqual(result['evaluations'], 4)
                    self.assertEqual(result['images'][1][0], [0., 0., 0.])
                    np.testing.assert_array_equal(result['optimizerState']['velocity'], 0.)

    def test_duplicate_neighbour_backtracks_before_engine_call(self):
        data = job('cineb', (-.04, 0., .04), maxSteps=1, climbAfter=0)
        result = b.relax(data, lambda i, p: (-64.*p[0, 0], np.array([[64., 0., 0.]])))
        self.assertAlmostEqual(result['images'][1][0][0], -.02)

    def test_exhaustion_keeps_last_complete_checkpoint(self):
        data = job('neb', symbols=['He', 'He'], fixedAtoms=[0],
                   images=[[[0., 0., 0.], [.10001, y, 0.]] for y in (-1., 0., 1.)], maxSteps=1)
        checkpoints = []
        def potential(i, p):
            self.assertFalse(b.has_atomic_collision(p))
            return 64.*p[1, 0], np.array([[0., 0., 0.], [-64., 0., 0.]])
        with self.assertRaisesRegex(ValueError, '原子衝突'):
            b.relax(data, potential, lambda p: checkpoints.append(p['bandCheckpoint'])
                    if 'bandCheckpoint' in p else None)
        self.assertEqual(len(checkpoints), 1)
        self.assertEqual(checkpoints[0]['images'], data['images'])


if __name__ == '__main__':
    unittest.main()
