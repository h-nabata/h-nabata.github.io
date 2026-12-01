const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Gamma result matches the job, movable atoms and reported imaginary-mode count', () => {
  const context = vm.createContext({window: {MoleculeVisualizer: {}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../vibration-ui.js'), 'utf8'), context);
  const {validate} = context.window.MoleculeVisualizer.VibrationUI;
  const symbols = ['C', 'Li'], positions = [[0, 0, 0], [1.5, 0, 0]];
  const job = {cell: {pbc: [true,true,true]}, fixedAtoms: [0]};
  const v = {spectrum: 'gamma', activeAtoms: [1], projectedTranslations: 0,
    status: 'completed', schema: 'molecule-vibrations/1', symbols, positions,
    units: {frequency: 'cm^-1', quantum: 'meV'}, settings: {imaginaryThreshold: 30},
    frequenciesCM: [137, 115, 369], quantaMEV: [17, 14, 46], imaginary: [true, false, false],
    significantImaginaryCount: 1, modes: [0,1,2].map(i => [[0,0,0], [0,1,2].map(k => +(k===i))])};
  assert.equal(validate(v, symbols, positions, job), v);
  assert.throws(() => validate({...v, spectrum: undefined}, symbols, positions, job), /周期条件/);
  assert.throws(() => validate(v, symbols, positions, {cell: null}), /周期条件/);
  assert.throws(() => validate({...v, activeAtoms:[0]}, symbols, positions, job), /可動原子/);
  assert.throws(() => validate({...v, significantImaginaryCount:2}, symbols, positions, job), /本数/);
  const invalidMode = structuredClone(v);
  invalidMode.modes[0][0][2] = .2;
  assert.throws(() => validate(invalidMode, symbols, positions, job), /固定原子/);
});
