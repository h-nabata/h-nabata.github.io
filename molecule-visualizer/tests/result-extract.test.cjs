const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context=vm.createContext({window:{},Blob});
for(const name of ['model','io','periodic','model-f','result-extract','result-archive']){
  const file=path.join(__dirname,'..',name+'.js');
  vm.runInContext(fs.readFileSync(file,'utf8'),context,{filename:name+'.js'});
}
const MV=context.window.MoleculeVisualizer;
const extract=(r,j)=>structuredClone(MV.ResultExtract.extract(r,j));
const frame=d=>[[0,0,0],[d,0,0]];
function make(mode,energies=[-1]){
  return {mode,symbols:['H','H'],images:energies.map((_,i)=>frame(.71+i*.02)),energies,
    imageFmax:energies.map(()=>.01),converged:true,reason:'converged',steps:8,engine:'tblite',
    method:'GFN2-xTB',units:{length:'angstrom',energy:'eV',force:'eV/angstrom'}};
}
const cell={vectors:[[5,0,0],[0,5,0],[0,0,15]],pbc:[true,true,false]};
const job={data:{atomIds:['x','y'],charge:1,multiplicity:2,images:[frame(1)]},
  original:{metadata:{title:'水素分子イオン'}},connection:{token:'secret'},id:'private'};

test('CI methods save the evaluated endpoints and actual climbing node across insertion',()=>{
  for(const mode of ['cineb','lup']){
    const r={...make(mode,[-8,-6,-7,-7.8]),endpointMode:'relax',climbingImage:2,
      nodeIds:['a','inserted','b','c'],diagnostics:{climbingBracketed:true}};
    const rows=extract(r,job);
    assert.deepEqual(rows.map(a=>a.role),['start','ci','end']);
    assert.deepEqual(rows.map(a=>a.index),[0,2,3]);
    assert.deepEqual(rows.map(a=>a.nodeId),['a','b','c']);
    assert.deepEqual(rows.map(a=>a.energyEV),[-8,-7,-7.8]);
    for(const a of rows){
      assert.deepEqual(a.positions,r.images[a.index]);
      assert.deepEqual(a.atomIds,['x','y']);
      assert.equal(a.endpointMode,'relax');
      assert.equal(a.count,4);
      if(mode==='lup')assert.equal(a.pathMethod,'lup-ci-string');
    }
    assert.match(rows[1].roleLabel,/候補/);
    assert.doesNotMatch(JSON.stringify(rows),/secret|private|token|connection/);
  }
});

test('fixed endpoints are kept and the highest interior energy is not a validated TS',()=>{
  for(const mode of ['perpendicular','neb','cineb','lup']){
    const r={...make(mode,[1,2,3,4]),converged:false,reason:'step_limit'};
    if(mode==='lup')r.pathMethod='string';
    const rows=extract(r);
    assert.deepEqual(rows.map(a=>a.role),['start','peak','end']);
    assert.deepEqual(rows.map(a=>a.energyEV),[1,3,4]);
    assert.ok(rows.every(a=>a.endpointMode==='fixed'&&!a.converged&&a.reason==='step_limit'));
    assert.equal(rows[0].fmax,undefined);
    assert.doesNotMatch(rows[1].roleLabel,/TS/);
    assert.equal(rows[1].pathMethod,r.pathMethod);
    assert.deepEqual(rows[0].atomIds,['a1','a2']);
  }
  const r={...make('cineb',[1,2,3]),climbingImage:1,diagnostics:{climbingBracketed:false}};
  assert.match(extract(r)[1].roleLabel,/未確認/);
});

test('legacy adaptive paths recover per-frame titles and editor IDs at the shifted endpoints',()=>{
  const frames=['a','b','c'].map(title=>({metadata:{title},atoms:[{id:title+'1'},{id:title+'2'}]}));
  const r={...make('cineb',[-9,-8,-7,-8]),nodeIds:['a','b','fresh','c'],climbingImage:2};
  const rows=extract(r,{frames,data:{nodeIds:['a','b','c']}});
  assert.deepEqual(rows.map(a=>a.title),['a','b','c']);
  assert.deepEqual(rows.map(a=>a.atomIds),[['a1','a2'],['b1','b2'],['c1','c2']]);
  assert.deepEqual(rows[1].positions,r.images[2]);
});

test('final MIN and TS use returned coordinates, cell and energies, and own all stored data',()=>{
  for(const mode of ['optimize','ts']){
    const d=structuredClone(job),r=make(mode,[0]);
    r.trajectory={images:[frame(1)],energies:[20]};
    r.cells=[structuredClone(cell)];
    r.vibrations={status:'completed',significantImaginaryCount:1,projected:{significantImaginaryCount:0}};
    d.data.forceField={bonds:[[0,1,1]]};
    const rows=MV.ResultExtract.extract(r,d);
    assert.equal(rows.length,1);
    const a=rows[0];
    assert.equal(a.role,mode==='ts'?'ts':'minimum');
    assert.equal(a.energyEV,0);
    assert.equal(a.charge,1);assert.equal(a.multiplicity,2);
    assert.equal(a.title,'水素分子イオン');assert.equal(a.imaginaryCount,1);
    r.images[0][1][0]=9;r.symbols[0]='C';r.cells[0].vectors[0][0]=2;
    d.data.atomIds[0]='z';d.data.forceField.bonds[0][2]=3;
    assert.deepEqual(structuredClone(a.positions),frame(.71));
    assert.deepEqual(structuredClone(a.cell),cell);
    assert.deepEqual(structuredClone(a.bonds),[[0,1,1]]);
    assert.deepEqual(structuredClone(a.atomIds),['x','y']);
    assert.deepEqual(structuredClone(a.symbols),['H','H']);
  }
});

