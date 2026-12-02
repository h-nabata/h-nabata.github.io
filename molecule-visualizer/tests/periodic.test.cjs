const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const context={window:{},console};vm.createContext(context);for(const file of ['model','bonding','geometry','io','molfile','periodic','history'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file+'.js'),'utf8'),context);
const {IO,Periodic:P,Model:M}=context.window.MoleculeVisualizer;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
test('triclinic fractional conversion and exact minimum image',()=>{const c=P.cell([[4,0,0],[3.9,.8,0],[.5,.3,6]]),f=[.73,-.4,1.1];P.fractional(P.cartesian(f,c),c).forEach((x,i)=>close(x,f[i]));const delta=[3,2.1,-3.4];let best=Infinity;for(let i=-8;i<=8;i++)for(let j=-8;j<=8;j++)for(let k=-8;k<=8;k++){const n=P.cartesian([i,j,k],c);best=Math.min(best,Math.hypot(...delta.map((x,q)=>x-n[q])));}close(P.minimumImage(delta,c).distance,best);assert.throws(()=>P.cell([[1,0,0],[2,0,0],[0,0,1]]));});
test('extended XYZ retains skew cell, partial PBC, extra columns and trajectory',()=>{const text='2\nstep=1 Lattice="4 0 0 1 5 0 0 0 6" pbc="T T F" Properties=species:S:1:pos:R:3:force:R:3\nC .1 .2 .3 1 2 3\nO 3.1 .2 .3 4 5 6\n';const s=IO.parseXYZToState(text+text.replace('step=1','step=2'));assert.equal(s.metadata.trajectory.length,2);const copy=IO.parseXYZToState(IO.stateToXYZText(s));assert.equal(copy.metadata.cell.pbc[2],false);assert.equal(copy.atoms[1].xyzExtras.force.values[2],'6');close(copy.metadata.cell.vectors[1][0],1);assert.equal(s.bonds.length,1);const deep=M.cloneState(s);deep.metadata.cell.vectors[0][0]=99;assert.equal(s.metadata.cell.vectors[0][0],4);assert.throws(()=>IO.stateToMolText(s));const restored=IO.parseProject(IO.stateToProjectText(s));assert.equal(restored.metadata.trajectory.length,2);});
test('POSCAR direct and negative-volume Cartesian scaling round trip with constraints',()=>{const text='test\n-125\n1 0 0\n0 1 0\n0 0 1\nC O\n1 1\nSelective dynamics\nCartesian\n0 0 0 T F T\n.5 .5 .5 F F F\n';const s=P.parsePOSCAR(text);close(s.metadata.cell.vectors[0][0],5);close(s.atoms[1].x,2.5);const copy=P.parsePOSCAR(P.toPOSCAR(s));assert.equal(copy.atoms[0].selective[1],'F');close(copy.atoms[1].x,2.5);assert.throws(()=>P.parsePOSCAR(text+'velocity\n'));});
test('wrapping and supercell preserve fractional positions and scale cell',()=>{const s=IO.parseXYZToState('1\nLattice="3 0 0 1 4 0 0 0 5"\nC 4.5 -2 6\n');P.wrap(s);P.fractional(P.xyz(s.atoms[0]),s.metadata.cell).forEach(x=>assert.ok(x>=0&&x<1));const sc=P.supercell(s,[2,3,1]);assert.equal(sc.atoms.length,6);close(sc.metadata.cell.vectors[0][0],6);close(sc.metadata.cell.vectors[1][1],12);assert.equal(new Set(sc.atoms.map(a=>a.id)).size,6);assert.throws(()=>P.supercell(s,[0,2,2]));});
test('XYZ accepts Unicode spaces and newline variants with or without headers',()=>{
 for(const newline of ['\n','\r','\r\n','\u0085','\u2028','\u2029'])for(const space of [' ','\t','\u3000','\u00a0','\u2009']){
  const body=['O 0 0 0','H .95 0 0','H -.24 .92 0'].map(l=>l.replaceAll(' ',space)).join(newline+newline);
  for(const prefix of ['',`3${newline}${newline}`]){const s=IO.parseXYZToState('\uFEFF'+prefix+body+newline);assert.equal(s.atoms.length,3);close(s.atoms[2].y,.92);}
 }
 assert.throws(()=>IO.parseXYZToState('2\n\nH 0 0 0'));
});
test('TV editor round trip with both header counts, Unicode whitespace, and triangular rotation',()=>{
 const body='C 1 2 3\nO 2 2 3\nTV 4 0 0\nTV 1 5 0\nTV 2 3 6\n';
 for(const prefix of ['', '2\ncell\n','5\ncell\n']){const s=IO.parseXYZToState(prefix+body.replaceAll(' ','\u3000'));assert.equal(s.atoms.length,2);close(s.metadata.cell.vectors[2][1],3);for(const h of [true,false]){const text=P.editorText(s,h);assert.equal((text.match(/^TV /gm)||[]).length,3);const t=IO.parseXYZToState(text);assert.equal(t.atoms.length,2);close(t.metadata.cell.vectors[1][0],1);}}
 assert.throws(()=>IO.parseXYZToState('C 0 0 0\nTV 1 0 0\nTV 0 1 0'));
 assert.throws(()=>IO.parseXYZToState('2\n\nC 0 0 0'));
 const s=IO.parseXYZToState('2\nLattice="0 4 0 -5 1 0 2 3 6"\nC 1 2 3\nO 2 4 3\n'),before=P.fractional(P.xyz(s.atoms[0]),s.metadata.cell),d=Math.hypot(...P.xyz(s.atoms[0]).map((x,i)=>x-P.xyz(s.atoms[1])[i]));
 P.lowerTriangular(s);const v=s.metadata.cell.vectors;close(v[0][1],0);close(v[0][2],0);close(v[1][2],0);P.fractional(P.xyz(s.atoms[0]),s.metadata.cell).forEach((x,i)=>close(x,before[i]));close(Math.hypot(...P.xyz(s.atoms[0]).map((x,i)=>x-P.xyz(s.atoms[1])[i])),d);
});

