'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const context={self:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','orbitals-data.js'),'utf8'),context);
const volume=context.self.MoleculeVisualizer.VolumeData;
const fixture=name=>fs.readFileSync(path.join(__dirname,'fixtures','orbitals',name),'utf8');
const nearly=(actual,expected,tolerance=1e-10)=>assert.ok(Math.abs(actual-expected)<tolerance,
  `${actual} should be within ${tolerance} of ${expected}`);

test('an independently computed H₂ LUMO matches FCHK values at every CUBE grid point',()=>{
  const source=volume.parseFchk(fixture('h2-sto3g.fchk'));
  const cube=volume.parseCube(fixture('h2-sto3g-lumo.cube'));
  assert.equal(source.atoms.length,2);
  assert.equal(source.charge,0);
  assert.equal(source.multiplicity,1);
  nearly(source.atoms[0].z,-0.7*volume.BOHR);
  assert.equal(source.defaultField,0);
  assert.equal(source.fields[0].name,'MO 1 HOMO');
  assert.equal(source.fields[1].name,'MO 2 LUMO');
  nearly(source.fields[0].energy,-.57820298,1e-8);
  const {dimensions,steps,origin,values}=cube.grid;
  const {evaluate}=volume.orbitalEvaluator(source,1);
  let i=0,maxError=0;
  for (let x=0;x<dimensions[0];x++) for (let y=0;y<dimensions[1];y++) for (let z=0;z<dimensions[2];z++) {
    const xyz=origin.map((value,axis)=>
      (value+x*steps[0][axis]+y*steps[1][axis]+z*steps[2][axis])/volume.BOHR);
    maxError=Math.max(maxError,Math.abs(evaluate(...xyz)-values[i++]));
  }
  assert.equal(i,values.length);
  assert.ok(maxError<3e-6,`maximum difference from PySCF CUBE: ${maxError}`);
  const mesh=volume.surface(source,1,.05);
  assert.ok(mesh.positive.length>0 && mesh.negative.length>0);
  assert.equal(mesh.touchesBounds,false);
  const meanZ=triangles=>triangles.filter((_v,i)=>i%3===2).reduce((sum,value)=>sum+value,0)/(triangles.length/3);
  assert.ok(meanZ(mesh.positive)*meanZ(mesh.negative)<0,'the H₂ antibonding orbital changes sign across the midpoint');
  nearly(meanZ(mesh.positive),-meanZ(mesh.negative),.03);
});

function interleavedCube(signedAtomCount=-1) {
  // f=x and g=-x sampled on a sheared Angstrom grid, z is the inner loop.
  const fieldData=Array.from({length:8},(_,i)=>i<4?'0 0':'1D+00 -1D+00').join('\n');
  const fields=signedAtomCount<0?'2\n  11 17\n':'';
  return 'Two fields\n\n'+signedAtomCount+' 5 6 7'+(signedAtomCount<0?'':' 2')+'\n'
    +'-2 1 0 0\n-2 0.2 2 0\n-2 0 0.1 3\n1 1.0 5 6 7\n'+fields+fieldData+'\n';
}

test('cube uses signed axis units, orbital IDs, interleaved fields and sheared grid coordinates',()=>{
  const source=volume.parseCube(interleavedCube());
  assert.deepEqual(Array.from(source.fields,field=>field.id),[11,17]);
  assert.deepEqual(Array.from(source.grid.values),[0,0,0,0,0,0,0,0,1,-1,1,-1,1,-1,1,-1]);
  assert.equal(source.atoms[0].x,5);
  const first=volume.surface(source,0,.5);
  const second=volume.surface(source,1,.5);
  assert.equal(first.positive.length,second.negative.length);
  assert.equal(first.negative.length,0);
  assert.equal(second.positive.length,0);
  assert.equal(first.touchesBounds,true);
  for (let i=0;i<first.positive.length;i+=3) {
    const [x,y,z]=first.positive.subarray(i,i+3);
    const gridZ=(z-7)/3;
    const gridY=(y-6-.1*gridZ)/2;
    nearly(x,5.5+.2*gridY,1e-6);
  }
  const val=volume.parseCube(interleavedCube(1));
  assert.equal(val.fields.length,2);
  assert.equal(val.fields[1].name,'格子データ 2');
  assert.throws(()=>volume.parseCube(interleavedCube()+' 1'),/個数/);
  assert.throws(()=>volume.parseCube(interleavedCube().replace('-2 1 0 0','2 1 0 0')),/単位指定/);
});

