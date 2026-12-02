const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const ctx={window:{}};vm.createContext(ctx);
for(const f of ['model','bonding','geometry','io','molfile','periodic','formats','solvent'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',f+'.js'),'utf8'),ctx);
const {IO,Model:M,Periodic:P,Formats:F,Solvent:{pack}}=ctx.window.MoleculeVisualizer;
const parse=JSON.parse, json=x=>JSON.stringify(x), host=x=>parse(json(x));
const water=()=>F.parse('3\nwater\nO 0 0 0\nH 0.9572 0 0\nH -0.239987 0.926627 0\n');
const xyz=P.xyz, sub=(a,b)=>a.map((x,i)=>x-b[i]), dist=(a,b)=>Math.hypot(...sub(xyz(a),xyz(b)));
const options={count:8,seed:42,clearance:1.8,boxMode:'finite',edge:12};
test('seeded solvent placement preserves coordinates, rigid molecular geometry and distinct internal bonds',()=>{
  const solute=water(),template=water(),before=json(solute),beforeTemplate=json(template);
  solute.metadata.externalCalculation={mode:'opt'};
  solute.metadata.trajectory=[P.snapshot(solute),P.snapshot(solute)];
  solute.metadata.frameIndex=1;
  const {state}=pack(solute,template,options);
  assert.equal(state.atoms.length,27);assert.equal(state.bonds.length,18);
  assert.equal(new Set(state.atoms.map(a=>a.id)).size,27);
  assert.equal(new Set(state.bonds.map(b=>b.id)).size,18);
  assert.equal(json(state.atoms.slice(0,3)),json(solute.atoms));assert.equal(json(state.bonds.slice(0,2)),json(solute.bonds));
  assert.equal(state.metadata.externalCalculation,undefined);assert.equal(state.metadata.trajectory,undefined);
  assert.equal(solute.metadata.frameIndex,1);
  delete solute.metadata.externalCalculation;delete solute.metadata.trajectory;delete solute.metadata.frameIndex;
  assert.equal(json(solute),before);assert.equal(json(template),beforeTemplate);
  for(let i=3;i<state.atoms.length;i+=3){
    for(let j=0;j<3;j++)for(let k=j+1;k<3;k++)assert.ok(Math.abs(dist(state.atoms[i+j],state.atoms[i+k])-dist(template.atoms[j],template.atoms[k]))<1e-12);
    for(let j=0;j<i;j++)for(let k=0;k<3;k++)assert.ok(dist(state.atoms[i+k],state.atoms[j])>=options.clearance);
    const ids=new Set(state.atoms.slice(i,i+3).map(a=>a.id));
    assert.equal(state.bonds.filter(b=>ids.has(b.atom1)&&ids.has(b.atom2)).length,2);
  }
  const coords=s=>json(s.atoms.map(xyz));
  assert.equal(coords(state),coords(pack(solute,template,options).state));
  assert.notEqual(coords(state),coords(pack(solute,template,{...options,seed:43}).state));
  const project=IO.parseProject(IO.stateToProjectText(state));
  assert.equal(json(project.atoms),json(state.atoms));assert.equal(json(project.bonds),json(state.bonds));
});
test('uses the minimum image in skew/partially periodic boxes without changing original coordinates',()=>{
  const c=P.cell([[9,0,0],[2,8,0],[1,1,9]],[true,true,false]);
  const solute=M.createState({atoms:[{element:'C',x:8.95,y:.10,z:1}],metadata:{cell:c}});
  const {state}=pack(solute,water(),{...options,boxMode:'existing'});
  assert.deepEqual(host(state.metadata.cell),host(c));
  const mic=P.prepareMinimumImage(c);
  for(let i=1;i<state.atoms.length;i+=3){
    for(let k=0;k<3;k++){
      const f=P.fractional(xyz(state.atoms[i+k]),c);
      assert.ok(f.every(x=>x>=0&&x<=1));
      for(let j=0;j<i;j++)assert.ok(mic(sub(xyz(state.atoms[i+k]),xyz(state.atoms[j]))).distance>=options.clearance);
      for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)if(x||y)for(let l=0;l<3;l++){
        const shift=P.cartesian([x,y,0],c);
        const image=xyz(state.atoms[i+l]).map((v,j)=>v+shift[j]);
        assert.ok(Math.hypot(...sub(xyz(state.atoms[i+k]),image))>=options.clearance);
      }
    }
  }
  const periodic=pack(water(),water(),{...options,boxMode:'periodic'}).state;
  assert.deepEqual(host(periodic.metadata.cell.pbc),[true,true,true]);
  assert.match(IO.stateToXYZText(periodic),/Lattice="12 0 0 0 12 0 0 0 12"/);
});
test('room, atom limits, template validity, and bad settings fail without partial changes',()=>{
  const solute=M.createState(),template=water(),before=json(solute);
  assert.throws(()=>pack(solute,template,{...options,count:2,edge:1,clearance:3}),/配置できません/);
  assert.equal(json(solute),before);
  assert.throws(()=>pack(solute,template,{...options,seed:-1}),/シード/);
  assert.throws(()=>pack(solute,template,{...options,count:2.5}),/分子数/);
  assert.throws(()=>pack(solute,template,{...options,boxMode:'existing'}),/セルがありません/);
  assert.throws(()=>pack(solute,F.parse('2\nsplit\nHe 0 0 0\nHe 1 0 0\n'),options),/つながった1分子/);
  assert.throws(()=>pack(solute,F.parse('1\nfirst\nCl 0 0 0\n1\nsecond\nCl 0 0 0\n'),options),/1構造/);
  const large=M.createState({atoms:Array.from({length:1999},()=>({element:'C',x:0,y:0,z:0}))});
  assert.throws(()=>pack(large,template,options),/2,000原子/);
});
test('keeps constraint IDs while removing stale extra columns with a usable extended XYZ',()=>{
  const solute=F.parse('1\nExample Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3:force:R:3\nC 5 5 5 1 2 3\n');
  const id=solute.atoms[0].id;
  solute.metadata.constraints={enabled:true,fixedAtomIds:[id],directions:[]};
  const {state,droppedExtras}=pack(solute,water(),{...options,boxMode:'existing',count:1});
  assert.equal(droppedExtras,true);assert.equal(state.atoms[0].id,id);
  assert.deepEqual(host(state.metadata.constraints.fixedAtomIds),[id]);
  assert.equal(state.atoms[0].xyzExtras,undefined);
  assert.doesNotThrow(()=>IO.stateToXYZText(state));
});
test('fresh IDs cannot collide with existing packed IDs and absolute stereo groups serialize together',()=>{
  const solute=M.createState({atoms:[{id:'solvent-a1',element:'C',x:0,y:0,z:0}],metadata:{stereoGroups:[{type:'MDLV30/STEABS',atomIds:['solvent-a1']}]}});
  const t=water(),[a,b]=t.atoms;
  t.metadata.stereoGroups=[{type:'MDLV30/STEABS',atomIds:[a.id]},{type:'MDLV30/STEREL1',atomIds:[b.id]}];
  const {state}=pack(solute,t,{...options,count:2});
  const [absolute,...relative]=state.metadata.stereoGroups;
  assert.deepEqual(host(absolute),{type:'MDLV30/STEABS',atomIds:['solvent-a1','solvent-a2','solvent-a5']});
  assert.deepEqual(host(relative.map(g=>g.type)),['MDLV30/STEREL1','MDLV30/STEREL2']);
  const mol=IO.stateToMolV3000Text(state);
  assert.equal(mol.match(/MDLV30\/STEABS/g).length,1);
  assert.doesNotThrow(()=>IO.parseMolToState(mol));
  const longer=pack(state,t,{...options,count:1}).state;
  assert.equal(new Set(longer.atoms.map(atom=>atom.id)).size,longer.atoms.length);
  assert.equal(new Set(longer.bonds.map(bond=>bond.id)).size,longer.bonds.length);
});

test('sums declared solute and solvent formal charges but leaves new spin unspecified',()=>{
  const solute=water(),t=M.createState({atoms:[{element:'Cl',charge:-1}]});
  solute.metadata.totalCharge=3;
  solute.metadata.multiplicity=2;
  const {state}=pack(solute,t,{...options,count:2});
  assert.equal(state.metadata.totalCharge,1);
  assert.equal(state.metadata.multiplicity,undefined);
  assert.equal(state.atoms.at(-1).charge,-1);
});
