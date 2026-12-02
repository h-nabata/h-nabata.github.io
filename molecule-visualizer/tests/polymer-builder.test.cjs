const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const context={window:{}};vm.createContext(context);
for(const name of ['model','bonding','io','molfile','polymer-builder'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'),context);
const {IO,Model,PolymerBuilder:P}=context.window.MoleculeVisualizer;
const clone=x=>JSON.parse(JSON.stringify(x));
function make(label,element){
  const state=Model.createState({atoms:[
    {id:'a1',element:'C'},{id:'a2',element:'X1',x:-1,y:-1,z:1},{id:'a3',element:'X2',x:1,y:-1,z:-1},
    {id:'a4',element:'H',x:-.63,y:.63,z:-.63},{id:'a5',element,x:.8,y:.8,z:.8,mol:{props:element==='F'?{MASS:'19'}:{MASS:'37'}}}
  ],bonds:[2,3,4,5].map(n=>({atom1:'a1',atom2:'a'+n})),metadata:{title:label}});
  return {label,text:IO.stateToMolV3000Text(state),weight:1,center:'1'};
}
const items=[make('A','F'),make('B','Cl')];
const build=options=>P.build(items,options);
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-8,`${x} differs from ${y}`);
const bondLength=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
function parity(state,i){
  const p=state.metadata.polymer, u=p.units[i], byId=new Map(state.atoms.map(a=>[a.id,a]));
  const anchor=byId.get(u.centerAtomId);
  const external=state.bonds.filter(b=>b.atom1===anchor.id||b.atom2===anchor.id).map(b=>b.atom1===anchor.id?b.atom2:b.atom1).filter(id=>!u.atomIds.includes(id));
  const ingress=i?p.units[i-1].centerAtomId:external.find(id=>!p.units[1].atomIds.includes(id));
  const egress=i+1<p.units.length?p.units[i+1].centerAtomId:external.find(id=>!p.units[i-1].atomIds.includes(id));
  const order=[ingress,egress,...u.atomIds.slice(1)].map(id=>byId.get(id));
  const v=order.slice(1).map(a=>['x','y','z'].map(k=>a[k]-order[0][k]));
  return Math.sign(v[0][0]*(v[1][1]*v[2][2]-v[1][2]*v[2][1])-v[0][1]*(v[1][0]*v[2][2]-v[1][2]*v[2][0])+v[0][2]*(v[1][0]*v[2][1]-v[1][1]*v[2][0]));
}
test('opt-in X1 and X2 parser does not weaken normal MOL import; sequence and joins preserved',()=>{
  assert.throws(()=>IO.parseMolToState(items[0].text),/元素記号/);
  const s=build({count:8,sequence:'alternating',orientation:'alternating',seed:3});
  const p=s.metadata.polymer, settled=IO.parseProject(IO.stateToProjectText(s));
  assert.deepEqual(clone(p.units.map(u=>u.label)),['A','B','A','B','A','B','A','B']);
  assert.deepEqual(clone(p.joins.slice(0,4).map(j=>j.leftPort+'-'+j.rightPort)),['X2-X2','X1-X1','X2-X2','X1-X1']);
  assert.deepEqual(clone(settled.metadata.polymer),clone(p));
  assert.equal(s.atoms.length,26);assert.equal(s.bonds.length,25);
  assert.ok(s.atoms.every(a=>!/^X[12]$/.test(a.element)));
  for(const j of p.joins){
    const a=s.atoms.find(a=>a.id===j.leftAtomId),b=s.atoms.find(a=>a.id===j.rightAtomId);
    near(bondLength(a,b),1.52);
    assert.ok(s.bonds.some(b=>b.id===j.bondId&&b.atom1===j.leftAtomId&&b.atom2===j.rightAtomId));
  }
  assert.equal(IO.parseMolToState(IO.stateToMolV3000Text(s)).atoms.filter(a=>a.mol.props.MASS==='37').length,4);
});
test('3D parity, not just labels, follows input-relative tacticity independent of site direction',()=>{
  for(const orientation of ['head-tail','alternating','random']){
    const s=build({count:8,tacticity:'syndiotactic',orientation,seed:42});
    const signed=s.metadata.polymer.units.map((u,i)=>parity(s,i));
    assert.notEqual(signed[0],0);
    for(let i=1;i<signed.length;i++)assert.equal(signed[i],-signed[i-1]);
    const t=build({count:8,tacticity:'isotactic',orientation,seed:42});
    assert.ok(t.metadata.polymer.units.every((u,i)=>parity(t,i)===parity(t,0)));
    if(orientation==='head-tail')assert.ok(t.metadata.polymer.joins.every(j=>j.leftPort==='X2'&&j.rightPort==='X1'));
  }
});
test('seed fixes Cartesian coordinates and stochastic repeat-unit plans; rejects malformed input',()=>{
  const snapshot=s=>clone([s.atoms.map(a=>[a.element,a.x,a.y,a.z]),s.metadata.polymer.units.map(u=>[u.label,u.enter,u.mirrored])]);
  const options={count:12,seed:1,retention:.30,orientation:'random',tacticity:'atactic'};
  const s=build(options);
  assert.deepEqual(snapshot(s),snapshot(build(options)));
  assert.notDeepEqual(snapshot(s),snapshot(build({...options,seed:2})));
  for(const [replacement,message] of [[{text:items[0].text.replace('X1','H')},/X1/],
    [{text:items[0].text.replace('1 1 1 2','1 2 1 2')},/単結合/],[{center:'2'},/立体中心/],[{weight:0},/重み/]]){
    assert.throws(()=>P.build([{...items[0],...replacement},items[1]],options),message);
  }
  assert.throws(()=>P.build(items.map(t=>({...t,center:''})),options),/少なくとも/);
});
test('opposite template parity is normalized and side reference is validated',()=>{
  const b={...items[1]};
  b.text=b.text.split('\n').map(line=>{
    const m=line.match(/^(M  V30 [1-5] \S+ \S+ \S+ )(\S+)( 0.*)$/);
    return m?m[1]+String(-Number(m[2]))+m[3]:line;
  }).join('\n');
  const s=P.build([items[0],b],{count:8,sequence:'alternating',tacticity:'isotactic'});
  assert.deepEqual(clone(s.metadata.polymer.units.map(u=>u.mirrored)),[false,true,false,true,false,true,false,true]);
  assert.ok(s.metadata.polymer.units.every((u,i)=>parity(s,i)===parity(s,0)&&u.chainRelativeParity===parity(s,i)));
  assert.throws(()=>P.build([{...items[0],reference:'2'},b],{count:4}),/主鎖外/);
});