test('lowering the cell rotates Cartesian restraints and vectors, preserving fractional locks and undo',()=>{
  const text='2\nLattice="0 4 0 -5 1 0 2 3 6" pbc="T T F" Properties=species:S:1:pos:R:3:force:R:3:vel:R:3:move_mask:L:3:mv_fractional_move:L:3\n'
    +'H 1 2 3 1 2 3 4 5 6 F T T T T T\nH 2 4 3 0 0 0 0 0 0 T T T T F T\n';
  const state=IO.parseXYZToState(text), History=context.window.MoleculeVisualizer.History, history=new History();
  state.metadata.externalCalculation={energyEV:-2};
  const original=IO.stateToProjectText(state);
  history.push('lower triangular cell',state);
  P.lowerTriangular(state);
  assert.deepEqual(Array.from(state.metadata.optimization.fixedComponents, row=>Array.from(row.axes)),[[false,true,false],[false,true,false]]);
  assert.deepEqual(Array.from(state.atoms[0].xyzExtras.force.values, Number),[2,-1,3]);
  assert.deepEqual(Array.from(state.atoms[0].xyzExtras.vel.values, Number),[5,-4,6]);
  assert.deepEqual(Array.from(state.metadata.cell.pbc),[true,true,false]);
  assert.equal(state.metadata.externalCalculation,undefined);
  assert.equal(IO.stateToProjectText(history.undo(state)),original);
});

test('lowering the cell refuses an oblique Cartesian restraint before changing the input',()=>{
  const state=IO.parseXYZToState('1\nLattice="3 4 0 -5 1 0 0 0 6" Properties=species:S:1:pos:R:3:move_mask:L:3\nH 1 2 3 F T T\n');
  const original=IO.stateToProjectText(state);
  assert.throws(()=>P.lowerTriangular(state),/Cartesian方向固定/);
  assert.equal(IO.stateToProjectText(state),original);
});

