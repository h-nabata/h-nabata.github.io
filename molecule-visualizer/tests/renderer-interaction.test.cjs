const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function scene(options) {
  const frames = new Map(), events = {}, lines = [], sprites = [], dashes = [];
  let seq = 0, dash = [], width = 600, height = 400;
  const ctx = {
    beginPath(){}, moveTo(){}, lineTo(){}, save(){}, restore(){}, fill(){}, arc(){},
    fillRect(){}, fillText(){}, setTransform(){}, createRadialGradient(){return {addColorStop(){}};},
    stroke(){lines.push([this.strokeStyle, this.globalAlpha, this.lineWidth, ...dash]);},
    drawImage(sprite){sprites.push(sprite);},
    setLineDash(pattern){dashes.push(pattern);dash = pattern;}
  };
  const canvas = {
    style:{}, clientWidth:width, clientHeight:height, focus(){}, setPointerCapture(){},
    getBoundingClientRect(){return {width, height, left:0, top:0};},
    addEventListener(name, fn){events[name] = fn;}
  };
  const window = {
    addEventListener(){},
    requestAnimationFrame(fn){frames.set(++seq, fn);return seq;},
    cancelAnimationFrame(id){frames.delete(id);}
  };
  const document = { createElement:()=>({getContext:()=>({
    setTransform(){}, createRadialGradient(){return {addColorStop(){}};},
    beginPath(){}, arc(){}, fill(){}, stroke(){}
  })}) };
  const context = vm.createContext({window,document});
  for(const name of ['model','bonding','io','periodic','renderer3dmol']){
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'),context);
  }
  const mv = window.MoleculeVisualizer, r = new mv.Renderer3DMol('viewer');
  r.canvas=canvas; r.ctx=ctx; r.setViewAngles(0,0); r.installCanvasEvents();
  const state = mv.Model.createState(options);
  r.renderState(state,false);
  const fire = (type, x, y)=>events[type]({type,clientX:x,clientY:y,button:0,pointerId:1,preventDefault(){}});
  return {mv,r,state,frames,fire,lines,sprites,dashes};
}

const atoms = [{id:'one',element:'C',x:-1},{id:'two',element:'H',x:1}];
const bond = {id:'b',atom1:'one',atom2:'two'};

test('drag events retain every edit, coalesce drawing and measurement, and end without a redundant frame',()=>{
  const {mv,r,state,frames,fire} = scene({atoms});
  const {x,y}=r.projectedAtoms[0];
  const measured=[];
  mv.MeasurementUI={sync:()=>measured.push(state.atoms[0].x)};
  r.setInteractionMode('move');
  r.onAtomsDrag=()=>{state.atoms[0].x+=.25;r.updateSelection(state);};
  r.onDragEnd=()=>r.renderState(state,true);
  const before=r.drawCount;
  fire('pointerdown',x,y);
  for(let i=1;i<=4;i++)fire('pointermove',x+8*i,y);
  assert.equal(state.atoms[0].x,0);
  assert.equal(r.drawCount,before);
  assert.equal(frames.size,1);
  assert.deepEqual(measured,[]);
  const draw=[...frames.values()][0];frames.clear();draw();
  assert.deepEqual(measured,[0]);
  assert.equal(r.projectedAtoms[0].x,300);
  fire('pointermove',x+50,y);
  fire('pointerup',x+50,y);
  assert.equal(frames.size,0);
  assert.equal(r.drawCount,before+2);
  assert.deepEqual(measured,[0,.25]);
  const p=r.projectedAtoms[0];
  r.onAtomClick=id=>{state.selectedAtomIds.add(id);r.updateSelection(state);};
  fire('pointerdown',p.x,p.y);fire('pointerup',p.x,p.y);
  assert.equal(frames.size,0);
  assert.equal(r.drawCount,before+3);
  assert.equal(state.selectedAtomIds.has('one'),true);
});

test('pan, zoom and style changes match a fresh projection including periodic images and edited attributes',()=>{
  const metadata={cell:{vectors:[[5,0,0],[0,5,0],[0,0,5]],pbc:[true,false,false]}};
  for(const projection of ['perspective','orthographic']){
    const {r,state,lines}=scene({
      atoms:[{...atoms[0],x:.25},{...atoms[1],x:4.75}],bonds:[bond],metadata,
      viewSettings:{projection}
    });
    assert.equal(r.projectedBonds.length,2);
    const initial=r.projectionBuilds;
    state.atoms[0]={...state.atoms[0],charge:2};
    state.bonds[0]={...state.bonds[0],order:2};
    r.panX=11;r.panY=-7;r.zoom=1.2;state.viewSettings.style='wire';
    lines.length=0;r.draw();
    assert.equal(r.projectionBuilds,initial);
    assert.equal(r.projectedAtoms[0].atom.charge,2);
    assert.ok(r.projectedBonds.every(p=>p.bond===state.bonds[0]));
    assert.equal(lines.filter(([color])=>color==='#85969e').length,4);
    const snapshot=()=>JSON.stringify([r.projectedAtoms,r.projectedBonds]);
    const actual=snapshot();
    r.geometryCache=null;r.draw();
    assert.equal(snapshot(),actual);
    r.rollCamera(.2);r.draw();
    assert.equal(r.projectionBuilds,initial+2);
  }
});

test('offscreen atom painting is skipped without losing crossing bonds, hit testing or restored spheres',()=>{
  const {r,sprites,lines}=scene({atoms,bonds:[bond]});
  assert.equal(sprites.length,2);
  const original=sprites[0];
  sprites.length=lines.length=0;
  r.zoom=5;r.draw();
  assert.equal(sprites.length,0);
  assert.equal(lines.length,1);
  assert.equal(r.pickBond(300,200).id,'b');
  assert.equal(r.projectedAtoms.length,2);
  r.panX=1000;r.draw();
  assert.equal(lines.length,1);
  r.panX=0;r.zoom=1.1;r.draw();
  assert.equal(sprites.length,2);
  assert.notEqual(sprites[0],original);
  assert.equal(r.atomSprites.size,2);
  const next=sprites[0];
  r.pixelRatio=2;r.draw();
  assert.notEqual(sprites[2],next);
  assert.equal(r.atomSprites.size,2);
});

test('consecutive bonds reuse stroke settings without leaking aromatic dashes or selection style',()=>{
  const bonds=[1,1,4,1,1,1].map((order,i)=>({...bond,id:'b'+i,order}));
  bonds[4].type='hydrogen';bonds[4].source='inferred';
  const {lines,dashes}=scene({atoms,bonds,viewSettings:{style:'wire',bondOpacity:.5},selectedBondIds:['b4']});
  const single=['#85969e',.475,1.4];
  assert.deepEqual(lines,[single,single,single,[...single,5,4],single,['#07959c',.72,5,5,4],single]);
  assert.equal(dashes.length,5);
});
