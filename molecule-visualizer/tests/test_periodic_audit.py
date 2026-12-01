"""Periodic geometry regressions with independent lattice enumeration and projections."""
import importlib.util
import itertools
import tempfile
import unittest

import numpy as np
from test_engine import b, CONFIG


class PeriodicAudit(unittest.TestCase):
    def test_tblite_rejects_mixed_boundaries_at_submission_and_construction(self):
        raw = {'symbols':['He'], 'images':[[[0.,0.,0.]]]}
        for mask in itertools.product([False,True], repeat=3):
            cell = {'vectors':(np.eye(3)*8).tolist(), 'pbc':list(mask)}
            if any(mask) and not all(mask):
                with self.assertRaisesRegex(ValueError, '部分周期'):
                    b.validate({**raw,'cell':cell}, 'tblite')
                with self.assertRaisesRegex(ValueError, '部分周期'):
                    b.TBLiteEngine({**raw,'cell':cell}, CONFIG, '.')
                self.assertEqual(b.validate({**raw,'cell':cell}, 'llmlip')['cell'], cell)
            else:
                self.assertEqual(b.validate({**raw,'cell':cell}, 'tblite')['cell'], cell)

    def test_oblique_free_axis_and_unreduced_lattice_against_enumerated_images(self):
        for vectors,mask,delta in [
            ([[4,0,0],[2,4,0],[1.8,2,1]],[True,True,False],[-5.5,3.26,9.71]),
            ([[4,0,0],[3.9,.3,0],[.3,.2,5]],[True]*3,[-2.9263,1.2313,.10543]),
        ]:
            cell = {'vectors':vectors, 'pbc':mask}
            offsets=np.array(list(itertools.product(*[range(-12,13) if m else [0] for m in mask])))@vectors
            copies=delta+offsets
            shortest=copies[np.argmin(np.linalg.norm(copies,axis=1))]
            mic,length=b.find_mic(delta,vectors,mask)
            np.testing.assert_allclose(mic,shortest,atol=1.e-13)
            p=np.array([[0.,0.,0.],delta,[.21,.8,1.4],[.7,.2,.15]])
            coords=[{'type':t,'atoms':list(range(n))} for t,n in [('distance',2),('angle',3),('dihedral',4)]]
            self.assertAlmostEqual(b.internal_coordinate_values(p,coords,cell)[0],length,places=12)
            # Independent unwrapped consecutive bonds give values for all three coordinates.
            unwrapped=[p[0]]
            for step in np.diff(p,axis=0):
                images=step+offsets
                unwrapped.append(unwrapped[-1]+images[np.argmin(np.linalg.norm(images,axis=1))])
            np.testing.assert_allclose(b.internal_coordinate_values(p,coords,cell),
                                       b.internal_coordinate_values(unwrapped,coords), atol=1e-10)
            jac=b.internal_coordinate_jacobian(p,coords,cell)
            for k in range(p.size):
                plus=p.copy();minus=p.copy();plus.flat[k]+=1e-6;minus.flat[k]-=1e-6
                finite=(b.internal_coordinate_values(plus,coords,cell)-b.internal_coordinate_values(minus,coords,cell))/(2e-6)
                np.testing.assert_allclose(jac[:,k],finite,atol=3e-7)

    def test_fractional_and_distance_constraints_on_periodic_skew_cell(self):
        lattice=np.array([[4.,0.,0.],[2.,4.,0.],[.5,.2,6.]])
        start=np.array([[0.,0.,0.],[0.,.8,0.],[1.,1.,.2]])
        raw=dict(symbols=['He']*3,images=[start.tolist()],cell={'vectors':lattice.tolist(),'pbc':[True]*3},
                 mode='optimize',optimizer='lbfgs',maxSteps=150,maxMove=.08,fmax=1e-5,
                 fixedAtoms=[0],fixedComponents=[{'atom':1,'axes':[True,False,True],'basis':'fractional'}])
        target=np.array([[.5,.2,.1],[1.7,1.9,.9],[1.8,.4,.5]])
        def well(index,p):
            delta=p-target
            return .5*np.vdot(delta,delta),-delta
        for coupled in [False,True]:
            options=dict(raw)
            if coupled:
                options['internalConstraints']=[{'type':'distance','atoms':[1,2],'value':1.1}]
            data=b.validate(options,'tblite')
            result=b.calculate_job(data,well,tempfile.gettempdir())
            self.assertTrue(result['converged'])
            frames=np.array(result['trajectory']['images'])
            np.testing.assert_array_equal(frames[:,0],np.zeros_like(frames[:,0]))
            displacement=(frames[:,1]-start[1])@np.linalg.inv(lattice)
            np.testing.assert_allclose(displacement[:,[0,2]],0.,atol=2e-12)
            self.assertGreater(displacement[-1,1],.1)
            if coupled:
                np.testing.assert_allclose(np.linalg.norm(frames[:,2]-frames[:,1],axis=1),1.1,atol=1e-8)
            else:
                u=lattice[1]/np.linalg.norm(lattice[1])
                expected=start[1]+np.dot(target[1]-start[1],u)*u
                np.testing.assert_allclose(frames[-1,1],expected,atol=1e-6)

    @unittest.skipUnless(importlib.util.find_spec('tblite'), 'requires native tblite')
    def test_native_hydrogen_scan_across_mgo_cell_boundary(self):
        from ase import Atom
        from ase.build import bulk
        atoms=bulk('MgO','rocksalt',a=4.212,cubic=True)
        atoms.center(vacuum=8.,axis=2)
        oxygen=next(a.index for a in atoms if a.symbol=='O' and a.z>9)
        hydrogen=len(atoms)
        atoms.append(Atom('H',atoms.positions[oxygen]+atoms.cell[0]+[.18,0,1.]))
        target={'type':'distance','atoms':[oxygen,hydrogen],'start':1.,'stop':1.1,'points':3}
        request={'mode':'scan','multiplicity':2,'symbols':atoms.get_chemical_symbols(),
                 'images':[atoms.positions.tolist()],'cell':{'vectors':atoms.cell.tolist(),'pbc':[True]*3},
                 'fixedAtoms':list(range(hydrogen)),'fmax':.005,'maxSteps':60,'maxMove':.04,
                 'optimizer':'lbfgs','scan':{'coordinates':[target],'stopOnFailure':True}}
        with tempfile.TemporaryDirectory() as directory:
            data=b.validate(request,'tblite')
            result=b.calculate_job(data,b.TBLiteEngine(data,CONFIG,directory),directory)
        self.assertTrue(result['converged'])
        for frame,d in zip(result['images'],[1.,1.05,1.1],strict=True):
            np.testing.assert_array_equal(frame[:hydrogen],atoms.positions[:hydrogen])
            delta=np.subtract(frame[hydrogen],frame[oxygen])-atoms.cell[0]
            self.assertAlmostEqual(np.linalg.norm(delta),d,places=7)
        energies=np.asarray(result['energies'])
        # Same sheet as the earlier surface audit, fixed-cell GFN2-xTB, not a DFT benchmark.
        np.testing.assert_allclose(energies-energies[0],[0.,.11017,.26023],atol=.002)