test('XYZ editor aligns atom and TV decimals and preserves numeric precision',()=>{
 const input='3\nSlab Lattice="7.5 0 0 1.2 6.23456789012345 0 .000000000000123 0 12.1" pbc="T T F" Properties=species:S:1:pos:R:3:tag:I:1\n'
   +'Cl -123.45678901234567 1.2e-20 2.34 1\nO 3.25 -1.23456789 0 2\nH 0 14.125 -0.05 3\n';
 const state=IO.parseXYZToState(input), formatted=P.editorText(state);
 const rows=formatted.trimEnd().split('\n').slice(2);
 assert.equal(rows.length,6);
 const decimalColumns=row=>[...row.matchAll(/-?\d+\.\d+(?:e[+-]?\d+)?/g)]
   .map(token=>token.index+token[0].indexOf('.'));
 for(const row of rows)assert.deepEqual(decimalColumns(row),decimalColumns(rows[0]));
 assert.match(formatted,/1\.200000e-20/);
 assert.match(formatted,/\b2\.340000\b/);
 const copy=IO.parseXYZToState(formatted);
 assert.deepEqual(copy.atoms.map(P.xyz),state.atoms.map(P.xyz));
 assert.deepEqual(copy.metadata.cell,state.metadata.cell);
 assert.equal(copy.atoms[0].xyzExtras.tag.values[0],'1');
 assert.match(IO.stateToXYZText(state),/^O 3\.2500000000 -1\.2345678900 0\.0000000000 2$/m);

 const coordinatesOnly=P.editorText(state,false);
 const headerless=IO.parseXYZToState(coordinatesOnly);
 assert.deepEqual(headerless.atoms.map(P.xyz),state.atoms.map(P.xyz));
 assert.deepEqual(headerless.metadata.cell.vectors,state.metadata.cell.vectors);
 assert.equal(headerless.atoms[0].xyzExtras.tag,undefined);
 assert.equal(state.atoms[0].xyzExtras.tag.values[0],'1');
});

test('short polymer repeats expose both bonded images, with skew and partial periodicity',()=>{
  const vectors=[[7.4,0,0],[.4,4.9,0],[.2,0,2.534]];
  const delta=[.74,.58,1.267];
  const shifts=(pbc,v)=>Array.from(P.prepareMinimumImage(P.cell(vectors,pbc))
    .contactShifts(v,.35,1.9),s=>Array.from(s).join(',')).sort();
  assert.deepEqual(shifts([false,false,true],delta),['0,0,-1','0,0,0']);
  assert.deepEqual(shifts([true,true,false],delta),['0,0,0']);
  const translated=delta.map((value,i)=>value+3*vectors[2][i]);
  assert.deepEqual(shifts([true,true,true],translated),['0,0,-3','0,0,-4']);
  const thin=P.prepareMinimumImage(P.cell([[8,0,0],[0,8,0],[0,0,.001]]));
  assert.equal(thin.contactShifts(delta,.35,1.9).length,1);
});

test('cell comparison tolerates export precision and continuous images preserve winding and open directions',()=>{
  const cell=P.cell([[10,0,0],[2.75,7.1234567890123,0],[0,0,18]],[true,true,false]);
  const rounded=P.cell(cell.vectors.map(row=>row.map(x=>Number(x.toFixed(9)))),cell.pbc);
  assert.ok(P.sameCell(cell,rounded));
  assert.ok(!P.sameCell(cell,P.cell(cell.vectors,[true,true,true])));
  assert.ok(!P.sameCell(cell,P.cell([[10.001,0,0],...cell.vectors.slice(1)],cell.pbc)));
  const wrapped=[[[9.7,0,1]],[[.2,0,16]],[[.8,0,19]]];
  const original=JSON.stringify(wrapped);
  const output=P.continuousImages(wrapped,cell);
  assert.deepEqual(JSON.parse(JSON.stringify(output)),[[[9.7,0,1]],[[10.2,0,16]],[[10.8,0,19]]]);
  assert.equal(JSON.stringify(wrapped),original);
  assert.equal(JSON.stringify(P.continuousImages(output,cell)),JSON.stringify(output));
});

