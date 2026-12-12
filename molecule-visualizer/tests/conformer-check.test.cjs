const test=require('node:test'),assert=require('node:assert/strict');
const {checkInput,checkGraph,inspect}=require('../conformer-check.js');
const atom=(number,hydrogens=0)=>({number,hydrogens,charge:0,spin:0,isotope:0});
const bond=(i,j,order=1)=>({i,j,order});

test('3D conversion checks hydrogen attachment, atom identity and bond order independent of CTAB bond order',()=>{
  const source={atoms:[atom(6,2),atom(8)],bonds:[bond(0,1,2)]};
  const result={atoms:[atom(6),atom(8),atom(1),atom(1)],bonds:[bond(0,2),bond(1,0,2),bond(0,3)]};
  checkInput(source);checkGraph(source,result);
  for(const mutate of [
    g=>g.atoms[0].isotope=13,g=>g.atoms[0].charge=1,g=>g.atoms[1].spin=2,
    g=>g.bonds[0].i=1,g=>g.bonds[2].j=2,g=>g.bonds[1].order=1,g=>g.atoms.pop()
  ]){
    const bad=structuredClone(result);mutate(bad);
    assert.throws(()=>checkGraph(source,bad),/3D生成中/);
  }
});

test('wildcards and pentavalent neutral carbon are rejected without misreading aromatic bond codes',()=>{
  const source={atoms:[atom(6,1),atom(6),atom(6)],bonds:[bond(0,1,2),bond(0,2,2)]};
  assert.throws(()=>checkInput(source),/炭素/);
  for(const b of source.bonds){b.order=4;b.aromatic=true;}
  checkInput(source);
  source.atoms[0].number=0;assert.throws(()=>checkInput(source),/未指定/);
});

test('tetrahedral orientation, invalid geometry and nonbonded overlaps are checked separately',()=>{
  const s={atoms:[atom(6),atom(1),atom(1),atom(1),atom(1)],bonds:[1,2,3,4].map(i=>bond(0,i))};
  const points=[[0,0,0],[.6,.6,.6],[-.6,-.6,.6],[-.6,.6,-.6],[.6,-.6,-.6]];
  const result=inspect(s,points);assert.equal(result.fragments,1);
  assert.notEqual(result.orientation,inspect(s,points.map(([x,y,z])=>[x,y,-z])).orientation);
  assert.throws(()=>inspect(s,points.map(([x,y])=>[x,y,0])),/平面/);
  for(const [value,pattern] of [[NaN,/不正/],[5,/結合距離/]]){
    const bad=structuredClone(points);bad[1][0]=value;assert.throws(()=>inspect(s,bad),pattern);
  }
  s.atoms.push(atom(8));assert.throws(()=>inspect(s,[...points,[.1,0,0]]),/重なって/);
  assert.equal(inspect(s,[...points,[4,0,0]]).fragments,2);
});

test('alkene substituent inversion changes the post-refinement check',()=>{
  const s={atoms:[atom(6),atom(6),atom(17),atom(1),atom(17),atom(1)],
    bonds:[bond(0,1,2),bond(0,2),bond(0,3),bond(1,4),bond(1,5)]};
  const cis=[[0,0,0],[1.34,0,0],[-.8,1.5,0],[-.5,-.9,0],[2,1.5,0],[1.8,-.9,0]];
  const trans=cis.map(([x,y,z],i)=>[x,i>=4?-y:y,z]);
  assert.notEqual(inspect(s,cis).orientation,inspect(s,trans).orientation);
});

test('worker queues requests during one bootstrap, retries from fresh input once and frees owned objects',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
  const responses=[],modes=[],inputs=[],deleted=[];
  let starts=0,downloads=0;
  // A one-atom mock deliberately fails the fast build and rejects MMFF94 setup.
  // The browser integration suite exercises the actual bundled WASM.
  class Mol {
    IsReaction(){return false;}
    NumAtoms(){return 1;}
    NumBonds(){return 0;}
    SetCorrectedForPH(){}
    SetAutomaticFormalCharge(){}
    GetDimension(){return 3;}
    GetAtom(){
      return {GetAtomicNum:()=>2,GetFormalCharge:()=>0,GetIsotope:()=>0,GetSpinMultiplicity:()=>0,
        GetImplicitHCount:()=>0,GetX:()=>0,GetY:()=>0,GetZ:()=>0};
    }
    delete(){deleted.push(this);}
  }
  class Converter {
    setInFormat(){return true;}
    setOutFormat(){return true;}
    addOption(){}
    readString(mol,text){mol.text=text;return true;}
    writeString(mol){return mol.text;}
    delete(){deleted.push(this);}
  }
  const module={OBMol:Mol,ObConversionWrapper:Converter,ObConversion_Option_type:{OUTOPTIONS:1},
    OBForceField:{FindForceField:name=>({IsSetupNeeded:()=>false,Setup:()=>name==='UFF'})},
    OBOp:{FindType:()=>({Do(mol,mode){
      modes.push(mode);inputs.push(mol);
      return mode==='slow'&&mol.text==='valid';
    }})}};
  const self={location:{href:'https://example.test/chem-worker.js'},postMessage:r=>responses.push(r)};
  const context=vm.createContext({self,URL,ConformerCheck:{checkInput,checkGraph,inspect},importScripts(){},
    async fetch(){downloads++;return {ok:true,arrayBuffer:()=>new ArrayBuffer(1)};},
    OpenBabelModule(){starts++;self.__$openBabelInitialized$__({module});}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../chem-worker.js'),'utf8'),context);
  self.onmessage({data:{id:1,warmup:true}});
  for(const [id,data] of [[2,'valid'],[3,'invalid']])
    self.onmessage({data:{id,data,input:'smi',output:'mol',generate:true}});
  self.onmessage({data:{id:4,input:'mol',output:'can',identify:true,data:['a','b']}});
  await vm.runInContext('queue',context);
  assert.equal(starts,1);assert.equal(downloads,2);
  assert.deepEqual(responses.map(r=>r.id),[1,2,3,4]);assert.equal(responses[0].result,true);
  assert.equal(responses[1].stats.attempts,2);assert.equal(responses[1].stats.forceField,'UFF');
  assert.match(responses[2].error,/3D構造/);assert.deepEqual(responses[3].result,['a','b']);
  assert.deepEqual(modes,['med','slow','med','slow']);
  assert.equal(new Set(inputs).size,4);assert.ok(inputs.every(mol=>deleted.includes(mol)));
  assert.equal(new Set(deleted).size,deleted.length);
});
