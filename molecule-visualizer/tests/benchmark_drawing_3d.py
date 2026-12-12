"""Local round-trip benchmark using only the bundled public molecules."""
import platform
from pathlib import Path
from statistics import median
from time import perf_counter

from test_reshiki_bridge import request, serve


def run(port, payload):
    started = perf_counter()
    status, result, _ = request(port, payload, route='/api/drawings/3d')
    elapsed = (perf_counter()-started)*1000
    if status != 200 or not result['selectedConverged']:
        raise RuntimeError(result.get('error', 'force field failed to converge'))
    return elapsed, result


def main():
    from rdkit import Chem, rdBase
    from rdkit.Chem import rdDepictor, rdMolAlign
    print(platform.system(), platform.machine(), platform.python_version(), rdBase.rdkitVersion)
    source = Path(__file__).resolve().parents[1]/'examples/database'
    with serve() as port:
        cold, first = run(port, {'smiles':'CCO', 'conformers':1})
        print(f'Cold start with ethanol: {cold:.1f} ms, seed {first["seed"]}')
        print('sample requested embedded median_ms field kcal/mol heavy_atom_RMSD_A')
        for code in ('2519', '2244', '5950', '5793', '8078', '679', 'octane'):
            if code == 'octane':
                reference = None
                payload = {'smiles':'CCCCCCCC'}
            else:
                reference = Chem.MolFromMolFile(str(source/f'pubchem-{code}.sdf'), removeHs=True)
                drawing = Chem.Mol(reference)
                rdDepictor.Compute2DCoords(drawing)
                payload = {'mol':Chem.MolToV3KMolBlock(drawing)}
            times = {1:[], 8:[]}
            reports = {}
            for trial in range(8):
                for count in ((1, 8) if trial%2 == 0 else (8, 1)):
                    elapsed, result = run(port, {**payload, 'conformers':count})
                    if trial:
                        times[count].append(elapsed)
                        if result != reports[count]:
                            raise RuntimeError(f'Inconsistent result for {code}/{count}')
                    reports[count] = result
            for count, result in reports.items():
                rmsd = '-'
                if reference is not None:
                    generated = Chem.MolFromMolBlock(result['mol'], removeHs=True)
                    if Chem.MolToSmiles(generated) != Chem.MolToSmiles(reference):
                        raise RuntimeError(f'Incorrect stereo or connectivity for {code}')
                    mapping = [(i, i) for i in range(reference.GetNumAtoms())]
                    rmsd = f'{rdMolAlign.AlignMol(generated, reference, atomMap=mapping):.3f}'
                print(code, count, result['embedded'], f'{median(times[count]):.1f}',
                      result['forceField'], f'{result["energyKcalMol"]:.6f}', rmsd, flush=True)


if __name__ == '__main__':
    main()
