'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const context=vm.createContext({self:{}});
for (const name of ['orbitals-data','molecular-surfaces']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'),context);
}
const {VolumeData,MolecularSurfaces}=context.self.MoleculeVisualizer;
const carbon={element:'C',x:0,y:0,z:0};
const near=(actual,wanted,tolerance)=>assert.ok(Math.abs(actual-wanted)<tolerance,`${actual} differs from ${wanted}`);

test('vdW and SAS meshes reproduce single-atom radii and face the exterior',()=>{
  for (const [mode,wanted] of [['vdw',1.7],['sas',3.1]]) {
    const mesh=MolecularSurfaces.makeSurface([carbon],mode,1.4,0.25);
    assert.ok(mesh.positive.length>1000);
    assert.equal(mesh.negative.length,0);
    assert.ok(mesh.spacing>=0.25 && mesh.spacing<=0.32);
    assert.equal(mesh.coarsened,mesh.spacing>0.25);
    for (let i=0;i<mesh.positive.length;i+=9) {
      const [ax,ay,az,bx,by,bz,cx,cy,cz]=mesh.positive.subarray(i,i+9);
      for (const r of [Math.hypot(ax,ay,az),Math.hypot(bx,by,bz),Math.hypot(cx,cy,cz)]) near(r,wanted,.022);
      const ux=bx-ax,uy=by-ay,uz=bz-az,vx=cx-ax,vy=cy-ay,vz=cz-az;
      assert.ok(ax*(uy*vz-uz*vy)+ay*(uz*vx-ux*vz)+az*(ux*vy-uy*vx)>0);
    }
  }
  assert.throws(()=>MolecularSurfaces.makeSurface([{...carbon,element:'Xx'}],'vdw',0,.25),/半径/);
  assert.throws(()=>MolecularSurfaces.makeSurface([carbon],'sas',-1,.25),/プローブ半径/);
});

test('overlapping atomic spheres form one union surface without an internal sphere seam',()=>{
  const atoms=[{...carbon,x:-.8},{...carbon,x:.8}];
  const mesh=MolecularSurfaces.makeSurface(atoms,'vdw',0,.22);
  let minX=Infinity,maxX=-Infinity;
  for(let i=0;i<mesh.positive.length;i+=3){
    const [x,y,z]=mesh.positive.subarray(i,i+3);
    near(Math.min(Math.hypot(x+.8,y,z),Math.hypot(x-.8,y,z)),1.7,.045);
    minX=Math.min(minX,x);
    maxX=Math.max(maxX,x);
  }
  near(minX,-2.5,.03);
  near(maxX,2.5,.03);
});

test('SAS omits closed pockets that the probe center cannot reach from outside',()=>{
  const atoms=['x','y','z'].flatMap(axis=>[-3.4,3.4].map(offset=>({...carbon,[axis]:offset})));
  const mesh=MolecularSurfaces.makeSurface(atoms,'sas',1.4,.28);
  let closest=Infinity;
  for(let i=0;i<mesh.positive.length;i+=3)closest=Math.min(closest,Math.hypot(...mesh.positive.subarray(i,i+3)));
  assert.ok(closest>2.8,`closed pocket was shown at distance ${closest} Å`);
});

function analyticCube(origin=[-3,-3,-3],size=17){
  const steps=[[.5,.05,.02],[.07,.5,.04],[.02,.06,.5]];
  const field=['Linear potential','Synthetic ESP interpolation reference',`1 ${origin.join(' ')} 2`,
    ...steps.map(axis=>`${-size} ${axis.join(' ')}`),'6 6 0 0 0'];
  for (let i=0;i<size;i++) for (let j=0;j<size;j++) for (let k=0;k<size;k++) {
    const [x,y,z]=origin.map((o,axis)=>o+i*steps[0][axis]+j*steps[1][axis]+k*steps[2][axis]);
    field.push(`${x} ${3*x-2*y+4*z-.2}`);
  }
  return VolumeData.parseCube(field.join('\n')+'\n');
}

test('ESP uses the selected Cube column and interpolates the skew grid in Å',()=>{
  const source=analyticCube(),sample=MolecularSurfaces.sampleCube(source,1);
  near(sample(.4,.1,-.3),-.4,1e-6);
  assert.ok(Number.isNaN(sample(100,100,100)));
  const mesh=MolecularSurfaces.makeSurface([carbon],'vdw',0,.28);
  const mapped=MolecularSurfaces.paintEsp(mesh,source,1);
  assert.equal(mapped.missingPotential,0);
  assert.ok(mapped.potentialRange>7);
  for (let i=0;i<mesh.positive.length;i+=9) {
    const centroid=[0,1,2].map(axis=>(mesh.positive[i+axis]+mesh.positive[i+axis+3]+mesh.positive[i+axis+6])/3);
    near(mapped.potential[i/9],3*centroid[0]-2*centroid[1]+4*centroid[2]-.2,2e-6);
  }
  const partial=MolecularSurfaces.paintEsp(mesh,analyticCube([-1.5,-1.5,-1.5],8),1);
  assert.ok(partial.missingPotential>0 && partial.missingPotential<partial.potential.length);
  assert.throws(()=>MolecularSurfaces.paintEsp(mesh,analyticCube([15,15,15]),1),/格子範囲/);
});

test('signed contours omit the phase excluded by the selected polarity',()=>{
  const source=analyticCube();
  const both=VolumeData.surface(source,0,.5);
  const positive=VolumeData.surface(source,0,.5,undefined,'positive');
  const negative=VolumeData.surface(source,0,.5,undefined,'negative');
  assert.ok(both.positive.length>0 && both.negative.length>0);
  assert.equal(positive.negative.length,0);
  assert.equal(negative.positive.length,0);
  assert.deepEqual(positive.positive,both.positive);
  assert.deepEqual(negative.negative,both.negative);
});
