const test=require('node:test'), assert=require('node:assert/strict');
const vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const context=vm.createContext({window:{},Blob});
for(const name of ['model','io','periodic','result-extract','result-archive'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'),context);
const A=context.window.MoleculeVisualizer.ResultArchive;
const plain=v=>JSON.parse(JSON.stringify(v));
function row(change={}){
  return {id:'run:ts:0',groupId:'run',savedAt:1700000000000,mode:'ts',role:'ts',roleLabel:'TS最適化',
    title:'水素分子',note:'手動メモ',engine:'tblite',method:'GFN2-xTB',energyEV:-3.123456789012,
    charge:0,multiplicity:1,symbols:['H','H'],atomIds:['a9','a4'],positions:[[1.008,0,0],[1.748,0,0]],
    cell:{vectors:[[9,0,0],[1,9,0],[0,0,9]],pbc:[true,true,false]},bonds:[[0,1,1]],
    converged:true,reason:'converged',steps:8,index:0,count:1,imaginaryCount:1,fmax:0,...change};
}

test('versioned archive keeps atom identities, exact Cartesian positions, cell, topology, TS and partial statuses',()=>{
  const rows=[row(),row({id:'b',groupId:'b',mode:'lup',role:'end',roleLabel:'終点',index:8,count:9,
    pathMethod:'lup-ci-string',nodeId:'node-8',endpointMode:'relax',converged:false,reason:'step_limit'}),
    row({id:'c',groupId:'c',mode:'relax',role:'final',roleLabel:'最終構造',energyEV:null,cell:null,converged:null,steps:null}),
    row({id:'d',groupId:'d',mode:'afir',role:'final',roleLabel:'人工力下の最終構造',energyEV:-1,biasEV:0.5,totalEV:-0.5})];
  const archive=A.stringify(rows),file=JSON.parse(archive);
  assert.equal(file.format,A.FORMAT);
  assert.equal(file.version,1);
  assert.deepEqual(file.units,{energy:'eV',length:'Å',force:'eV/Å'});
  assert.deepEqual(plain(A.parse('\uFEFF'+archive)),rows);
  assert.equal(A.stringify(A.parse(archive)),archive);
  const first=A.normalize(rows[0]);
  rows[0].cell.vectors[0][0]=88;
  rows[0].positions[0][0]=99;
  rows[0].bonds[0][2]=2;
  assert.deepEqual(plain(first),row());
});

test('whitelist strips job credentials and unknown properties on both import and export',()=>{
  const r=row({connection:{token:'private'},input:{token:'private'},token:'private',trajectory:{payload:'private'}});
  r.cell.token='private';
  const s=A.stringify([r]);
  assert.ok(!s.includes('private'));
  const file=JSON.parse(s);
  file.records[0]=r;
  assert.deepEqual(plain(A.parse(JSON.stringify(file))),[row()]);
  assert.ok(!A.csv([r]).includes('private'));
});

test('single-job downloads import fixed or relaxed endpoints and matching peak without a bridge',()=>{
  const input={mode:'cineb',symbols:['H','H'],atomIds:['a9','a4'],endpointMode:'fixed',token:'private'};
  const result={mode:'cineb',symbols:input.symbols,engine:'gxtb',method:'g-xTB',
    units:{length:'angstrom',energy:'eV'},images:[0.74,1,1.2].map(d=>[[0,0,0],[d,0,0]]),
    energies:[-4,-2,-3],climbingImage:1,converged:true,steps:42,reason:'converged'};
  const read=()=>A.parse(JSON.stringify({input,result}));
  const rows=read();
  assert.deepEqual(plain(rows.map(r=>[r.role,r.energyEV,r.positions[1][0]])),[['start',-4,0.74],['ci',-2,1],['end',-3,1.2]]);
  assert.equal(new Set(rows.map(r=>r.id)).size,3);
  assert.equal(new Set(rows.map(r=>r.groupId)).size,1);
  assert.ok(rows.every(r=>r.endpointMode==='fixed'));
  assert.ok(!A.stringify(rows).includes('private'));
  input.note='メモの変更';
  input.title='名前の変更';
  assert.equal(read()[0].id,rows[0].id);
  input.endpointMode='relax';
  assert.equal(read()[0].endpointMode,'relax');
  result.images[0][0][1]=0.3;
  assert.notEqual(read()[0].id,rows[0].id);
  result.units.energy='hartree';
  assert.throws(read);
});

test('all-or-nothing archive reading rejects unsupported versions, units and duplicate or invalid records',()=>{
  const file=JSON.parse(A.stringify([row()]));
  for(const value of ['broken',null,[],{...file,format:'molecule-studio'},{...file,version:2},
    {...file,units:{...file.units,force:'eV/nm'}},{...file,records:[]},{...file,records:[row(),row()]}])
    assert.throws(()=>A.parse(JSON.stringify(value)));
  for(const changes of [
    {symbols:['Xx','H']},{atomIds:['x','x']},{atomIds:['x','a9007199254740991']},{atomIds:['x']},
    {positions:[[1,2,3],[4,5]]},{positions:[[1,2,3],[4,5,null]]},{energyEV:'-1.25'},{fmax:-1},
    {step:100,steps:1.3},{index:1},{converged:1},{title:'a'.repeat(1025)},{savedAt:-1},
    {cell:{vectors:[[1,0,0],[0,1,0],[0,0,0]],pbc:[true,true,false]}},
    {bonds:[[1,0,1],[0,1,2]]},{bonds:[[1,1,1]]},{bonds:[[0,2,1]]},{bonds:[[0,1,5]]},
    {mode:'afir',energyEV:1,biasEV:2,totalEV:4},{charge:[]},{method:{token:'private'}}
  ]){
    const invalid=row({id:'b',...changes});
    assert.throws(()=>A.parse(JSON.stringify({...file,records:[row(),invalid]})),/2件目/);
  }
  assert.throws(()=>A.normalize(row({energyEV:NaN})));
  assert.throws(()=>A.normalize(row({positions:[[0,0,0],[1,2,Infinity]]})));
  assert.throws(()=>A.stringify(new Array(10001).fill(row())),/件数/);
  assert.throws(()=>A.parse(' '.repeat(A.MAX_BYTES+1)),/32 MiB/);
});

test('UTF-8 spreadsheet output neutralizes formula-like text, quotes delimiters and retains negative numbers',()=>{
  const s=A.csv([row({title:' =1+1',method:'@SUM(A1)',note:'"quoted", 水素',charge:-1}),row({
    id:'b',title:'\t＋1+1',method:'-formula',energyEV:null
  })]);
  assert.ok(s.startsWith('\uFEFF"id"'));
  assert.ok(s.includes('"physical_energy_eV","bias_eV","total_energy_eV"'));
  assert.ok(s.includes('"\' =1+1"'));
  assert.ok(s.includes('"\'@SUM(A1)"'));
  assert.ok(s.includes('"\'\t＋1+1"'));
  assert.ok(s.includes('"\'-formula"'));
  assert.ok(s.includes('"""quoted"", 水素"'));
  assert.ok(s.includes('"-1","1","-3.123456789012"'));
  assert.equal(s.split('\r\n').length,4);
});

test('the bundled GFN2-xTB ammonia example opens with both path endpoints and the distinct TS result',()=>{
  const records=A.parse(fs.readFileSync(path.join(__dirname,'../examples/ammonia-results.json'),'utf8'));
  assert.equal(records.length,11);
  assert.ok(records.every(r=>r.converged&&r.energyEV<0));
  assert.equal(records.find(r=>r.mode==='ts').imaginaryCount,1);
  for(const mode of ['lup','cineb']){
    const path=records.filter(r=>r.mode===mode);
    assert.deepEqual(Array.from(path,r=>r.role),['start','ci','end']);
    assert.ok(path[1].energyEV>Math.max(path[0].energyEV,path[2].energyEV));
  }
});
