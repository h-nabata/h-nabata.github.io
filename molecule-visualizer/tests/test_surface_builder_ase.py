"""Compare the browser slab builder with ASE's general-surface construction."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

import numpy as np
from ase import Atoms
from ase.build import bulk, surface


APP = Path(__file__).resolve().parents[1]
RUN_JS = """
const fs=require('node:fs'), vm=require('node:vm');
const ctx=vm.createContext({window:{}});
for(const name of ['model','bonding','geometry','io','periodic','surface-builder'])
  vm.runInContext(fs.readFileSync(name+'.js','utf8'),ctx);
const {Model,Periodic,SurfaceBuilder}=ctx.window.MoleculeVisualizer;
const {symbols,positions,vectors,hkl}=JSON.parse(fs.readFileSync(0,'utf8'));
const atoms=symbols.map((element,i)=>({element,x:positions[i][0],y:positions[i][1],z:positions[i][2]}));
const slab=SurfaceBuilder.build(Model.createState({atoms,metadata:{cell:Periodic.cell(vectors)}}),hkl,3,7.5);
console.log(JSON.stringify({symbols:slab.atoms.map(a=>a.element),positions:slab.atoms.map(Periodic.xyz),cell:slab.metadata.cell.vectors}));
"""


@unittest.skipUnless(shutil.which("node"), "Node.js is required for the browser algorithm")
class TestMillerSurface(unittest.TestCase):
    def test_geometry_against_ase(self):
        systems = [
            (bulk("Cu", "fcc", a=3.61, cubic=True), (1, 1, 1)),
            (bulk("NaCl", "rocksalt", a=5.64, cubic=True), (1, 1, 0)),
            (Atoms("SiO", scaled_positions=[[0, 0, 0], [.25, .42, .78]],
                   cell=[[4, 0, 0], [.8, 5, 0], [.5, .2, 6]], pbc=True), (2, -1, 1))
        ]
        for crystal, hkl in systems:
            with self.subTest(formula=crystal.get_chemical_formula(), hkl=hkl):
                payload = dict(symbols=crystal.get_chemical_symbols(), positions=crystal.positions.tolist(),
                               vectors=crystal.cell.tolist(), hkl=hkl)
                output = subprocess.run(["node", "-e", RUN_JS], input=json.dumps(payload),
                                        text=True, capture_output=True, check=True, cwd=APP)
                data = json.loads(output.stdout)
                slab = Atoms(**data, pbc=[True, True, False])
                ref = surface(crystal, hkl, layers=3, vacuum=7.5)
                self.assertEqual(slab.get_chemical_symbols(), ref.get_chemical_symbols())
                np.testing.assert_allclose(slab.positions[:, 2], ref.positions[:, 2], atol=1e-9)
                np.testing.assert_allclose(slab.cell.area(2), ref.cell.area(2), atol=1e-9)
                np.testing.assert_allclose(slab.get_all_distances(mic=True),
                                           ref.get_all_distances(mic=True), atol=1e-8)


if __name__ == "__main__":
    unittest.main()