function analyticFixture(types, options={}) {
  const orbitals=types.reduce((n,t)=>n+({[-1]:4,[-2]:5,2:6,[-3]:7,3:10,[-4]:9,4:15,0:1,1:3}[t]),0);
  const identity=Array.from({length:orbitals**2},(_,i)=>i%(orbitals+1)===0?1:0);
  const array=(label,datatype,values)=>label+'   '+datatype+'   N= '+values.length+'\n'+values.join(' ');
  return [
    'synthetic primitive basis', 'SP RHF example',
    'Number of basis functions   I   '+orbitals,
    'Charge   I   0', 'Multiplicity   I   2',
    'Number of alpha electrons   I   1','Number of beta electrons   I   0',
    array('Atomic numbers','I',[1]),
    array('Current cartesian coordinates','R',[0,0,0]),
    array('Shell types','I',types),
    array('Shell to atom map','I',types.map(()=>1)),
    array('Number of primitives per shell','I',types.map(()=>1)),
    array('Primitive exponents','R',types.map(()=>.5)),
    array('Contraction coefficients','R',types.map(()=>1)),
    array('P(S=P) Contraction coefficients','R',types.map(()=>.7)),
    array('Alpha MO coefficients','R',identity),
    ...(options.beta?[array('Beta MO coefficients','R',identity.map(x=>-x))]:[])
  ].join('\n')+'\n';
}

test('FCHK uses separate SP radial coefficients and Cartesian/spherical d ordering and phases',()=>{
  const source=volume.parseFchk(analyticFixture([-1,-2,2],{beta:true}));
  assert.equal(source.fields.length,30);
  assert.equal(source.fields[0].name,'α MO 1 HOMO');
  assert.equal(source.fields[15].name,'β MO 1 LUMO');
  const sw=(x,y,z)=>Math.pow(1/Math.PI,.75)*Math.exp(-.5*(x*x+y*y+z*z));
  const value=(k,x,y,z)=>volume.orbitalEvaluator(source,k).evaluate(x,y,z);
  const [x,y,z]=[.22,-.53,.71];
  const reference=sw(x,y,z);
  nearly(value(0,x,y,z),reference);
  nearly(value(1,x,y,z),.7*Math.SQRT2*x*reference);
  nearly(value(2,x,y,z),.7*Math.SQRT2*y*reference);
  nearly(value(3,x,y,z),.7*Math.SQRT2*z*reference);
  const pure=2/Math.sqrt(3)*reference;
  nearly(value(4,x,y,z),pure*(z*z-(x*x+y*y)/2));
  nearly(value(5,x,y,z),pure*Math.sqrt(3)*x*z);
  nearly(value(6,x,y,z),pure*Math.sqrt(3)*y*z);
  nearly(value(7,x,y,z),pure*Math.sqrt(3)*(x*x-y*y)/2);
  nearly(value(8,x,y,z),pure*Math.sqrt(3)*x*y);
  nearly(value(9,x,y,z),pure*x*x);
  nearly(value(10,x,y,z),pure*y*y);
  nearly(value(11,x,y,z),pure*z*z);
  nearly(value(12,x,y,z),2*x*y*reference);
  nearly(value(13,x,y,z),2*x*z*reference);
  nearly(value(14,x,y,z),2*y*z*reference);
  nearly(value(15,x,y,z),-reference);
});

test('FCHK spherical f/g m=0 and Cartesian f/g match normalized Gaussian powers',()=>{
  const source=volume.parseFchk(analyticFixture([-3,3,-4,4]));
  assert.equal(source.fields.length,41);
  const [x,y,z]=[.22,-.53,.71],r2=x*x+y*y+z*z;
  const reference=Math.pow(1/Math.PI,.75)*Math.exp(-.5*r2);
  const value=k=>volume.orbitalEvaluator(source,k).evaluate(x,y,z);
  nearly(value(0),Math.sqrt(8/15)*reference*(5*z*z*z-3*z*r2)/2);
  nearly(value(7),Math.sqrt(8/15)*reference*x*x*x);
  nearly(value(16),Math.sqrt(8)*reference*x*y*z);
  nearly(value(17),Math.sqrt(16/105)*reference*(35*z**4-30*z*z*r2+3*r2*r2)/8);
  nearly(value(26),Math.sqrt(16/105)*reference*z**4);
  nearly(value(40),Math.sqrt(16/105)*reference*x**4);
});

test('coordinate-only and unsupported FCHK retain geometry and explain why no orbital can be selected',()=>{
  const minimal='Geometry\nSP HF\nAtomic numbers I N= 1\n 1\nCurrent cartesian coordinates R N= 3\n 0 0 0\n';
  const source=volume.parseFchk(minimal);
  assert.equal(source.atoms.length,1);
  assert.equal(source.fields.length,0);
  assert.match(source.notice,/座標のみ/);
  const invalid=volume.parseFchk(analyticFixture([0]).replace('Shell types   I   N= 1\n0','Shell types   I   N= 1\n5'));
  assert.equal(invalid.atoms.length,1);
  assert.match(invalid.notice,/gまで/);
  assert.throws(()=>volume.parseFchk(minimal.replace('0 0 0','0 0')),/途中/);
});
