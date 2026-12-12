const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const context = vm.createContext({window:{}});
for (const name of ['model','io','molfile','drawing-transfer']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..', name+'.js'),'utf8'),context);
}
const {Model, IO, DrawingTransfer:T} = context.window.MoleculeVisualizer;
const atom = (id,element,x,y,z=0,map=0) => ({id,element,x,y,z,mol:{map,props:{}}});
const bond = (atom1,atom2,order=1,cfg=0) => ({atom1,atom2,order,mol:{props:cfg?{CFG:String(cfg)}:{}}});

test('recover oversized maps in a V2000 export only when native maps agree, then write V3000',async()=>{
  const base = Model.createState({
    atoms:[atom('c','C',0,0),atom('o','O',1,0),atom('h','H',2,0,0,7)],
    bonds:[bond('c','o'),bond('o','h')]
  });
  base.atoms[0].mol.props.INVRET='2';
  const rows=IO.stateToMolText(base,'V2000').split('\n');
  for(const [i,map] of [[4,1001],[5,12000]])rows[i]=rows[i].slice(0,60)+map+rows[i].slice(63);
  const editor={save:async()=>rows.join('\n')};
  const generated=T.parseGeneratedMol(rows.join('\n'),'[CH3:1001][O:12000][H:7]');
  assert.equal(generated.atoms.map(a=>a.mol.map).join(','),'1001,12000,7');
  assert.throws(()=>T.parseGeneratedMol(rows.join('\n'),'[CH3:1001][O:12000][H:8]'),/マッピング/);
  const drawing=await T.checkedMolecule(editor,{mappings:[1001,12000,7]});
  assert.match(drawing.mol,/V3000/);
  assert.equal(drawing.state.atoms[0].mol.props.INVRET,'2');
  assert.equal(drawing.state.atoms.map(a=>a.mol.map).join(','),'1001,12000,7');
  await assert.rejects(T.checkedMolecule(editor,{mappings:[1001,12001,7]}));
  const smiles=await T.mappedSmiles(drawing,async ([mol])=>{
    assert.equal(IO.parseMolToState(mol).atoms.map(a=>a.mol.map).join(','),'2,3,1');
    return ['[H:1][O:3][CH3:2]'];
  });
  assert.equal(smiles,'[H:7][O:12000][CH3:1001]');
  await assert.rejects(T.mappedSmiles(drawing,async()=>['[H:1][O:3]C']),/マッピング/);
  await assert.rejects(T.mappedSmiles(drawing,async()=>['[H:1][O:3][CH3:8]']),/マッピング/);
  assert.equal(drawing.state.atoms.map(a=>a.mol.map).join(','),'1001,12000,7');
  const other=Model.createState({atoms:drawing.state.atoms,bonds:drawing.state.bonds});
  other.atoms[0].mol.map=1002;
  const record=state=>({records:[{state,role:'molecule'}],text:''});
  assert.equal(await T.equivalent(record(drawing.state),record(other),async()=>['same','same']),false);
});

test('Ketcher aromatic N-H groups are resolved without replacing original coordinates or unrelated S-groups',async()=>{
  const atoms=Array.from({length:5},(_,i)=>atom('a'+i,i?'C':'N',Math.cos(i),Math.sin(i)));
  const ring=orders=>Model.createState({atoms,bonds:orders.map((order,i)=>bond('a'+i,'a'+(i+1)%5,order))});
  const kekule=ring([1,2,1,2,1]);
  kekule.atoms[0].x+=2;
  const mol=IO.stateToMolV3000Text(ring([4,4,4,4,4])).replace('COUNTS 5 5 0','COUNTS 5 5 1')
    .replace('M  V30 END CTAB',[
      'M  V30 BEGIN SGROUP',
      'M  V30 1 DAT 1 ATOMS=(1 1) FIELDNAME=MRV_IMPLICIT_H FIELDDISP="0 -',
      'M  V30 0" FIELDDATA="IMPL_H1"',
      'M  V30 END SGROUP',
      'M  V30 END CTAB'
    ].join('\n'));
  const editor = {save:async()=>mol,kekuleMol:async()=>IO.stateToMolText(kekule,'V2000')};
  const result=await T.checkedMolecule(editor,{mappings:[]});
  assert.equal(result.state.bonds.map(b=>b.order).join(''),'12121');
  assert.equal(result.state.atoms[0].x,1);
  await assert.rejects(T.checkedMolecule({...editor,save:async()=>mol.replace('IMPL_H1','IMPL_H2')},{mappings:[]}));
  await assert.rejects(T.checkedMolecule({...editor,kekuleMol:async()=>IO.stateToMolText(ring([2,1,2,1,1]))},{mappings:[]}));
});

