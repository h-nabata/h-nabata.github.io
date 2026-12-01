const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function recordingContext(commands) {
  const states = [];
  let shape;
  return {
    globalAlpha: 1,
    save() { states.push([this.globalAlpha, this.strokeStyle]); },
    restore() { [this.globalAlpha, this.strokeStyle] = states.pop(); },
    beginPath() { shape = 'line'; },
    arc() { shape = 'circle'; },
    stroke() { commands.push({op:'stroke', shape, color:this.strokeStyle, alpha:this.globalAlpha}); },
    fill() { commands.push({op:'fill', shape, alpha:this.globalAlpha}); },
    drawImage() { commands.push({op:'sprite', alpha:this.globalAlpha}); },
    fillText(text, x, y) { commands.push({op:'label', text, x, y, alpha:this.globalAlpha}); },
    createRadialGradient() { return {addColorStop(){}}; },
    fillRect(){}, lineTo(){}, moveTo(){}, setLineDash(){}, setTransform(){}, strokeText(){}, closePath(){}
  };
}

function fixture(viewSettings, extras = {}) {
  const commands = [];
  const document = {createElement:()=>({getContext:()=>recordingContext([])})};
  const window = {};
  const context = vm.createContext({window, document});
  for (const file of ['model', 'bonding', 'io', 'periodic', 'renderer3dmol']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file+'.js'), 'utf8'), context);
  }
  const mv = window.MoleculeVisualizer;
  const renderer = new mv.Renderer3DMol('viewer');
  renderer.canvas = {clientWidth:640, clientHeight:480};
  renderer.ctx = recordingContext(commands);
  renderer.setViewAngles(0,0);
  renderer.state = mv.Model.createState({
    atoms:[{id:'C', element:'C', x:-1}, {id:'H', element:'H', x:1}, {id:'Na', element:'Na', y:1}],
    bonds:[{id:'b1', atom1:'C', atom2:'H', source:'manual'}],
    viewSettings:{...viewSettings, showElementLabels:true},
    ...extras
  });
  renderer.draw();
  return {renderer, commands, mv};
}

test('stick and wire draw bonds without spheres and retain labels and selection at the projected centers',()=>{
  for (const style of ['stick','wire']) {
    const {renderer, commands} = fixture({style}, {selectedAtomIds:['Na']});
    assert.deepEqual(commands.map(draw=>[draw.op, draw.shape]), [
      ['stroke','line'], ['stroke','circle'], ['label',undefined], ['label',undefined], ['label',undefined]
    ]);
    for (const point of renderer.projectedAtoms) {
      const label = commands.find(draw=>draw.op==='label'&&draw.text===point.atom.element);
      assert.equal(label.x, point.x);
      assert.equal(label.y, point.y-6);
      assert.equal(renderer.pickAtom(point.x,point.y).id, point.atom.id);
    }
    const sodium = renderer.projectedAtoms.find(point=>point.atom.id==='Na');
    assert.equal(renderer.atomIdsInBox({x1:sodium.x-2,y1:sodium.y-2,x2:sodium.x+2,y2:sodium.y+2})[0],'Na');
  }
});

test('sphere and bond opacity are independent, with opaque labels and a reused projection',()=>{
  for (const projection of ['orthographic','perspective']) {
    const {renderer, commands} = fixture({style:'stickball', projection, atomOpacity:.25, bondOpacity:.4});
    const sphereOp = projection==='orthographic'?'sprite':'fill';
    assert.deepEqual(commands.filter(draw=>draw.op===sphereOp).map(draw=>draw.alpha), [.25,.25,.25]);
    assert.deepEqual(commands.filter(draw=>draw.op==='stroke'&&draw.shape==='line').map(draw=>draw.alpha), [.95*.4]);
    assert.ok(commands.filter(draw=>draw.op==='label').every(draw=>draw.alpha===1));

    const previousBuilds = renderer.projectionBuilds;
    renderer.state.viewSettings.atomOpacity = 0;
    renderer.state.viewSettings.bondOpacity = 0;
    commands.length = 0;
    renderer.draw();
    assert.deepEqual(commands.map(draw=>draw.op), ['label','label','label']);
    assert.equal(renderer.projectionBuilds, previousBuilds);
  }
});

test('space filling retains its spheres, and bond selection remains visible at zero opacity',()=>{
  const spaceFill = fixture({style:'vdw'});
  assert.equal(spaceFill.commands.filter(draw=>draw.op==='sprite'||draw.op==='fill').length,3);
  assert.equal(spaceFill.commands.filter(draw=>draw.op==='stroke'&&draw.shape==='line').length,0);
  const selected = fixture({style:'wire', bondOpacity:0}, {selectedBondIds:['b1']});
  const highlight = selected.commands.find(draw=>draw.op==='stroke');
  assert.equal(highlight.color,'#07959c');
  assert.equal(highlight.alpha,.95);
});


test('camera motion reuses periodic bond offsets, with invalidation on coordinate and cell edits', () => {
  const {renderer,mv}=fixture({style:'wire'});
  renderer.state.atoms[0].x=.15;
  renderer.state.atoms[1].x=4.85;
  renderer.state.metadata.cell=mv.Periodic.cell([[5,0,0],[0,5,0],[0,0,5]],[true,false,false]);
  let imageCalls=0;
  const imageShifts=mv.Bonding.imageShifts;
  mv.Bonding.imageShifts=(...args)=>{imageCalls++;return imageShifts(...args);};
  renderer.draw();
  assert.equal(imageCalls,1);
  assert.equal(renderer.projectedBonds.length,2);
  const initialOffsets=renderer.geometryCache.offsets;

  renderer.setViewAngles(.1,.2);
  renderer.draw();
  assert.equal(imageCalls,1);
  assert.equal(renderer.geometryCache.offsets,initialOffsets);
  assert.equal(renderer.projectedBonds.length,2);

  renderer.state.atoms[1].x=.85;
  renderer.draw();
  assert.equal(imageCalls,2);
  assert.equal(renderer.projectedBonds.length,1);
  renderer.state.metadata.cell=mv.Periodic.cell([[6,0,0],[0,5,0],[0,0,5]],[true,false,false]);
  renderer.draw();
  assert.equal(imageCalls,3);
});
