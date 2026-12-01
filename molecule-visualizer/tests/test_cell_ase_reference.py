"""Independent Cartesian stress and equilibrium tests for the full-cell minimum."""
import tempfile
import unittest

import numpy as np
from ase import units
from ase.build import bulk
from ase.calculators.emt import EMT
from ase.filters import FrechetCellFilter
from ase.optimize import BFGS

from test_engine import b


class CellReference(unittest.TestCase):
    def test_failed_line_search_surfaces_backend_cause_and_last_valid_checkpoint(self):
        raw = dict(symbols=['He'], images=[[[.2, .1, 0.]]], mode='optimize', optimizer='lbfgs',
                   cell=dict(vectors=(3*np.eye(3)).tolist(), pbc=[True]*3),
                   cellOptimization=dict(mode='isotropic'), maxSteps=2)
        data = b.validate(raw, 'tblite')

        class Failing:
            def with_cell(self, index, positions, box):
                if not np.array_equal(box, data['cell']['vectors']):
                    raise ValueError('SCF residual exceeded limit')
                return 0., np.zeros_like(positions), np.eye(3)*.1

        events = []
        with self.assertRaisesRegex(ValueError, 'SCF residual exceeded limit') as error:
            b.calculate_job(data, Failing(), tempfile.gettempdir(), events.append)
        self.assertIsInstance(error.exception.__cause__, ValueError)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['checkpoint']['positions'], raw['images'][0])

    def test_sheared_copper_at_positive_pressure_matches_ase(self):
        atoms = bulk('Cu', 'fcc', a=3.78, cubic=True)
        deformation = np.array([[1., .045, -.02], [0., 1.03, 0.], [0., 0., .965]])
        atoms.set_cell(atoms.cell.array @ deformation, scale_atoms=True)
        data = b.validate(dict(symbols=atoms.get_chemical_symbols(), images=[atoms.positions.tolist()],
                               cell=dict(vectors=atoms.cell.array.tolist(), pbc=[True]*3),
                               mode='optimize', optimizer='lbfgs', maxSteps=200, fmax=1e-5,
                               cellOptimization=dict(mode='full', pressureGPa=2., stressTolerance=1e-7)),
                          'tblite')
        # Both minimizers see the same EMT PES; derivatives and optimization
        # coordinates are provided independently by the two cell filters.
        class Engine:
            def with_cell(self, index, xyz, cell):
                atoms.set_cell(cell)
                atoms.set_positions(xyz)
                return atoms.get_potential_energy(), atoms.get_forces(), atoms.get_stress(voigt=False)

        reference = atoms.copy()
        atoms.calc = EMT()
        reference.calc = EMT()
        pressure = 2. * units.GPa
        optimizer = BFGS(FrechetCellFilter(reference, scalar_pressure=pressure), logfile=None)
        self.assertTrue(optimizer.run(fmax=1e-7, steps=200))
        result = b.calculate_job(data, Engine(), tempfile.gettempdir())
        self.assertTrue(result['converged'])
        self.assertLessEqual(result['stressResidual'], 1e-7)
        np.testing.assert_allclose(result['stresses'][0], -pressure*np.eye(3), atol=1e-7)
        np.testing.assert_allclose(np.linalg.det(result['cell']['vectors']), reference.get_volume(), rtol=1e-6)
        self.assertAlmostEqual(result['enthalpies'][0], reference.get_potential_energy()+pressure*reference.get_volume(), places=7)
        print('Cu EMT at 2 GPa: V(app)/V(ASE) =',
              np.linalg.det(result['cell']['vectors']), reference.get_volume(),
              'A^3; max residual stress =', result['stressResidual'], 'eV/A^3')
