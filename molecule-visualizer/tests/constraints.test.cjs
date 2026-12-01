const test=require('node:test'),assert=require('node:assert/strict'),C=require('../constraints.js');
const state=()=>({atoms:[{id:'a',element:'O'},{id:'b',element:'H'},{id:'c',element:'H'}],metadata:{}});
test('fixed atom IDs survive reordering; parser supports lists and inclusive ranges',()=>{
 const s=state();assert.deepEqual(C.parse('1, 2-3 1',s.atoms),['a','b','c']);
 C.attach(s,[0,2]);s.atoms.reverse();assert.deepEqual(C.indices(s),[0,2]);
 for(const input of ['0','4','3-2','1.5','1-99999999','a'])assert.throws(()=>C.parse(input,s.atoms));
 s.atoms.pop();assert.throws(()=>C.indices(s),/削除済み/);s.metadata.constraints.enabled=false;assert.deepEqual(C.indices(s),[]);
});
test('fixed job requests reject all-fixed, mismatched batches and unsupported old services',()=>{
 const s=state();C.attach(s,[0]);const data={mode:'optimize',symbols:['O','H','H']};
 assert.deepEqual(C.forJob(s,data,{fixedAtoms:true}),[0]);assert.throws(()=>C.forJob(s,data,{}),/bridge.py/);
 for(const mode of ['ts','cineb','vibrations'])assert.throws(()=>C.forJob(s,{...data,mode}),/専用/);
 assert.throws(()=>C.forJob(s,{...data,vibrations:{}}),/専用/);assert.throws(()=>C.forJob(s,{...data,symbols:['H','O','H']}),/File-order/);
 C.attach(s,[0,1,2]);assert.throws(()=>C.indices(s),/全原子/);
});
test('result acceptance rejects moved fixed atoms, omitted constraints and corrupted intermediate frames',()=>{
 const data={fixedAtoms:[0],images:[[[0,0,0],[1,0,0]]]},r={fixedAtoms:[0],images:[[[0,0,0],[.9,0,0]]],trajectory:{images:[[[0,0,0],[1,0,0]],[[0,0,0],[.9,0,0]]]}};
 C.validateResult(r,data);
 for(const mutate of [r=>r.fixedAtoms=[],r=>r.images[0][0][0]=1e-15,r=>r.trajectory.images[0][0][2]=.01]){const bad=structuredClone(r);mutate(bad);assert.throws(()=>C.validateResult(bad,data));}
});
test('independently loaded frames preserve imported fixed atom masks and reject conflicting common masks',()=>{
 const empty=state(),first=state(),last=state();C.attach(first,[1]);C.attach(last,[1]);
 const job={mode:'neb',symbols:['O','H','H']},info={fixedAtoms:true,fixedAtomModes:['neb']};
 assert.deepEqual(C.forFrames(empty,[first,last],job,info),[1]);
 C.attach(last,[2]);assert.throws(()=>C.forFrames(empty,[first,last],job,info),/異なります/);
 assert.deepEqual(C.forFrames(empty,[first,last],{...job,mode:'evaluate'},info),[]);
});

test('equivalent anchored images in an oblique slab are normalized only along periodic directions',()=>{
 const s=state();C.attach(s,[0]);
 const info={fixedAtoms:true,fixedAtomModes:['neb','dsafir']};
 const cell={vectors:[[5,0,0],[4.75,.8,0],[1,.3,19]],pbc:[true,true,false]};
 for(const mode of info.fixedAtomModes){
   const base=[[0,0,0],[0,1,0],[0,-1,0]],last=structuredClone(base);
   last[0]=[125-4.75,-.8,0];last[1][0]=.2;
   const data={symbols:['O','H','H'],mode,cell,images:[base,last]};
   C.forJob(s,data,info);assert.deepEqual(last[0],base[0]);
   last[0]=[1,.3,19];assert.throws(()=>C.forJob(s,data,info),/固定原子/);
 }
});
