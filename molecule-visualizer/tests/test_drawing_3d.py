"""Authenticated drawing conversion and independently checked RDKit geometries."""
import unittest
from unittest.mock import patch

import numpy as np

from test_engine import b
from test_reshiki_bridge import serve, request


ROUTE = '/api/drawings/3d'


def convert(port, data, **headers):
    return request(port, data, route=ROUTE, **headers)


class DrawingHTTP(unittest.TestCase):
    def test_rdkit_is_optional(self):
        with patch.object(b, 'drawing_3d_available', return_value=False), serve() as port:
            info = request(port, None, method='GET', route='/api/info')[1]
            self.assertIs(info['drawing3D'], False)
            self.assertEqual(convert(port, {'smiles':'CCO'})[0], 404)

    def test_authenticated_strict_and_bounded(self):
        with patch.object(b, 'drawing_3d_available', return_value=True), serve() as port:
            source = {'smiles':'CCO'}
            self.assertEqual(convert(port, source, Authorization='Bearer wrong')[0], 401)
            self.assertEqual(convert(port, source, Origin='https://unapproved.example')[0], 403)
            self.assertEqual(convert(port, source, **{'Content-Type':'text/plain'})[0], 415)
            self.assertEqual(convert(port, {'mol':'C'*(b.DRAWING_3D_MAX_BYTES+1)})[0], 413)
            bad = [[], {}, {'mol':'\x00'}, {'mol':'MOL'}, {'smiles':'CCO title'},
                   {'smiles':'C'*8193}, {'smiles':'C>>C'}, {'smiles':'C|bad|'},
                   {**source, 'path':'molecule.mol'}, {**source, 'mol':'invalid'},
                   *[{**source, 'conformers':n} for n in (0, 33, -1, True, 2.5, '2')]]
            for payload in bad:
                self.assertEqual(convert(port, payload)[0], 400)


@unittest.skipUnless(b.drawing_3d_available(), 'optional RDKit not installed')
class NativeDrawing(unittest.TestCase):
    def test_http_worker_reuse_timeout_recovery_and_no_job_history(self):
        with serve() as port:
            info = request(port, None, method='GET', route='/api/info')[1]['drawing3D']
            self.assertEqual((info['method'], info['maxConformers']), ('ETKDGv3', 32))
            payload = {'smiles':'CCCCCC', 'conformers':4}
            status, first, headers = convert(port, payload)
            self.assertEqual(status, 200, first)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(convert(port, payload)[1], first)
            self.assertEqual(convert(port, {'mol':first['mol']})[0], 200)
            for invalid in ('C.C', '*C', 'C1', 'C(C)(C)(C)(C)C', '[CH3]', 'C'*90):
                status, error, _ = convert(port, {'smiles':invalid})
                self.assertEqual(status, 400, invalid)
                self.assertNotIn(invalid, error['error'])
            with patch.object(b, 'DRAWING_3D_TIMEOUT', 0):
                self.assertEqual(convert(port, payload)[0], 504)
            self.assertEqual(convert(port, payload)[1], first)
            self.assertEqual(request(port, None, method='GET', route='/api/jobs')[1]['jobs'], [])

    def test_original_order_hydrogens_isotopes_charge_maps_and_stereo(self):
        from rdkit import Chem
        from rdkit.Chem import rdDepictor
        for smiles in ('[2H:101][C@H](O)Cl', 'F/C=C/Cl', 'F/C=C\\Cl',
                       'C[C@@H](F)C(=O)[O-]', 'c1ccccc1[NH3+]', '[NH3+]CC(=O)[O-]'):
            source = Chem.MolFromSmiles(smiles)
            rdDepictor.Compute2DCoords(source)
            expected = Chem.MolToSmiles(source)
            for write in (Chem.MolToMolBlock, Chem.MolToV3KMolBlock):
                with self.subTest(smiles=smiles, version=write.__name__):
                    data = b.drawing_3d_request({'mol':write(source), 'conformers':2})
                    out = b.generate_drawing_3d(data)
                    result = Chem.MolFromMolBlock(out['mol'], removeHs=False)
                    self.assertTrue(result.GetConformer().Is3D())
                    self.assertIn('V3000', out['mol'])
                    def atoms(mol):
                        return [(a.GetAtomicNum(), a.GetIsotope(), a.GetFormalCharge(),
                                 a.GetAtomMapNum()) for a in mol.GetAtoms()]
                    self.assertEqual(atoms(result), atoms(Chem.AddHs(source)))
                    Chem.RemoveStereochemistry(result)
                    Chem.AssignStereochemistryFrom3D(result)
                    self.assertEqual(Chem.MolToSmiles(Chem.RemoveHs(result)), expected)

    def test_inverted_candidate_is_rejected_even_with_original_wedge_metadata(self):
        from rdkit import Chem
        from rdkit.Chem import rdDistGeom
        mol = b.drawing_3d_molecule(Chem, {'smiles':'C[C@H](O)F'})
        index = rdDistGeom.EmbedMolecule(mol, randomSeed=1234)
        self.assertTrue(b.drawing_stereo_matches(Chem, mol, index))
        conf = mol.GetConformer(index)
        conf.SetPositions(conf.GetPositions()*[-1, 1, 1])
        self.assertFalse(b.drawing_stereo_matches(Chem, mol, index))

    def test_selects_lowest_converged_mmff94s_energy_and_uses_uff_when_needed(self):
        from rdkit.Chem import rdForceFieldHelpers as ff
        original, energies = ff.MMFFOptimizeMoleculeConfs, []
        def record(*args, **kwargs):
            self.assertEqual(kwargs['mmffVariant'], 'MMFF94s')
            scores = original(*args, **kwargs)
            energies.extend(e for status,e in scores if status == 0)
            return scores
        with patch.object(ff, 'MMFFOptimizeMoleculeConfs', record):
            result = b.generate_drawing_3d({'smiles':'CCCCCCCC', 'conformers':8})
        self.assertGreater(len(energies), 1)
        self.assertTrue(result['selectedConverged'])
        self.assertEqual(result['converged'], len(energies))
        self.assertAlmostEqual(result['energyKcalMol'], min(energies))
        fallback = b.generate_drawing_3d({'smiles':'B(O)O', 'conformers':2})
        self.assertEqual(fallback['forceField'], 'UFF')
        self.assertTrue(np.isfinite(fallback['energyKcalMol']))