test('IRC and DS-AFIR never duplicate an origin or invent a connected band',()=>{
  const r={...make('irc',[-2,-1,-3]),tsIndex:1};
  assert.deepEqual(extract(r).map(a=>a.role),['start','origin','end']);
  assert.deepEqual(extract({...r,tsIndex:2}).map(a=>a.role),['start','origin']);
  assert.deepEqual(extract({...r,tsIndex:0}).map(a=>a.role),['origin','end']);
  const ds={...make('dsafir',[-2,-1,-3]),dsafir:{connected:false},converged:false,reason:'cancelled'};
  assert.deepEqual(extract(ds).map(a=>a.role),['start','end']);
  assert.deepEqual(extract({...ds,dsafir:{connected:true},reason:'connected',converged:true}).map(a=>a.role),['start','peak','end']);
});

test('single-job JSON preserves AFIR physical energy, bias and sum separately',()=>{
  const r={...make('afir',[-5,-4.5]),biasEnergies:[2,1.2],biasedEnergies:[-3,-3.3],atomIds:['x','y'],
    reason:'interrupted',converged:false};
  const [row]=MV.ResultArchive.parse(JSON.stringify({schema:'molecule-afir-result/1',input:job.data,result:r}));
  assert.equal(row.energyEV,-4.5);
  assert.equal(row.biasEV,1.2);assert.equal(row.totalEV,-3.3);
  assert.equal(row.index,1);assert.equal(row.converged,false);
  assert.equal(row.reason,'interrupted');
  assert.doesNotMatch(row.roleLabel,/TS/);
  assert.throws(()=>extract({...r,biasedEnergies:[-3,-4.5]}),/AFIR/);
});

test('scan status belongs to each node and non-optimization jobs have no convergence claim',()=>{
  const r={...make('scan',[0,1]),scan:{nodes:[{converged:true,reason:'converged',steps:5},
    {converged:false,reason:'step_limit',steps:20}]}};
  assert.deepEqual(extract(r).map(a=>[a.steps,a.converged]),[[5,true],[20,false]]);
  for(const mode of ['evaluate','md','vibrations']){
    const [row]=extract(make(mode),{frames:[{atoms:[{id:'left'},{id:'right'}]}]});
    assert.equal(row.converged,null);
    assert.deepEqual(row.atomIds,['left','right']);
  }
  assert.equal(extract(make('evaluate',[0,1])).length,2);
});

test('reject mismatched units, atom order, energy count, climbing endpoint or invalid coordinates',()=>{
  const r=make('cineb',[0,1,0]);
  for(const bad of [{units:{energy:'hartree',length:'bohr'}},{atomIds:['y','x']},{energies:[0,1]},
    {climbingImage:2},{images:[frame(1),frame(NaN),frame(1)]}]){
    assert.throws(()=>extract({...r,...bad},job));
  }
});

test('light relaxation stores geometry and topology without calling strain an energy',()=>{
  const s={atoms:[{id:'c',element:'C'},{id:'n',element:'N',charge:-1},{id:'h',element:'H'}],
    bonds:[{atom1:'c',atom2:'n',type:'covalent',order:4},{atom1:'n',atom2:'h',order:1},
      {atom1:'c',atom2:'h',type:'hydrogen'}],metadata:{cell,title:'test',multiplicity:2}};
  const r={coordinates:[[0,0,0],[1.36,0,0],[1.9,.9,0]],steps:4,reason:'maxSteps',initial:23,final:.4,maxGradient:.01};
  const row=MV.ResultArchive.normalize({...MV.ResultExtract.relaxation(s,r),id:'local',savedAt:1,groupId:'local'});
  assert.equal(row.mode,'relax');assert.equal(row.role,'final');assert.equal(row.energyEV,null);
  assert.equal(row.fmax,undefined);assert.equal(row.converged,false);
  assert.equal(row.charge,-1);assert.equal(row.multiplicity,2);
  assert.deepEqual(structuredClone(row.positions),r.coordinates);
  assert.deepEqual(structuredClone(row.bonds),[[0,1,1.5],[1,2,1]]);
  assert.deepEqual(structuredClone(row.cell),cell);assert.deepEqual(structuredClone(row.atomIds),['c','n','h']);
  r.coordinates[0][0]=999;
  assert.equal(row.positions[0][0],0);
});

test('a neutral charge sum retains opposite formal charges through portable force-field results',()=>{
  const d={mode:'optimize',charge:0,multiplicity:1,atomIds:['x','y'],
    forceField:{model:'MMFF94',bonds:[[0,1,1]],formalCharges:[1,-1]}};
  const r={...make('optimize'),symbols:['N','O']};
  const a=MV.ResultArchive.parse(JSON.stringify({input:d,result:r}))[0];
  const [b]=MV.ResultArchive.parse(MV.ResultArchive.stringify([a]));
  assert.deepEqual(structuredClone(b.formalCharges),[1,-1]);
  d.forceField.formalCharges[1]=0;
  assert.throws(()=>extract(r,{data:d}),/形式電荷/);
  assert.throws(()=>MV.ResultArchive.normalize({...a,formalCharges:[0]}),/形式電荷/);
});
