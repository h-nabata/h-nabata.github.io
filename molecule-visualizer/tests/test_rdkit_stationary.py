"""Run standard Jobs for fixed-topology MMFF94/MMFF94s/UFF single-points and minima."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

import numpy as np

from test_engine import b, CONFIG
from test_persistent_jobs import wait_for
from test_rdkit_md import water


@unittest.skipUnless(importlib.util.find_spec('rdkit'), 'native RDKit is not installed')
class TestFixedTopologyEnergy(unittest.TestCase):
    def run_job(self, raw):
        jobs=b.Jobs({**CONFIG,'engine':'rdkit','jobTimeout':60,'evaluationTimeout':20})
        try:
            initial=b.validate(raw,'rdkit')
            done=wait_for(jobs,jobs.start(initial)['id'])
            self.assertEqual(done['status'],'completed',done.get('error'))
            return done['result']
        finally:
            jobs.close()

    def test_energy_gradient_and_minimum_against_rdkit(self):
        from rdkit import Chem
        from rdkit.Chem import AllChem
        from ase.units import kcal, mol
        for model in b.RDKIT_FORCE_FIELDS:
            with self.subTest(model=model):
                case={**water(model),'mode':'evaluate'}
                xyz=np.array(case['images'][0])
                displaced=xyz.copy(); displaced[1,0]+=.06
                case['images'].append(displaced.tolist())
                evaluated=self.run_job(case)
                ref=Chem.AddHs(Chem.MolFromSmiles('O'))
                conf=Chem.Conformer(3)
                for i,r in enumerate(xyz):
                    conf.SetAtomPosition(i,tuple(r))
                ref.AddConformer(conf)
                if model=='UFF':
                    field=AllChem.UFFGetMoleculeForceField(ref)
                else:
                    field=AllChem.MMFFGetMoleculeForceField(ref,AllChem.MMFFGetMoleculeProperties(ref,mmffVariant=model))
                for i,coords in enumerate([xyz,displaced]):
                    point=tuple(coords.ravel())
                    self.assertAlmostEqual(evaluated['energies'][i],field.CalcEnergy(point)*kcal/mol,places=7)
                    np.testing.assert_allclose(evaluated['forces'][i],-np.reshape(field.CalcGrad(point),(3,3))*kcal/mol,atol=2e-6)
                self.assertEqual(evaluated['forceField'],case['forceField'])
                optimized=self.run_job({**case,'mode':'optimize','images':[displaced.tolist()],
                    'fixedAtoms':[0],'optimizer':'lbfgs','maxSteps':150,'fmax':.0005})
                self.assertTrue(optimized['converged'])
                field.Minimize(maxIts=1000,forceTol=1e-7,energyTol=1e-9)
                self.assertAlmostEqual(optimized['energies'][0],field.CalcEnergy()*kcal/mol,places=6)
                self.assertEqual(optimized['images'][0][0],displaced[0].tolist())
                self.assertLess(optimized['effectiveFmax'],.0005)

    def test_rejects_reaction_methods_and_secondary_vibration_jobs(self):
        for options in [{'mode':'ts'},{'mode':'optimize','vibrations':{}},
                        {'mode':'optimize','cell':{'vectors':np.eye(3).tolist(),'pbc':[True]*3}}]:
            with self.subTest(options=options),self.assertRaises(ValueError):
                b.validate({**water(),**options},'rdkit')

    def test_partial_minimum_retains_the_force_field_and_fixed_atom(self):
        config = {**CONFIG, 'engine':'rdkit'}
        data = b.validate({**water(), 'mode':'optimize', 'fixedAtoms':[0], 'maxSteps':4, 'fmax':1e-5}, 'rdkit')
        updates = []
        with tempfile.TemporaryDirectory() as directory:
            calculator = b.make_calculator(data, config, directory)
            b.calculate_job(data, calculator, directory, updates.append)
        checkpoints = [update['checkpoint'] for update in updates if 'checkpoint' in update]
        self.assertGreaterEqual(len(checkpoints), 2)
        jobs = b.Jobs(config)
        job = {'status':'interrupted', 'data':data, 'checkpoints':checkpoints[:2]}
        jobs._recover_partial(job)
        result = job['result']
        self.assertEqual(result['reason'], 'interrupted')
        self.assertEqual(result['forceField'], data['forceField'])
        self.assertEqual(result['fixedAtoms'], [0])
        self.assertEqual(result['images'][0][0], data['images'][0][0])
        self.assertEqual(result['images'][0], checkpoints[1]['positions'])

        # An existing checksum-protected history record may predate this result field.
        with tempfile.TemporaryDirectory() as directory:
            identifier = 'a' * 32
            path = Path(directory) / f'{identifier}.json'
            old_result = {key:value for key,value in result.items() if key != 'forceField'}
            b.Jobs._atomic_record(path, {'schema':'molecule-job-history/1', 'id':identifier,
                                       'status':'interrupted', 'data':data, 'result':old_result})
            jobs = b.Jobs({**config, 'historyDir':directory})
            self.assertEqual(jobs.get(identifier)['result']['forceField'], data['forceField'])
            self.assertNotIn('forceField', b.Jobs._read_record(path)['result'])


if __name__=='__main__':
    unittest.main()
