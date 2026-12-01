const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const ctx = vm.createContext({window: {}, TextDecoder, Uint8Array});
for (const name of ['model', 'bonding', 'geometry', 'io', 'molfile', 'periodic', 'formats', 'structure-import', 'sample-catalog']) {
  vm.runInContext(fs.readFileSync(path.join(root, name+'.js'), 'utf8'), ctx, {filename: name+'.js'});
}
const {SampleCatalog: catalog, IO} = ctx.window.MoleculeVisualizer;
const read = entry => fs.readFileSync(path.join(root, 'examples/database', entry.file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const molecules = {
  '2519': [{C: 8, H: 10, N: 4, O: 2}, 25],
  '2244': [{C: 9, H: 8, O: 4}, 21],
  '5950': [{C: 3, H: 7, N: 1, O: 2}, 12],
  '5793': [{C: 6, H: 12, O: 6}, 24],
  '8078': [{C: 6, H: 12}, 18],
  '679': [{C: 2, H: 6, S: 1, O: 1}, 9]
};
const crystals = {
  '9003308': [{Na: 4, Cl: 4}, [5.6401, 5.6401, 5.6401]],
  '9011998': [{Si: 8}, [5.430941, 5.430941, 5.430941]],
  '9008536': [{Fe: 2}, [2.8665, 2.8665, 2.8665]],
  '9008468': [{Cu: 4}, [3.61496, 3.61496, 3.61496]],
  '9000775': [{Si: 3, O: 6}, [4.916, 4.916, 5.4054]],
  '9004141': [{Ti: 2, O: 4}, [4.593, 4.593, 2.959]],
  '2100348': [{C: 24, H: 24}, [7.287, 9.2, 6.688]]
};
function composition(state) {
  const counts = {};
  for (const atom of state.atoms) counts[atom.element] = (counts[atom.element] || 0) + 1;
  return counts;
}
function checkIdentity(entry, state) {
  assert.equal(state.metadata.title, entry.name);
  assert.equal(state.metadata.sourceFile, entry.file);
  assert.deepEqual(plain(state.metadata.sampleSource), {database: entry.database, id: entry.id, url: entry.url});
  const restored = IO.parseProject(IO.stateToProjectText(state));
  assert.deepEqual(plain(restored.metadata.sampleSource), plain(state.metadata.sampleSource));
}

test('PubChem examples preserve each 3D conformer, composition and connection table', () => {
  assert.equal(catalog.molecules.length, Object.keys(molecules).length);
  for (const entry of catalog.molecules) {
    const raw = read(entry);
    const state = catalog.parse(entry, raw);
    const [elements, bonds] = molecules[entry.id];
    assert.match(raw, new RegExp('^'+entry.id+'\\n[^\\n]+3D\\n'));
    assert.ok(new Set(state.atoms.map(atom => atom.z)).size > 2, entry.name);
    assert.equal(state.metadata.cell ?? null, null);
    assert.deepEqual(composition(state), elements);
    assert.equal(state.bonds.length, bonds);
    checkIdentity(entry, state);
  }
});

test('COD examples expand to the expected full occupancy unit cell from each CIF', () => {
  assert.equal(catalog.crystals.length, Object.keys(crystals).length);
  for (const entry of catalog.crystals) {
    const raw = read(entry);
    assert.match(raw, new RegExp('^_cod_database_code\\s+'+entry.id+'$', 'm'));
    const state = catalog.parse(entry, raw);
    const [elements, lengths] = crystals[entry.id];
    assert.deepEqual(composition(state), elements);
    assert.deepEqual(plain(state.metadata.cell.pbc), [true, true, true]);
    assert.ok(state.atoms.every(atom => Number(atom.xyzExtras.occupancy.values[0]) === 1));
    assert.ok(!state.metadata.trajectory, entry.name);
    state.metadata.cell.vectors.forEach((vector, index) => {
      assert.ok(Math.abs(Math.hypot(...vector)-lengths[index]) < 1e-8, entry.name);
    });
    checkIdentity(entry, state);
  }
});
