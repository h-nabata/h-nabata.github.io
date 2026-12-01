"""Fixed atoms in MD: forces, constraints and thermal degrees of freedom."""
import importlib.util
import tempfile
import unittest

import numpy as np
from ase import Atoms, units
from ase.calculators.emt import EMT
from ase.constraints import FixAtoms
from ase.md.verlet import VelocityVerlet

from test_engine import b


def anchored(ensemble='nve', **md):
    return dict(symbols=['Cu', 'Cu'], fixedAtoms=[0], mode='md', maxSteps=80,
                images=[[[0., 0., 0.], [2.5, .2, .1]]],
                md=dict(ensemble=ensemble, timestepFs=.5, sampleEvery=1,
                        temperatureK=300, **md))


class FixedDynamics(unittest.TestCase):
    def test_anchored_asymmetric_load_retains_mobile_com_and_reaction_force(self):
        # A fixed site balances two unequal site forces. The mobile COM accelerates.
        forces = np.array([[3., 0., 0.], [-1., 0., 0.], [-2., 0., 0.]])
        velocity = [[0., 0., 0.], [.01, 0., 0.], [.01, 0., 0.]]
        raw = dict(symbols=['Ne', 'He', 'Ar'], fixedAtoms=[0], mode='md', maxSteps=2,
                   images=[[[0., 0., 0.], [2., 0., 0.], [4., 0., 0.]]],
                   md=dict(ensemble='nve', removeCOM=True, timestepFs=.25, sampleEvery=1,
                           initialVelocitiesAngstromPerFs=velocity))
        data = b.validate(raw, 'tblite')
        def site_forces(index, positions):
            return -float(np.vdot(positions, forces)), forces
        result = b.molecular_dynamics(data, site_forces)
        masses = np.array(result['masses'][1:])
        mobile = np.array(result['velocitiesAngstromPerFs'][1:])
        elapsed_fs = result['trajectory']['timeFs'][-1]
        expected_com = .01 + forces[1:, 0].sum() * elapsed_fs * units.fs**2 / masses.sum()
        self.assertAlmostEqual(np.average(mobile[:, 0], weights=masses), expected_com, places=14)
        self.assertEqual(result['degreesOfFreedom'], 6)
        self.assertEqual(result['imageFmax'], [3.])
        self.assertEqual(result['effectiveFmax'], 2.)
        tr = result['trajectory']
        np.testing.assert_allclose(tr['temperatureK'], 2*np.array(tr['kineticEV'])/(6*units.kB))

    def test_nve_matches_ase_fixatoms_with_reaction_forces(self):
        velocity = [[0., 0., 0.], [.008, .002, -.004]]
        raw = anchored(initialVelocitiesAngstromPerFs=velocity)
        data = b.validate(raw, 'tblite')
        ref = Atoms('Cu2', positions=data['images'][0], constraint=FixAtoms(indices=[0]))
        ref.set_velocities(np.array(velocity) / units.fs)
        ref.calc = EMT()
        evaluator = ref.copy()
        evaluator.set_constraint()
        evaluator.calc = EMT()

        def calculate(index, positions):
            evaluator.set_positions(positions)
            return evaluator.get_potential_energy(), evaluator.get_forces()

        result = b.calculate_job(data, calculate, tempfile.gettempdir())
        integrator = VelocityVerlet(ref, timestep=.5 * units.fs)
        for coordinates, energy, kinetic in zip(result['trajectory']['images'],
                                                result['trajectory']['energies'],
                                                result['trajectory']['kineticEV'], strict=True):
            np.testing.assert_array_equal(coordinates[0], data['images'][0][0])
            np.testing.assert_allclose(coordinates, ref.positions, atol=1e-12, rtol=0.)
            self.assertAlmostEqual(energy, ref.get_potential_energy(), places=11)
            self.assertAlmostEqual(kinetic, ref.get_kinetic_energy(), places=12)
            final_velocity = ref.get_velocities() * units.fs
            integrator.run(1)
        self.assertEqual(result['fixedAtoms'], [0])
        self.assertFalse(result['md']['removeCOM'])
        self.assertEqual(result['degreesOfFreedom'], 3)
        self.assertGreater(np.linalg.norm(result['forces'][0][0]), .01)
        np.testing.assert_allclose(result['velocitiesAngstromPerFs'], final_velocity, atol=1e-13)

    def test_thermal_baths_act_only_on_mobile_atoms(self):
        for bath in ('langevin', 'bussi', 'nose-hoover-chain'):
            with self.subTest(bath=bath):
                raw = anchored('nvt', thermostat=bath)
                data = b.validate(raw, 'tblite')
                def force(index, pos):
                    return -float(pos.sum()), np.ones_like(pos)
                result = b.molecular_dynamics(data, force)
                tr = result['trajectory']
                np.testing.assert_array_equal(np.asarray(tr['images'])[:, 0], np.zeros((81, 3)))
                np.testing.assert_allclose(tr['temperatureK'], 2*np.array(tr['kineticEV'])/(3*units.kB))
                np.testing.assert_array_equal(result['velocitiesAngstromPerFs'][0], [0., 0., 0.])
                self.assertGreater(np.linalg.norm(np.array(tr['images'][-1])[1]-tr['images'][0][1]), .001)

    def test_fixed_atoms_incompatible_with_pressure_or_imposed_nonzero_velocity(self):
        for md in ({'ensemble':'npt'}, {'ensemble':'nvt', 'recordPressure':True},
                   {'initialVelocitiesAngstromPerFs':[[.01,0.,0.],[0.,0.,0.]]}):
            with self.subTest(md=md), self.assertRaisesRegex(ValueError, '固定'):
                b.validate({**anchored(**md), 'cell':{'vectors':(np.eye(3)*8).tolist(), 'pbc':[True]*3}}, 'tblite')

    @unittest.skipUnless(importlib.util.find_spec('tblite'), 'optional native tblite')
    def test_gfn2_pbc_fixed_silicon(self):
        from ase.build import bulk
        si = bulk('Si', 'diamond', a=5.43)
        raw = dict(symbols=si.get_chemical_symbols(), images=[si.positions.tolist()],
                   cell=dict(vectors=si.cell.array.tolist(), pbc=[True]*3),
                   mode='md', maxSteps=12, fixedAtoms=[0],
                   md=dict(ensemble='nve', timestepFs=.25, sampleEvery=1,
                           initialVelocitiesAngstromPerFs=[[0.,0.,0.],[.005,-.002,.003]]))
        data = b.validate(raw, 'tblite')
        with tempfile.TemporaryDirectory() as directory:
            engine = b.TBLiteEngine(data, {'method':'GFN2-xTB'}, directory)
            result = b.calculate_job(data, engine, directory)
        tr = result['trajectory']
        np.testing.assert_array_equal(np.array(tr['images'])[:,0], np.broadcast_to(si.positions[0],(13,3)))
        self.assertGreater(np.linalg.norm(np.array(tr['images'][-1])[1]-si.positions[1]), .01)
        drift = max(abs(np.array(tr['totalEV']) - tr['totalEV'][0]))
        self.assertLess(drift, 1e-5)
        print(f'GFN2-xTB Si2, one fixed site, 3 fs: maximum total energy deviation {drift:.8g} eV')
