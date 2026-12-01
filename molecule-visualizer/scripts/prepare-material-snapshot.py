"""Generate a small independent material benchmark with ASE and a local LAMMPS executable.

Example: python prepare-material-snapshot.py silica silica-glass.xyz --lammps lmp
Use a current LAMMPS with MANYBODY. Set LAMMPS_POTENTIALS to its potentials directory.
The polymer geometry additionally requires RDKit. All computations run locally.
"""
import argparse
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from ase import Atoms
from ase.build import bulk
from ase.io import read, write
from ase.neighborlist import neighbor_list


def silica():
    silicon = bulk('Si', 'diamond', a=7.13, cubic=True).repeat((2, 2, 2))
    i, j, vectors = neighbor_list('ijD', silicon, 3.3)
    oxygen = silicon.positions[i[i < j]] + .5 * vectors[i < j]
    atoms = silicon + Atoms('O' * len(oxygen), positions=oxygen)
    atoms.wrap()
    return atoms, ['Si', 'O'], """pair_style vashishta
pair_coeff * * SiO.1990.vashishta Si O
timestep 0.001
velocity all create 4500 43153 mom yes
fix thermostat all nvt temp 4500 4500 0.075
run 15000
unfix thermostat
fix thermostat all nvt temp 4500 300 0.075
run 20000
unfix thermostat
minimize 1e-9 1e-7 2000 20000"""


def argon():
    # fcc conventional cell, four atoms. Convert u/Å³ to g/cm³.
    lattice = (39.948 * 1.66053906660 * 4 / 1.25)**(1/3)
    atoms = bulk('Ar', 'fcc', a=lattice, cubic=True).repeat((3, 3, 3))
    return atoms, ['Ar'], """pair_style lj/cut 8.5125
pair_coeff * * 0.01032 3.405
pair_modify shift yes
timestep 0.002
velocity all create 140 31251 mom yes
fix thermostat all nvt temp 140 100 0.2
run 5000
unfix thermostat
fix thermostat all nvt temp 100 100 0.2
compute motion all msd com yes
thermo_style custom step temp pe c_motion[4]
run 15000"""


def polymer():
    from rdkit import Chem
    from rdkit.Chem import AllChem
    from scipy.spatial.transform import Rotation

    rng = np.random.default_rng(424)
    box = 34.
    atoms = Atoms(cell=np.eye(3) * box, pbc=True)
    for seed in [42, 219, 316]:
        mol = Chem.AddHs(Chem.MolFromSmiles('C' * 28))
        if AllChem.EmbedMolecule(mol, randomSeed=seed) != 0:
            raise RuntimeError('Carbon chain embedding failed')
        AllChem.MMFFOptimizeMolecule(mol, maxIters=500)
        positions = mol.GetConformer().GetPositions()
        centered = positions - positions.mean(axis=0)
        for _ in range(3000):
            trial = centered @ Rotation.random(random_state=rng).as_matrix() + rng.uniform(0, box, 3)
            delta = atoms.positions[:, None] - trial
            if not len(atoms) or np.linalg.norm(delta - box * np.round(delta/box), axis=-1).min() > 2.4:
                atoms += Atoms([a.GetSymbol() for a in mol.GetAtoms()], positions=trial)
                break
        else:
            raise RuntimeError('Could not pack carbon chains')
    atoms.wrap()
    return atoms, ['C', 'H'], """pair_style airebo 3.0
pair_coeff * * CH.airebo C H
timestep 0.00025
minimize 1e-8 1e-4 800 5000
velocity all create 700 92613 mom yes
fix thermostat all nvt temp 700 700 0.05
fix compression all deform 1 x final 0 13.38549 y final 0 13.38549 z final 0 13.38549 remap x units box
run 15000
unfix compression
run 10000
unfix thermostat
fix thermostat all nvt temp 700 300 0.05
run 10000
unfix thermostat
minimize 1e-8 1e-5 2000 15000"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    generators = {'silica': silica, 'argon': argon, 'polymer': polymer}
    parser.add_argument('system', choices=generators.keys())
    parser.add_argument('output', type=Path)
    parser.add_argument('--lammps', default='lmp')
    args = parser.parse_args()
    atoms, species, simulation = generators[args.system]()
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        write(work/'initial.data', atoms, format='lammps-data', specorder=species, masses=True)
        script = ('units metal\natom_style atomic\nread_data initial.data\nthermo 1000\n'
                  + simulation + '\nwrite_dump all custom snapshot.dump id element x y z modify element '
                  + ' '.join(species) + ' sort id format float %.12g\n')
        (work/'run.in').write_text(script)
        subprocess.run([args.lammps, '-in', 'run.in'], cwd=work, check=True)
        snapshot = read(work/'snapshot.dump', format='lammps-dump-text')
    snapshot.calc = None
    snapshot.info.clear()
    snapshot.wrap()
    write(args.output, snapshot, format='extxyz', columns=['symbols', 'positions'], write_results=False)


if __name__ == '__main__':
    main()