test('reject mirrored or flattened 3D wedge configurations before restoring atom maps',()=>{
  for(const explicit of [false,true]){
    const atoms=[atom('c','C',0,0,0,1001),atom('f','F',1,0),atom('cl','Cl',-.5,.86),atom('br','Br',-.5,-.86)];
    const bonds=[bond('c','f',1,1),bond('c','cl'),bond('c','br')];
    if(explicit){atoms.push(atom('i','I',0,-1));bonds.push(bond('c','i',1,3));}
    const source=Model.createState({atoms,bonds});
    const target=Model.createState({atoms,bonds});
    target.atoms[0].mol.map=0;
    assert.throws(()=>T.keep3DMetadata(source,target),/立体配置/);
    target.atoms[1].z=-1;
    if(explicit)target.atoms[4].z=1;
    assert.throws(()=>T.keep3DMetadata(source,target),/立体配置/);
    assert.equal(target.atoms[0].mol.map,0);
    target.atoms.forEach(a=>{a.z*=-1;});
    T.keep3DMetadata(source,target);
    assert.equal(target.atoms[0].mol.map,1001);
  }
});

test('validate alkene geometry under rigid rotations, except for explicitly unspecified double bonds',()=>{
  const source=Model.createState({
    atoms:[atom('f','F',-1,1),atom('a','C',0,0),atom('b','C',1,0),atom('cl','Cl',2,-1)],
    bonds:[bond('a','f'),bond('a','b',2),bond('b','cl')]
  });
  const target=Model.createState({atoms:source.atoms,bonds:source.bonds});
  target.atoms.forEach(atom=>{atom.z=atom.y;atom.y=0;});
  T.keep3DMetadata(source,target);
  target.atoms[3].z=1;
  assert.throws(()=>T.keep3DMetadata(source,target),/二重結合/);
  source.bonds[1].mol.props.CFG='2';
  T.keep3DMetadata(source,target);
});

test('single-record SMILES guard prevents silent partial parsing and preserves valid chemistry', async () => {
  for (const notation of ['CCO C#N','C\tN','CCO\nCCN','C(C','C(C))','C()','C=[O','C=','C#','C(N-)', 'C.', '.C','C..O','C->']) {
    assert.throws(() => T.checkSmiles(notation), /SMILES/);
  }
  for (const notation of [
    '[13CH3:7][C@H:8](O)C(=O)[O-]', 'c1cc[nH]c1', 'Cl/C=C\\F', 'N->[Pt+2]<-N',
    'CCO.O', 'C=1CCCCC1', '[NH4+].[Cl-]', '[CH3:1][OH:2]>>[CH2:1]=[O:2]', 'CCO>O>CC=O',
  ]) assert.equal(T.checkSmiles(notation), notation);
  assert.equal(T.checkSmiles('CO |$foo;bar$|','ketcher'), 'CO');
  assert.throws(() => T.checkSmiles('CO |$foo;bar$|'), /拡張SMILES/);
  assert.throws(() => T.checkSmiles('CO |$foo;bar$|','reshiki'), /拡張SMILES/);
  await assert.rejects(T.loadSmiles({load:()=>assert.fail()},'CC C','ketcher'),/空白/);
});

test('reject a drawing import if the editor silently folds mapped or explicit H into implicit H', async () => {
  const editor = {load:async()=>{}, inspect:async()=>({mappings:[]}), save:async()=>'C'};
  await assert.rejects(T.loadSmiles(editor,'[H:1]C','reshiki'), /原子マッピング/);
  await assert.rejects(T.loadSmiles(editor,'[H]C','reshiki'), /水素/);
  await T.loadSmiles({...editor,save:async()=>'C[H]'}, '[H]C','reshiki');
});
