"""Browser contract fixture, NOT a UMA model or a user-facing calculation engine.

The real HTTP service/worker/optimizer/ASE path runs with a deterministic fake
predictor for omol and ASE EMT for periodic tasks. No model weights are loaded.
"""
from types import SimpleNamespace
from ase.calculators.emt import EMT
from test_uma import b, FakeCalculator


def packages(config):
    def predictor(*args, **kwargs):
        return SimpleNamespace(calls=[])
    def calculator(unit, task_name):
        if task_name == 'omol':
            return FakeCalculator(unit, task_name)
        if task_name in ('omat', 'omc', 'oc20') and task_name == config['umaTask']:
            return EMT()
        raise ValueError('Unsupported test fixture task')

    return (SimpleNamespace(set_num_threads=lambda n: None), calculator,
            SimpleNamespace(get_predict_unit=predictor), SimpleNamespace)


production_provenance = b.provenance


def fixture_provenance(config, data=None):
    record = production_provenance(config, data)
    record['testFixture'] = {'potential':'ASE EMT' if config.get('umaTask') in ('omat','omc','oc20') else 'harmonic',
                             'realUMAWeights':False}
    return record


b.provenance = fixture_provenance
b.uma_packages = packages
b.device_inventory = lambda torch: ([{'id':'cpu', 'label':'CPU'}], {})

if __name__ == '__main__':
    b.mp.freeze_support()
    b.main()
