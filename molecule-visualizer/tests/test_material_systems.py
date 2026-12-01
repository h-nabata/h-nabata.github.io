"""Local-geometry, independent derivative, and liquid-reference checks for benchmark fixtures."""
import importlib.util
import unittest

import numpy as np
from ase.calculators.lj import LennardJones
from ase.io import read
from ase.neighborlist import neighbor_list

from benchmark_materials import EXAMPLES, SYSTEMS, bridge, job_input


class MaterialsFixtures(unittest.TestCase):
    def test_all_structures_enter_validated_bridge(self):
        for name in SYSTEMS:
            with self.subTest(name=name):
                frames = read(EXAMPLES / name, ':')
                data = bridge.validate(job_input(frames), 'tblite')
                self.assertEqual(len(data['images']), len(frames))
                self.assertEqual(data['symbols'], frames[0].get_chemical_symbols())
                if data['cell'] is not None:
                    self.assertEqual(data['cell']['pbc'], [True] * 3)

    def test_glass_coordination_and_disordered_polymer_chain_connectivity(self):
        glass = read(EXAMPLES / 'materials/silica-glass.xyz')
        i = neighbor_list('i', glass, {('Si', 'O'): 2.05})
        counts = np.bincount(i, minlength=len(glass))
        for name, expected in [('Si', 4), ('O', 2)]:
            fraction = (counts[glass.symbols == name] == expected).mean()
            self.assertGreater(fraction, .85)
        pe = read(EXAMPLES / 'materials/polyethylene-disordered.xyz')
        i, j = neighbor_list('ij', pe, {('C', 'C'): 1.85, ('C', 'H'): 1.30})
        counts = np.bincount(i, minlength=len(pe))
        np.testing.assert_array_equal(counts[pe.symbols == 'C'], 4)
        np.testing.assert_array_equal(counts[pe.symbols == 'H'], 1)
        from scipy.sparse import coo_matrix
        from scipy.sparse.csgraph import connected_components
        n, labels = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(pe), len(pe))),
                                         directed=False)
        self.assertEqual(n, 3)
        np.testing.assert_array_equal(np.bincount(labels[pe.symbols == 'C']), [28] * 3)

    def test_argon_energy_crosses_two_implementations(self):
        at = read(EXAMPLES / 'materials/liquid-argon.xyz')
        at.calc = LennardJones(sigma=3.405, epsilon=.01032, rc=8.5125, smooth=False)
        # Independent LAMMPS lj/cut, pair_modify shift yes, same snapshot.
        self.assertAlmostEqual(at.get_potential_energy(), -5.0464278, places=6)

    @unittest.skipUnless(importlib.util.find_spec('tblite'), 'needs native tblite')
    def test_tblite_force_and_stress_equal_energy_derivatives(self):
        water = read(EXAMPLES / 'materials/water.xyz')
        calc = bridge.TBLiteEngine(bridge.validate(job_input([water]), 'tblite'), {'method':'GFN2-xTB'}, '.')
        p = water.positions
        h = 5e-4
        delta = np.zeros_like(p)
        delta[1, 1] = h
        _, force = calc(0, p)
        self.assertAlmostEqual(force[1, 1], (calc(1, p - delta)[0] - calc(2, p + delta)[0]) / (2*h),
                               delta=8e-4)
        salt = read(EXAMPLES / 'materials/halite.xyz')
        salt.positions[0] += [.08, .07, -.03]
        calc = bridge.TBLiteEngine(bridge.validate(job_input([salt]), 'tblite'), {'method':'GFN2-xTB'}, '.')
        _, _, stress = calc.with_cell(0, salt.positions, salt.cell.array)
        volume = salt.get_volume()
        for n, (row, col) in enumerate([(0, 0), (1, 2)]):
            with self.subTest(row=row, col=col):
                deformation = np.zeros((3, 3))
                deformation[row, col] = h
                energies = []
                for k, scale in enumerate([-1, 1]):
                    strain = np.eye(3) + scale * deformation
                    e, _, _ = calc.with_cell(1+2*n+k, salt.positions @ strain, salt.cell.array @ strain)
                    energies.append(e)
                stress_fd = (energies[1] - energies[0]) / (2*h*volume)
                self.assertAlmostEqual(stress[row, col], stress_fd, delta=1e-4)
