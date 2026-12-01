"""Coupled browser-geometry/solver regression on an analytic periodic corrugation."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

import numpy as np
from test_engine import b as bridge


cell = np.array([[8., 0., 0.], [2., 7., 0.], [0., 0., 16.]])
inverse = np.linalg.inv(cell)
origin = np.array([[.31, .40, 3/16], [.63, .80, 5/16], [.875, .23, 6/16]])
frequencies = np.array([[1., 1.], [1., 1.], [4., 1.]])
coefficients = np.array([[2., 2.], [2., 2.], [.32, 1.5]])


def periodic_potential(image, xyz):
    fractional = xyz @ inverse
    offset = fractional - origin
    angles = 2 * np.pi * frequencies * offset[:, :2]
    terms = coefficients * (1 - np.cos(angles))
    gradients = np.zeros_like(offset)
    gradients[:, :2] = 2 * np.pi * frequencies * coefficients * np.sin(angles)
    gradients[:, 2] = 4 * 16**2 * offset[:, 2]
    # Change the barrier for each successive adsorption site without breaking periodicity.
    phase = 2 * np.pi * (fractional[2, 0] - 1)
    corrugation = -.45 * np.cos(phase)
    gradients[2, 0] = gradients[2, 0] * (1 + corrugation) + terms[2, 0] * .45 * 2 * np.pi * np.sin(phase)
    energy = terms.sum() + terms[2, 0] * corrugation + 2 * 16**2 * np.sum(offset[:, 2]**2)
    return energy, -gradients @ inverse.T


def initial_images():
    images = []
    for t in np.linspace(0, 1, 9):
        q = origin.copy()
        q[2] += [.25*t + .0025, .005*np.sin(t*np.pi), (.05 + .09*np.sin(t*np.pi))/16]
        images.append(q @ cell)
    return np.array(images)


class PeriodicWinding(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "Node is required for browser geometry integration")
    def test_wrapped_images_recover_short_hop_through_both_climbing_solvers(self):
        continuous = initial_images()
        wrapped = continuous.copy()
        wrapped[4:, 2] -= cell[0]
        box = dict(vectors=cell.tolist(), pbc=[True,True,False])
        # Use the shipped browser operation. This test potential does not call a
        # learned or semiempirical calculator and the normal axis is unbounded.
        script = """
          const fs = require('node:fs'), vm = require('node:vm');
          const browser = vm.createContext({window: {MoleculeVisualizer: {IO: {}, Model: {}}}});
          for (const file of ['periodic.js', 'path-refinement.js'])
            vm.runInContext(fs.readFileSync(file, 'utf8'), browser, {filename: file});
          const {images, cell} = JSON.parse(fs.readFileSync(0, 'utf8'));
          const result = browser.window.MoleculeVisualizer.PathRefinement.unwrapImages(images, cell);
          process.stdout.write(JSON.stringify(result));
        """
        raw = subprocess.check_output(['node', '-e', script], cwd=Path(__file__).resolve().parents[1],
                                      input=json.dumps(dict(images=wrapped.tolist(), cell=box)).encode())
        restored = json.loads(raw)
        np.testing.assert_allclose(restored, continuous, atol=2e-14, rtol=0)
        for mode in ('cineb', 'lup'):
            for images, expected in ((wrapped.tolist(), .928), (restored, .352)):
                with self.subTest(mode=mode, expected=expected):
                    data = bridge.validate(dict(mode=mode, symbols=['Si','Si','He'], images=images,
                            cell=box, maxSteps=2400, fmax=.0005, maxMove=.03, spring=1.,
                            climbAfter=4, endpointMode='relax'), 'llmlip')
                    result = bridge.relax(data, periodic_potential)
                    self.assertTrue(result['converged'])
                    energies = np.array(result['energies'])
                    self.assertAlmostEqual(energies.max()-energies[[0,-1]].min(), expected, places=5)
