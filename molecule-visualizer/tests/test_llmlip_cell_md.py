"""Optional real MACE-MP-0b3 medium model: Cu cell equilibration via llmlip.rs."""
import os
from pathlib import Path
import tempfile
import unittest

import numpy as np
from ase.build import bulk
from ase.calculators.calculator import Calculator, all_changes
from ase.filters import FrechetCellFilter
from ase.optimize import BFGS
from ase.stress import full_3x3_to_voigt_6_stress

from test_engine import b, CONFIG


@unittest.skipUnless(os.environ.get('LLMLIP_TEST_MACE_MP'), 'requires converted MACE-MP-0b3 medium .e3rs')
class MaceCopper(unittest.TestCase):
    def test_variable_cell_and_pressure_in_md(self):
        model = str(Path(os.environ['LLMLIP_TEST_MACE_MP']).resolve())
        paths, registry = b.llmlip_catalog(['mace='+model])
        config = {**CONFIG, 'engine':'llmlip', 'llmlipModels':registry, 'llmlipPaths':paths,
                  'llmlipDefaultModel':'mace', 'workers':1, 'threads':1}
        atoms = bulk('Cu','fcc',a=3.72,cubic=True)
        base = dict(symbols=atoms.get_chemical_symbols(), images=[atoms.positions.tolist()],
                    cell=dict(vectors=atoms.cell.array.tolist(), pbc=[True]*3))
        data = b.validate(dict(**base, mode='optimize', optimizer='lbfgs', maxSteps=70, fmax=1e-4,
                               cellOptimization=dict(mode='isotropic', stressTolerance=1e-5)), 'llmlip')
        with tempfile.TemporaryDirectory() as directory:
            engine = b.LLMLIPEngine(data, config, directory)
            result = b.calculate_job(data, engine, directory)
            self.assertTrue(result['converged'])
            # Reuse exactly the same model and forces but independent cell
            # variables and optimizer. Reference starts at the original structure.
            class MaceAdapter(Calculator):
                implemented_properties = ['energy','forces','stress']
                def calculate(self, atoms=None, properties=('energy',), system_changes=all_changes):
                    super().calculate(atoms,properties,system_changes)
                    e, f, s = engine.with_cell(0, atoms.positions, atoms.cell.array)
                    self.results = dict(energy=e,forces=f,stress=full_3x3_to_voigt_6_stress(s))

            atoms.calc = MaceAdapter()
            cell_filter = FrechetCellFilter(atoms, hydrostatic_strain=True)
            self.assertTrue(BFGS(cell_filter, logfile=None).run(fmax=1e-4, steps=70))
            volume = np.linalg.det(result['cell']['vectors'])
            np.testing.assert_allclose(volume, atoms.get_volume(), rtol=6e-5)
            self.assertLess(abs(result['energies'][0]-atoms.get_potential_energy()),1e-5)
            print(f'MACE-MP Cu4 cell V(app/ASE)={volume:.8f}/{atoms.get_volume():.8f} A^3; '
                  f'stress={result["stressResidual"]:.5g} eV/A^3', flush=True)

            md = b.validate(dict(symbols=base['symbols'], images=result['images'], cell=result['cell'],
                                 mode='md', maxSteps=6, md=dict(ensemble='npt', temperatureK=300,
                                 timestepFs=.25, thermostat='bussi', pressureBar=1.,
                                 barostatInterval=1, volumeStepPercent=.25, sampleEvery=1, seed=721)), 'llmlip')
            engine.reset(md, config, directory)
            trajectory = b.calculate_job(md, engine, directory)
            self.assertEqual(trajectory['volumeAttempts'],6)
            self.assertGreater(trajectory['volumeAccepted'],0)
            self.assertEqual(trajectory['evaluations'],13)
            self.assertTrue(np.isfinite(trajectory['trajectory']['pressureBar']).all())
            for cell, v in zip(trajectory['trajectory']['cells'],trajectory['trajectory']['volumeA3'],strict=True):
                self.assertAlmostEqual(np.linalg.det(cell['vectors']),v)
            print(f'MACE-MP Cu4 NPT 1.5 fs: V {volume:.8f} -> {trajectory["volumeA3"]:.8f} A^3, '
                  f'{trajectory["volumeAccepted"]}/6 accepted',flush=True)
