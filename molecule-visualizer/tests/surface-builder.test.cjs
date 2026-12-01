const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({window: {}, console});
for (const file of ['model', 'bonding', 'geometry', 'io', 'periodic', 'surface-builder']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file + '.js'), 'utf8'), context);
}
const {Model: M, Periodic: P} = context.window.MoleculeVisualizer;
const json = value => JSON.parse(JSON.stringify(value));

test('supercell replicates fixed sites, image-crossing bonds and suppression without stale results', () => {
  const s = M.createState({atoms: [
    {id:'a1',element:'C',x:.1}, {id:'a2',element:'C',x:3.2}, {id:'a3',element:'H',x:.1,y:1}
  ], metadata: {
    cell: P.cell([[4,0,0],[0,5,0],[0,0,6]]),
    constraints: {schema:'molecule-fixed-atoms/1',enabled:true,fixedAtomIds:['a2']},
    optimization: {fixedComponents:[{id:'f1',atomId:'a3',basis:'fractional',axes:[true,false,false],enabled:true}]},
    suppressedBondKeys: ['a1::a3'], externalCalculation: {energyEV:-1}, afirCalculation: {step:4}
  }, bonds:[{id:'b1',atom1:'a1',atom2:'a2',order:2,source:'manual'}]});
  const sc=P.supercell(s,[2,1,1]), ids=sc.atoms.map(a=>a.id);
  assert.equal(sc.atoms[0].id,s.atoms[0].id);
  assert.deepEqual(json(sc.metadata.constraints.fixedAtomIds),[ids[1],ids[4]]);
  assert.deepEqual(json(sc.metadata.optimization.fixedComponents.map(r=>[r.atomId,r.basis])),[[ids[2],'fractional'],[ids[5],'fractional']]);
  assert.equal(new Set(sc.metadata.optimization.fixedComponents.map(r=>r.id)).size,2);
  const manual=sc.bonds.filter(b=>b.source==='manual');
  assert.deepEqual(json(manual.map(b=>[b.atom1,b.atom2,b.order])),[[ids[0],ids[4],2],[ids[3],ids[1],2]]);
  assert.deepEqual(json(sc.metadata.suppressedBondKeys),[M.normalizeBondKey(ids[0],ids[2]),M.normalizeBondKey(ids[3],ids[5])]);
  assert.equal(sc.metadata.externalCalculation,undefined);
  assert.equal(sc.metadata.afirCalculation,undefined);
  assert.deepEqual(json(s.metadata.constraints.fixedAtomIds),['a2']);
});

test('Miller cuts preserve site counts, face area, spacing, vacuum and periodicity', () => {
  const {build}=context.window.MoleculeVisualizer.SurfaceBuilder;
  const s=M.createState({atoms:[{id:'si',element:'Si',x:0,y:0,z:0}],
    metadata:{cell:P.cell([[3,0,0],[.5,4,0],[.2,-.6,5]]),constraints:{schema:'molecule-fixed-atoms/1',enabled:true,fixedAtomIds:['si']}}});
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
  for(const [h,k,l] of [[0,0,1],[-1,0,0],[1,1,1],[2,-1,3],[-7,3,2]]) {
    const normalX=h/3, normalY=(k-.5*normalX)/4, normalZ=(l-.2*normalX+.6*normalY)/5;
    const spacing=1/Math.hypot(normalX,normalY,normalZ);
    const slab=build(s,[h,k,l],4,7.5,true), c=slab.metadata.cell;
    assert.equal(slab.atoms.length,4);
    assert.equal(new Set(slab.metadata.constraints.fixedAtomIds).size,4);
    near(c.vectors[0][0]*c.vectors[1][1],60/spacing);
    near(c.vectors[2][2],3*spacing+15);
    slab.atoms.forEach((a,i)=>near(a.z,7.5+i*spacing));
    assert.deepEqual(json(c.pbc),[true,true,true]);
  }
  const slab=build(s,[0,0,2],1,7.5);
  near(slab.metadata.cell.vectors[2][2],15);
  assert.deepEqual(json(slab.metadata.cell.pbc),[true,true,false]);
  assert.throws(()=>build(s,[0,0,0],3,5));
  assert.throws(()=>build(s,[1,0,0],2001,5));
  assert.throws(()=>build(s,[1,0,0],3,0));
  s.metadata.optimization={fixedComponents:[{enabled:true,atomId:'si'}]};
  assert.throws(()=>build(s,[1,0,0],3,5),/方向固定/);
});

test('NaCl rocksalt (111) termination alternates ionic planes',()=>{
  const {build}=context.window.MoleculeVisualizer.SurfaceBuilder, a=5.64;
  const sites=[[0,0,0],[0,.5,.5],[.5,0,.5],[.5,.5,0]];
  const s=M.createState({atoms:['Na','Cl'].flatMap((element,i)=>sites.map(([x,y,z])=>({
    element,x:((x+i*.5)%1)*a,y:y*a,z:z*a}))),metadata:{cell:P.cell([[a,0,0],[0,a,0],[0,0,a]])}});
  const slab=build(s,[1,1,1],3,8);
  const planes=Map.groupBy(slab.atoms,atom=>Math.round((atom.z-8)*2*Math.sqrt(3)/a));
  assert.equal(planes.size,6);
  for(const [layer,atoms] of planes){
    assert.equal(atoms.length,4);
    assert.ok(atoms.every(atom=>atom.element===(layer%2?'Cl':'Na')));
  }
});

test('slab preserves site occupancy and masses; respects disabled mapped selective flags',()=>{
  const {build}=context.window.MoleculeVisualizer.SurfaceBuilder;
  const s=M.createState({atoms:[{element:'C',selective:['F','T','T'],xyzExtras:{occupancy:{type:'R',values:['0.5']},mass:{type:'R',values:['13']}}}],
    metadata:{cell:P.cell([[4,0,0],[0,4,0],[0,0,4]]),selectiveImported:true,optimization:{fixedComponents:[]}}});
  const slab=build(s,[1,1,1],2,8);
  for(const atom of slab.atoms)assert.deepEqual(json(atom.xyzExtras),json(s.atoms[0].xyzExtras));
  s.bonds=[{source:'manual'}];assert.throws(()=>build(s,[1,1,1],2,8),/明示した結合/);
});

test('replication scales explicit net charge and refuses ambiguous coupled constraints',()=>{
  const s=M.createState({atoms:[{element:'Na',charge:1}],metadata:{totalCharge:1,cell:P.cell([[4,0,0],[0,4,0],[0,0,4]])}});
  assert.equal(P.supercell(s,[2,1,2]).metadata.totalCharge,4);
  s.metadata.groupConstraints={enabled:true};
  assert.throws(()=>P.supercell(s,[2,1,1]),/原子団/);
  delete s.metadata.groupConstraints;s.metadata.multiplicity=3;
  assert.throws(()=>P.supercell(s,[2,1,1]),/スピン/);
});
