"""ASE adapter contracts; the separately enabled smoke test uses real UMA weights."""
import http.client
import json
import os
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
from ase.build import bulk, fcc111
from ase.calculators.emt import EMT

from test_engine import b
from test_uma import UMA


def structure_input(atoms):
    return dict(symbols=atoms.get_chemical_symbols(), images=[atoms.positions.tolist()],
                cell=dict(vectors=atoms.cell.tolist(), pbc=atoms.pbc.tolist()))


class MaterialTaskTests(unittest.TestCase):
    def test_stress_supervised_domain_gates_cell_min_and_pressure(self):
        copper = structure_input(bulk('Cu', cubic=True))
        from test_llmlip import MODEL, config, selection
        item = dict(MODEL, architecture='uma-v1', heads=['omat','omc','oc20','omol'],
                    defaultHead='omat', species=['Cu'], stress=True)
        for task in ('omat','omc','oc20'):
            for options in (dict(mode='md', md=dict(ensemble='npt')),
                            dict(mode='md', md=dict(ensemble='nve', recordPressure=True)),
                            dict(mode='optimize', cellOptimization=dict(mode='full'))):
                raw = dict(copper, **options)
                with self.subTest(task=task, settings=options):
                    llmlip = b.validate(dict(raw, llmlip=selection(head=task)),'llmlip')
                    if task == 'oc20':
                        with self.assertRaisesRegex(ValueError,'応力'):
                            b.validate(raw,'uma',uma_task=task)
                        with self.assertRaisesRegex(ValueError,'応力'):
                            b.job_config(llmlip,config(item))
                    else:
                        b.validate(raw,'uma',uma_task=task)
                        b.job_config(llmlip,config(item))
            self.assertEqual(b.md_capabilities(config(dict(item, heads=[task])))['pressureMeasurement'],
                             task in ('omat','omc'))
    def test_input_scope_and_provenance(self):
        copper = structure_input(bulk('Cu'))
        for task in ('omat', 'omc', 'oc20'):
            config = dict(UMA, umaTask=task)
            b.validate(copper, 'uma', uma_task=task)  # An odd atomic number is valid.
            for extra in ({'charge':1}, {'multiplicity':2}, {'modelF':{'surface':'lower'}},
                          {'solvation':{'model':'model_compact'}}, {'cell':None},
                          {'cell':{**copper['cell'], 'pbc':[True, False, False]}}):
                with self.subTest(task=task, extra=extra), self.assertRaises(ValueError):
                    b.validate({**copper, **extra}, 'uma', uma_task=task)
            self.assertEqual(b.provenance(config)['uma']['task'], task)
            self.assertIn(task, b.engine_method(config))
            self.assertEqual(b.md_capabilities(config)['pressureMeasurement'], task in ('omat','omc'))
        with self.assertRaises(ValueError):
            b.validate(copper, 'uma')  # Default remains the molecular task.

    def test_endpoint_uses_server_task_and_reports_it(self):
        config = dict(UMA, umaTask='omat')
        server = b.make_server(config, 'test-material', port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            headers = {'Authorization':'Bearer test-material', 'Content-Type':'application/json'}
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            connection.request('GET', '/api/info', headers=headers)
            info = json.loads(connection.getresponse().read())
            self.assertEqual(info['uma']['task'], 'omat')
            self.assertTrue(info['periodic'] and info['cellOptimization'])
            self.assertIn('omol', info['uma']['tasks'])
            self.assertEqual(set(info['uma']['stressTasks']), {'omat','omc'})
            with patch.object(server.jobs, 'start', return_value={'id':'test'}) as submit:
                connection.request('POST', '/api/jobs', json.dumps(structure_input(bulk('Cu'))), headers)
                response = connection.getresponse()
                self.assertIn(response.status, (200, 202), response.read())
                self.assertTrue(all(submit.call_args.args[0]['cell']['pbc']))
                self.assertEqual(submit.call_args.args[0]['umaTask'], 'omat')
                slab = structure_input(fcc111('Cu', (2,2,2), vacuum=8))
                connection.request('POST', '/api/jobs', json.dumps(dict(slab, umaTask='oc20')), headers)
                response = connection.getresponse()
                self.assertIn(response.status, (200, 202), response.read())
                self.assertEqual(submit.call_args.args[0]['umaTask'], 'oc20')
            connection.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
            server.jobs.close()

    def test_periodic_force_stress_and_cell_reset_against_emt(self):
        atoms = bulk('Cu', a=3.75, cubic=True)
        atoms.positions[1, 1] += .05
        atoms.calc = EMT()
        config = dict(UMA, umaTask='omat')
        data = b.validate(structure_input(atoms), 'uma', uma_task='omat')
        factory = Mock(side_effect=lambda predictor, task_name: EMT())
        predictor = SimpleNamespace(get_predict_unit=Mock(return_value=object()))
        packages = (SimpleNamespace(set_num_threads=Mock()), factory, predictor, SimpleNamespace)
        with patch.object(b, 'uma_packages', return_value=packages):
            engine = b.UMAEngine(data, config, tempfile.gettempdir())
        x, h = atoms.positions.copy(), atoms.cell.array.copy()
        e, force, stress = engine.with_cell(0, x, h)
        np.testing.assert_allclose(e, atoms.get_potential_energy(), atol=1e-12)
        np.testing.assert_allclose(force, atoms.get_forces(), atol=1e-12)
        np.testing.assert_allclose(stress, atoms.get_stress(voigt=False), atol=1e-12)
        np.testing.assert_array_equal(engine.atoms[0].pbc, atoms.pbc)
        self.assertNotIn('spin', engine.atoms[0].info)
        self.assertEqual(factory.call_args.kwargs['task_name'], 'omat')
        eps = 1e-5
        for direction in (np.diag([0.,1.,0.]), np.array([[0.,.5,0.],[.5,0.,0.],[0.,0.,0.]])):
            energies = []
            for sign in (-1,1):
                strain = np.eye(3) + sign * eps * direction
                energies.append(engine.with_cell(0, x @ strain, h @ strain)[0])
            fd = (energies[1] - energies[0]) / (2 * eps * atoms.get_volume())
            self.assertAlmostEqual(fd, np.sum(stress * direction), places=8)
        self.assertAlmostEqual(engine(0, x)[0], e, places=12)


@unittest.skipUnless(os.environ.get('UMA_TEST_MODEL'), 'requires authorized native UMA checkpoint')
class NativeMaterialTasks(unittest.TestCase):
    def test_crystal_and_surface(self):
        for task, atoms in [('omat', bulk('Cu', cubic=True)),
                            ('oc20', fcc111('Cu', (2, 2, 3), vacuum=10, periodic=True))]:
            atoms.positions[-1,2] += .06
            config = dict(UMA, umaTask=task, umaModel=os.environ['UMA_TEST_MODEL'],
                          umaDevice=os.environ.get('UMA_TEST_DEVICE', 'cpu'))
            data = b.validate(structure_input(atoms), 'uma', uma_task=task)
            with self.subTest(task=task), tempfile.TemporaryDirectory() as directory:
                engine = b.UMAEngine(data, config, directory)
                x, h = atoms.positions.copy(), atoms.cell.array.copy()
                energy, force = engine(0,x)
                self.assertTrue(np.isfinite(energy))
                eps = .001
                dx = np.zeros_like(x)
                dx[-1,2] = eps
                fd = (engine(0,x-dx)[0] - engine(0,x+dx)[0]) / (2*eps)
                self.assertAlmostEqual(fd, force[-1,2], delta=.02)
                if task == 'omat':
                    stress = engine.with_cell(0,x,h)[2]
                    plus = engine.with_cell(0, x*(1+eps), h*(1+eps))[0]
                    minus = engine.with_cell(0, x*(1-eps), h*(1-eps))[0]
                    self.assertAlmostEqual((plus-minus)/(2*eps*atoms.get_volume()),
                                           np.trace(stress), delta=.005)


if __name__ == '__main__':
    unittest.main()
