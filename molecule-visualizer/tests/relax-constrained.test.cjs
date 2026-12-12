const test=require('node:test'),assert=require('node:assert/strict');
const relax=require('../relax.js'),C=require('../constraints.js'),P=require('../periodic.js');
function pair(){
  return {atoms:[{id:'anchor',element:'C',x:0,y:0,z:0},{id:'mobile',element:'C',x:1.45,y:1,z:.8}],
    bonds:[{atom1:'anchor',atom2:'mobile'}],metadata:{}};
}
function run(s,options={}){
  const mic=s.metadata.cell?P.prepareMinimumImage(s.metadata.cell):null;
  return relax(s,{C:.76,H:.31},mic,{timeLimit:60000,...options});
}

test('fixed IDs follow reordering and Cartesian locks only restrict their own directions',()=>{
  const s=pair();
  C.attach(s,[0]);s.atoms.reverse();
  s.metadata.optimization={fixedComponents:[{atomId:'mobile',axes:[true,false,true]}]};
  // Even the best achievable length exceeds the target: reaction forces on
  // fixed components must not keep the mobile solver running.
  const before=structuredClone(s),r=run(s);
  assert.deepEqual(s,before);assert.deepEqual(r.coordinates[1],[0,0,0]);
  assert.equal(r.coordinates[0][0],1.45);assert.equal(r.coordinates[0][2],.8);
  assert.ok(Math.abs(r.coordinates[0][1])<.001);
  assert.ok(r.final<r.initial&&r.final>0);assert.equal(r.reason,'converged');
  assert.ok(r.maxGradient<1e-4);assert.equal(r.fixedCount,1);assert.equal(r.directionalCount,1);
  s.metadata.constraints.enabled=false;
  s.metadata.optimization.fixedComponents[0].enabled=false;
  assert.notDeepEqual(run(s).coordinates[1],[0,0,0]);
});

test('direction locks preserve fractional coordinates in a skew cell, with one or two mobile axes',()=>{
  const s=pair();C.attach(s,[0]);
  const cell=s.metadata.cell=P.cell([[8,0,0],[4,8,0],[2,3,9]],[true,true,false]);
  const mic=P.prepareMinimumImage(cell),initial=mic.fractional([1.45,1,.8]);
  for(const axes of [[true,true,false],[true,false,false]]){
    s.metadata.optimization={fixedComponents:[{atomId:'mobile',axes,basis:'fractional'}]};
    const r=run(s),final=mic.fractional(r.coordinates[1]);
    assert.equal(r.reason,'converged');assert.ok(r.final<r.initial);
    axes.forEach((locked,k)=>assert.equal(Math.abs(initial[k]-final[k])<1e-10,locked));
    assert.deepEqual(r.coordinates[0],[0,0,0]);
  }
});

test('incompatible, missing and all-fixed constraints cannot be ignored',()=>{
  const s=pair();
  C.attach(s,[0,1]);assert.throws(()=>run(s),/全原子/);
  C.attach(s,[0]);s.metadata.constraints.fixedAtomIds[0]='deleted';
  assert.throws(()=>run(s),/削除済み/);
  C.attach(s,[0]);s.metadata.optimization={fixedComponents:[{atomId:'mobile',axes:[true,true,true]}]};
  assert.throws(()=>run(s),/全方向/);
  s.metadata.optimization.fixedComponents[0]={atomId:'mobile',axes:[false,true,true],basis:'fractional'};
  assert.throws(()=>run(s),/分率座標/);
  for(const constraints of [{rigidGroups:[{}]},{internalEnabled:true,coordinates:[{}]}]){
    s.metadata.optimization=constraints;assert.throws(()=>run(s),/外部エンジン/);
  }
  s.metadata.optimization={};s.metadata.groupConstraints={enabled:true};
  assert.throws(()=>run(s),/外部エンジン/);
});

test('the last accepted geometry determines convergence, including the last allowed step',()=>{
  const s=pair();
  assert.equal(run(s,{timeLimit:0}).reason,'timeLimit');
  const partial=run(s,{maxSteps:1});assert.equal(partial.reason,'maxSteps');
  assert.ok(partial.final<partial.initial&&partial.maxGradient>1e-4);
  Object.assign(s.atoms[1],{x:1.54,y:0,z:0});
  const complete=run(s,{maxSteps:1});assert.equal(complete.reason,'converged');
  assert.equal(complete.steps,1);assert.ok(complete.maxGradient<1e-4);
  Object.assign(s.atoms[1],{x:1.52});
  assert.equal(run(s).steps,0);
});

test('spatial shell matches exhaustive pairs for distant bins and short periodic repeats with fixed atoms',()=>{
  for(const cell of [null,P.cell([[4,0,0],[2,8,0],[1,1,30]],[true,true,false])]){
    const atoms=Array.from({length:108},(_,i)=>({id:'a'+i,element:i%2?'C':'H',
      x:(cell?0:1e6)+i%3*1.8,y:Math.floor(i/3)%3*3.1,z:Math.floor(i/9)*2.1}));
    const state={atoms,metadata:{cell},bonds:[{atom1:'a0',atom2:'a2'},{atom1:'a0',atom2:'a4'}]};
    C.attach(state,[1,3,7]);
    const result=run(state,{maxSteps:8});
    assert.ok(result.final<result.initial);
    assert.deepEqual(result,run(state,{maxSteps:8,neighborList:false}));
  }
});
