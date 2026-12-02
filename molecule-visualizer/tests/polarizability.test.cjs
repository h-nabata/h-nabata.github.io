const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({console, TextDecoder});
vm.runInContext('window = globalThis',context);
for (const name of ['model','io','structure-analysis','vibration-import','polarizability']) {
  vm.runInContext(readFileSync(join(__dirname,'..',name + '.js'),'utf8'),context,{filename:name + '.js'});
}
const Polar = context.MoleculeVisualizer.Polarizability;
const plain = value => JSON.parse(JSON.stringify(value));
const close = (actual, expected, tolerance = 1e-12) => assert.ok(Math.abs(actual - expected) < tolerance,`${actual} ≈ ${expected}`);
const packed = ' Exact polarizability: 1.1D+01 1.00D+00 13.0\n   -2.0D0 3.0 1.7E+01\n';
const tensor = [[11,1,-2],[1,13,3],[-2,3,17]];

function orientation(kind, points) {
  const header = ` ${kind} orientation:\n ------------------------------------\n Center Atomic Atomic Coordinates (Angstroms)\n Number Number Type X Y Z\n ------------------------------------\n`;
  return header + points.map(([z,...xyz],i)=>` ${i+1} ${z} 0 ${xyz.join(' ')}`).join('\n') + '\n ------------------------------------\n';
}

const water = [[8,0,0,0],[1,.96,0,0],[1,-.23,.92,0]];

test('packed Gaussian polarizability uses lower triangular order, wrapped D numbers and preceding Standard geometry',()=>{
  const log = ' Charge = 0 Multiplicity = 1\n' + orientation('Standard',water) + packed;
  const [entry] = Polar.parseGaussianLog(log);
  assert.deepEqual(plain(entry.matrix),tensor);
  assert.equal(entry.frequencyAU,null);
  assert.equal(entry.geometry.kind,'Standard');
  assert.equal(entry.geometry.charge,0);
  assert.equal(entry.geometry.multiplicity,1);
  assert.deepEqual(plain(entry.geometry.symbols),['O','H','H']);
  assert.equal(entry.geometry.line,2);
  assert.equal(entry.line,11);
});

test('SCF polarizability accepts both static and dynamic Gaussian matrices but rejects missing or asymmetric rows',()=>{
  const scf = ' SCF Polarizabilityfor W=    0.000000:\n    1   2   3\n  1 11.0D0\n  2 1.D0 13.0D0\n  3-2.D0 3.0D0 17.0D0\n';
  const full = ' SCF Polarizability for W=    0.10:\n    1   2   3\n  1 11.0D0 1.D0 -2.D0\n  2 1.D0 13.0D0 3.D0\n  3 -2.D0 3.0D0 17.0D0\n';
  const records = Polar.parseGaussianLog(scf+full+full.replace('1.D0 13.0','2.D0 13.0') + scf.replace(/  3-2.+\n/,''));
  assert.deepEqual(plain(records.map(entry=>entry.matrix)),[tensor,tensor]);
  assert.deepEqual(plain(records.map(entry=>entry.frequencyAU)),[0,.1]);
});

test('labeled Alpha keeps first (au) column, honors the declared orientation, and leaves dipole orientation detached',()=>{
  const alpha = ' Dipole polarizability, Alpha (input orientation).\n (esu units = cm**3 , SI units = C**2 m**2 J**-1)\n Alpha(0;0):\n              (au) (10**-24 esu) (10**-40 SI)\n iso 13.66667 9.999 77.25\n aniso 5.01 9.999 77.25\n xx 11.0D+00 9.999 77.25\n yx 1.0D+00 9.999 77.25\n yy 1.3D+01 9.999 77.25\n zx -2.0D+00 9.999 77.25\n zy 3.0D+00 9.999 77.25\n zz 1.7D+01 9.999 77.25\n';
  const [entry,dipole] = Polar.parseGaussianLog(orientation('Input',water) + alpha + alpha.replace('input','dipole'));
  assert.deepEqual(plain(entry.matrix),tensor);
  assert.equal(entry.frequencyAU,0);
  assert.equal(entry.geometry.kind,'Input');
  assert.equal(dipole.geometry,null);
  assert.equal(Polar.parseGaussianLog(alpha.replace('(au)','(esu)')).length,0);
});

test('wrong geometry, incomplete record, Link1 and non-exact lines never masquerade as a matching tensor',()=>{
  const inputChanged = water.map(([z,x,y,t],i)=>[z,i===2 ? x+.2 : x,y,t]);
  const [first, second, third] = Polar.parseGaussianLog(orientation('Standard',water) + packed + orientation('Input',inputChanged) + packed + '--Link1--\n' + packed);
  assert.ok(first.geometry);
  assert.equal(second.geometry,null);
  assert.equal(third.geometry,null);
  assert.equal(third.job,2);
  assert.equal(Polar.parseGaussianLog(packed.replace('Exact','Approx')).length,0);
  assert.equal(Polar.parseGaussianLog(packed.replace('1.7E+01','********')).length,0);
  assert.equal(Polar.parseGaussianLog(' First dipole hyperpolarizability: 11 1 13 -2 3 17\n').length,0);
});

test('symmetric eigenvectors reconstruct a mixed tensor, with stable isotropic and anisotropic invariants',()=>{
  const result = Polar.principal(tensor);
  for (const {value,direction} of result.eigen) {
    close(Math.hypot(...direction),1);
    tensor.forEach((row,i)=>close(row.reduce((sum,x,j)=>sum+x*direction[j],0),value*direction[i]));
  }
  for (let i=0;i<3;i++) for (let j=0;j<i;j++) close(result.eigen[i].direction.reduce((sum,x,k)=>sum+x*result.eigen[j].direction[k],0),0);
  close(result.isotropic,41/3);
  const indefinite = Polar.principal([[7,4,0],[4,7,0],[0,0,-2]]);
  [11,3,-2].forEach((value,i)=>close(indefinite.eigen[i].value,value));
  close(indefinite.anisotropy,Math.sqrt(129));
  const isotropic = Polar.principal([[5,0,0],[0,5,0],[0,0,5]]);
  assert.ok(isotropic.degenerate);
  close(isotropic.anisotropy,0);
});

test('matching atoms and electronic states allow small differences due to printed precision and translation',()=>{
  const [entry] = Polar.parseGaussianLog(' Charge = 0 Multiplicity = 1\n' + orientation('Standard',water) + packed);
  const atoms = water.map(([z,x,y,t])=>({element:z===8?'O':'H',x:x+1+1e-6,y:y-2,z:t+3}));
  const center = Polar.geometryMatch({atoms},entry.geometry);
  close(center[0],1+(0+.96-.23)/3+1e-6);
  close(center[1],-2+.92/3);
  close(center[2],3);
  assert.equal(Polar.geometryMatch({atoms:[atoms[0],atoms[2],atoms[1]]},entry.geometry),null);
  assert.equal(Polar.geometryMatch({atoms:atoms.map(atom=>({...atom,x:-atom.y,y:atom.x}))},entry.geometry),null);
  assert.equal(Polar.geometryMatch({atoms,metadata:{totalCharge:1,multiplicity:2}},entry.geometry),null);
  assert.equal(Polar.geometryMatch({atoms,metadata:{cell:{pbc:[false,true,false]}}},entry.geometry),null);
});