test('POSCAR imports active whole-atom and fractional locks and exports the edited selections',()=>{
 const poscar='slab\n1\n4 0 0\n2 5 0\n0 0 12\nO H\n1 2\nSelective dynamics\nCartesian\n0 0 0 F F F\n1 0 .2 F T T\n-.5 .8 0 T T T\n';
 const s=P.parsePOSCAR(poscar);
 assert.equal(s.metadata.constraints.fixedAtomIds[0],s.atoms[0].id);
 assert.equal(s.metadata.optimization.fixedComponents[0].basis,'fractional');
 assert.equal(s.metadata.optimization.fixedComponents[0].atomId,s.atoms[1].id);
 s.metadata.constraints.fixedAtomIds=[s.atoms[2].id];
 const sc=P.supercell(s,[2,1,1]);
 assert.deepEqual(Array.from(sc.metadata.constraints.fixedAtomIds),[sc.atoms[2].id,sc.atoms[5].id]);
 assert.deepEqual(Array.from(sc.metadata.optimization.fixedComponents,x=>x.atomId),[sc.atoms[1].id,sc.atoms[4].id]);
 const again=P.parsePOSCAR(P.toPOSCAR(s));
 assert.equal(again.atoms[0].selective.join(''),'TTT');
 assert.equal(again.atoms[1].selective.join(''),'FTT');
 assert.equal(again.atoms[2].selective.join(''),'FFF');
 s.metadata.optimization.fixedComponents[0].basis='cartesian';
 assert.throws(()=>P.toPOSCAR(s),/Cartesian方向固定/);
});

test('extXYZ edits and reimports full, Cartesian and fractional move masks with their coordinate bases',()=>{
 const text='4\nLattice="4 0 0 2 5 0 .4 .3 6" Properties=species:S:1:pos:R:3:move_mask:L:3:mv_fractional_move:L:3:tag:I:1\nC 0 0 0 F F F T T T 1\nO 1 0 0 F T F T T T 2\nH 2 0 0 T T T T F T 3\nH 3 0 0 T T T T T T 4\n';
 const state=IO.parseXYZToState(text);
 assert.equal(state.metadata.constraints.fixedAtomIds[0],state.atoms[0].id);
 assert.deepEqual(Array.from(state.metadata.optimization.fixedComponents,x=>[x.basis,Array.from(x.axes)]),[['cartesian',[true,false,true]],['fractional',[false,true,false]]]);
 state.metadata.constraints.fixedAtomIds=[state.atoms[3].id];
 const output=IO.stateToXYZText(state);
 assert.equal((output.match(/:move_mask:L:3/g)||[]).length,1);
 const copy=IO.parseXYZToState(output);
 assert.equal(copy.metadata.constraints.fixedAtomIds[0],copy.atoms[3].id);
 assert.equal(copy.metadata.optimization.fixedComponents[1].basis,'fractional');
 assert.equal(copy.atoms[2].xyzExtras.tag.values[0],'3');
 assert.throws(()=>IO.parseXYZToState(text.replace('T F T 3','W F T 3')),/TまたはF/);
 const scalar=IO.parseXYZToState('2\nProperties=species:S:1:pos:R:3:move_mask:L:1\nH 0 0 0 F\nH 1 0 0 T\n');
 assert.match(IO.stateToXYZText(scalar),/:move_mask:L:1/);
});

test('coordinate-only XYZ editing accepts a larger existing macromolecule without raising file import limits',()=>{
 const atoms='H 1 2 3\n'.repeat(2001), text='2001\nLarge edit\n'+atoms;
 assert.throws(()=>IO.parseXYZToState(text));
 const options={maxAtoms:M.MAX_MACROMOLECULE_ATOMS,inferBonds:false,singleFrame:true};
 const s=IO.parseXYZToState(text,options);
 assert.equal(s.atoms.length,2001);assert.equal(s.bonds.length,0);
 assert.equal(s.atoms.at(-1).z,3);
 assert.throws(()=>IO.parseXYZToState(text+text,options),/現在のフレーム1件/);
});
