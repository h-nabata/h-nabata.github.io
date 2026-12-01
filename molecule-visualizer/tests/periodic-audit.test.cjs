const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ctx = vm.createContext({window:{}, console});
for (const name of ['model','bonding','geometry','io','molfile','periodic','formats','structure-import','constraints','optimization','batch']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'),ctx);
}
const {Periodic:P, Constraints:C, Optimization:O, Batch, Formats} = ctx.window.MoleculeVisualizer;
const equal=(a,b)=>assert.deepEqual(JSON.parse(JSON.stringify(a)),b);
const cell=P.cell([[4,0,0],[2,4,0],[.4,.2,6]]);
const poscar=['skew','1',...cell.vectors.map(v=>v.join(' ')),'He','3','Selective dynamics','Cartesian',
  '0 0 0 F F F','0 .8 0 F T F','2 2 1 T T T'].join('\n');
test('POSCAR selective dynamics reach job settings in direct coordinates and honor UI toggles on export',()=>{
  const state=P.parsePOSCAR(poscar),data={mode:'optimize',cell,symbols:['He','He','He']};
  equal(C.forJob(state,data,{fixedAtoms:true}),[0]);
  O.forJob(state,data,{advancedOptimization:true,fractionalConstraints:true});
  equal(data.fixedComponents,[{atom:1,axes:[true,false,true],basis:'fractional'}]);
  assert.throws(()=>O.forJob(state,{...data},{advancedOptimization:true}),/bridge/);
  const start=P.xyz(state.atoms[1]),shift=cell.vectors[1].map(x=>x*.1);
  const frame=state.atoms.map(P.xyz);frame[1]=start.map((v,k)=>v+shift[k]);
  const request={...data, images:[state.atoms.map(P.xyz)]};
  O.checkPositions([frame],request);
  frame[1][0]+=.1;assert.throws(()=>O.checkPositions([frame],request),/方向固定/);
  state.metadata.optimization.fixedComponents[0].enabled=false;
  state.metadata.constraints.enabled=false;
  assert.doesNotMatch(P.toPOSCAR(state),/\bF\b/);
});
test('serialized cell precision does not change path identity or partial boundary flags',()=>{
  const c=P.cell([[4.260844986619438,0,0],[1,4,0],[0,0,15]],[true,true,false]);
  const other=P.cell(c.vectors.map(v=>v.map(x=>+x.toFixed(10))),c.pbc);
  assert.ok(P.sameCell(c,other));assert.ok(P.sameCell(null,undefined));
  const text='1\nLattice="4.260844986619438 0 0 1 4 0 0 0 15" pbc="T T F"\nHe 0 0 0\n';
  assert.equal(Batch.parse(text+text.replace('4.260844986619438','4.2608449866')).length,2);
  other.pbc[2]=true;assert.equal(P.sameCell(c,other),false);
  other.pbc[2]=false;other.vectors[0][0]+=.000001;assert.equal(P.sameCell(c,other),false);
});
test('constraint and scan geometry use bondwise minimum images and ASE torsion convention',()=>{
  const c=P.cell([[10,0,0],[2,9,0],[1,1,12]],[true,true,false]);
  const point=([x,y,z])=>({x,y,z});
  const distance=P.coordinateValue('distance',[[.4,0,0],[9.6,0,0]].map(point),c);
  assert.ok(Math.abs(distance-.8)<1e-12);
  for(const z of [1,-1]){
    const chain=[[9.5,0,0],[.5,0,0],[.5,1,0],[.5,1,z]].map(point);
    assert.ok(Math.abs(P.coordinateValue('angle',chain.slice(0,3),c)-90)<1e-12);
    assert.ok(Math.abs(P.coordinateValue('dihedral',chain,c)-z*90)<1e-12);
  }
});
test('skew cell minimum images match direct enumeration for each periodic-axis mask',()=>{
  const vectors=[[4,0,0],[2,4,0],[1.8,2,1]];
  for(let bitmap=0;bitmap<8;bitmap++){
    const flags=[0,1,2].map(i=>Boolean(bitmap & (1<<i))),c=P.cell(vectors,flags);
    const d=[-5.5,3.26,9.71];
    let min=Infinity;
    const limits=flags.map(flag=>flag?12:0);
    for(let a=-limits[0];a<=limits[0];a++)for(let b=-limits[1];b<=limits[1];b++)for(let k=-limits[2];k<=limits[2];k++){
      const offset=P.cartesian([a,b,k],c);
      min=Math.min(min,Math.hypot(...d.map((x,i)=>x+offset[i])));
    }
    assert.ok(Math.abs(P.minimumImage(d,c).distance-min)<1e-10);
  }
});
test('saved projects import legacy POSCAR flags once; QE coordinates keep Cartesian force masks',()=>{
  const {IO}=ctx.window.MoleculeVisualizer;
  const s=P.parsePOSCAR(poscar);
  delete s.metadata.selectiveImported;delete s.metadata.constraints;delete s.metadata.optimization;
  const migrated=IO.parseProject(IO.stateToProjectText(s));
  equal(C.indices(migrated),[0]);
  assert.equal(migrated.metadata.optimization.fixedComponents[0].basis,'fractional');
  migrated.metadata.constraints.enabled=false;
  equal(C.indices(IO.parseProject(IO.stateToProjectText(migrated))),[]);
  const t=['&system','ibrav=0, nat=2','/','CELL_PARAMETERS angstrom','4 0 0','2 4 0','0 0 8',
    'ATOMIC_POSITIONS crystal','He 0 0 0 0 0 0','He .25 .5 .4 0 1 0'].join('\n');
  const q=Formats.parse(t,'espresso');
  equal(C.indices(q),[0]);const wire={mode:'optimize'};
  O.forJob(q,wire,{advancedOptimization:true});equal(wire.fixedComponents,[{atom:1,axes:[true,false,true]}]);
  assert.throws(()=>P.toPOSCAR(q),/Cartesian/);
});
test('vacuum direction and out-of-plane separation do not enlarge a slab image search',()=>{
  const c=P.cell([[4,0,0],[2,4,0],[18,23,5]],[true,true,false]);
  const result=P.minimumImage([3.9,.1,5000],c);
  equal(Array.from(result.shift,x=>x||0),[-1,0,0]);
  assert.ok(Math.abs(result.vector[0]+.1)<1.e-12&&result.vector[2]===5000);
});
test('integer shear preserves a three-dimensional lattice and its nearest image',()=>{
  // Both bases span Z^3; the unreduced cell triggered the old rectangular search cap.
  const c=P.cell([[1,0,0],[300,1,0],[-200,8,1]]);
  const delta=[812.31,-7.48,-2.73], expected=delta.map(x=>x-Math.round(x));
  const image=P.minimumImage(delta,c), offset=P.cartesian(image.shift,c);
  for(let i=0;i<3;i++){
    assert.ok(Math.abs(image.vector[i]-expected[i])<1e-10);
    assert.ok(Math.abs(delta[i]+offset[i]-expected[i])<1e-10);
  }
});
test('incomplete CIF occupancy survives XYZ roundtrip; exporting a fully occupied POSCAR requires resolved sites',()=>{
  const {Model,IO}=ctx.window.MoleculeVisualizer;
  const text=['data_test','_cell_length_a 6','_cell_length_b 6','_cell_length_c 6',
    '_cell_angle_alpha 90','_cell_angle_beta 90','_cell_angle_gamma 90','loop_',
    '_atom_site_type_symbol','_atom_site_fract_x','_atom_site_fract_y','_atom_site_fract_z',
    '_atom_site_occupancy','C 0 0 0 1','O .5 .5 .5 '].join('\n');
  for(const flag of ['?','.','0.5']){
    const s=Formats.parse(text+flag,'cif');
    const round=IO.parseXYZToState(IO.stateToXYZText(s));
    assert.equal(round.atoms[1].xyzExtras.occupancy.values[0],flag);
    assert.throws(()=>Model.requireFullOccupancy(round.atoms),/占有/);
    assert.throws(()=>P.toPOSCAR(round),/占有/);
  }
});
