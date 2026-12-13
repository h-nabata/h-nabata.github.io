const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function boot() {
  const window = new EventTarget();
  const context = vm.createContext({window, AbortController});
  for (const name of ['model','bonding','io','periodic','renderer3dmol','result-preview']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8'), context);
  }
  return window.MoleculeVisualizer;
}

const record = {
  title: 'H2', mode: 'cineb', nodeId: 'node-9', atomIds: ['h3','h8'],
  symbols: ['H','H'], positions: [[.37,0,0],[3.63,0,0]],
  cell: {vectors:[[4,0,0],[0,4,0],[0,0,4]], pbc:[true,true,false]},
  charge: 0, multiplicity: 1, engine: 'tblite', method: 'GFN2-xTB', energyEV: 0
};

test('result frame keeps file order, periodic contacts and an actual zero energy without sharing mutable metadata', () => {
  const M = boot(), row = structuredClone(record);
  const frame = M.ResultPreview.toFrame(row);
  assert.deepEqual(Array.from(frame.atoms,a=>a.id),row.atomIds);
  assert.equal(frame.bonds.length,1);
  assert.equal(frame.bonds[0].source,'inferred');
  assert.equal(frame.metadata.pathNodeId,'node-9');
  assert.equal(frame.metadata.externalCalculation.energyEV,0);
  const copy = M.IO.parseProject(M.IO.stateToProjectText(M.Model.createState(frame)));
  assert.equal(copy.metadata.totalCharge,0);
  assert.equal(copy.metadata.multiplicity,1);
  frame.atoms[0].x = 999;
  frame.metadata.cell.vectors[0][0] = 3;
  frame.metadata.cell.pbc[0] = false;
  assert.deepEqual(row,record);
});

test('a supplied topology overrides distance inference, including no bonds and aromatic order', () => {
  const M = boot();
  assert.equal(M.ResultPreview.toFrame({...record,bonds:[]}).bonds.length,0);
  const frame = M.ResultPreview.toFrame({...record,cell:null,symbols:['C','C'],bonds:[[0,1,1.5]]});
  assert.equal(frame.bonds[0].order,4);
  assert.equal(frame.bonds[0].source,'manual');
  assert.equal(frame.bonds[0].atom1,'h3');
  assert.equal(frame.bonds[0].atom2,'h8');
  assert.equal(frame.metadata.bondsInferred,false);
});

test('preview metadata distinguishes AFIR physical energies from artificial bias and absent energies', () => {
  const M = boot();
  const frame = M.ResultPreview.toFrame({...record,mode:'afir',energyEV:-2,biasEV:.5});
  assert.equal(frame.metadata.externalCalculation,undefined);
  assert.equal(frame.metadata.afirCalculation.physicalEnergyEV,-2);
  assert.equal(frame.metadata.afirCalculation.biasEnergyEV,.5);
  assert.equal(frame.metadata.afirCalculation.validation,'biased-trajectory-not-ts');
  assert.equal(M.ResultPreview.toFrame({...record,energyEV:null}).metadata.externalCalculation,undefined);
});

test('isolated result renderer never consults the editor overlays or leaves active events after destroy', () => {
  const M = boot();
  const forbidden = () => {throw Error('access to editor state');};
  M.OptimizationUI = {draw:forbidden};
  M.OrbitalsUI = {getMesh:forbidden,extent:forbidden};
  M.Measurements = {visible:forbidden};
  M.BuriedVolumeUI = {overlayFor:forbidden};
  M.PolarizabilityUI = {draw:forbidden};
  M.App = {getState:forbidden,renderer:forbidden};
  const canvas = new EventTarget(), positions = [];
  const ctx = {
    beginPath(){}, moveTo(){}, lineTo(){}, save(){}, restore(){}, fill(){}, stroke(){}, clearRect(){},
    fillRect(){}, fillText(){}, setTransform(){}, setLineDash(){}, createRadialGradient(){return {addColorStop(){}};},
    arc(x,y){positions.push([x,y]);}
  };
  Object.assign(canvas, {
    style:{}, clientWidth:460, clientHeight:300, getContext:()=>ctx, hasAttribute:()=>true,
    getBoundingClientRect:()=>({width:460,height:300,left:0,top:0})
  });
  const v = M.ResultPreview.create(canvas);
  v.show(record);
  const initial = positions.slice();
  assert.ok(initial.length);
  assert.equal(canvas.style.width,undefined);
  const press = key=>canvas.dispatchEvent(Object.assign(new Event('keydown'),{key}));
  press('ArrowLeft');
  assert.notDeepEqual(positions.slice(-initial.length),initial);
  press('Home');
  assert.deepEqual(positions.slice(-initial.length),initial);
  v.destroy();
  const count = positions.length;
  press('ArrowLeft');
  v.show(record);
  assert.equal(positions.length,count);
});

test('force-field structural snapshots retain atomic formal charges when opened in the editor', () => {
  const M=boot();
  const frame=M.ResultPreview.toFrame({...record,symbols:['N','O'],formalCharges:[1,-1],bonds:[[0,1,1]]});
  const state=M.Model.createState(frame);
  assert.deepEqual(Array.from(state.atoms,a=>a.charge),[1,-1]);
});
