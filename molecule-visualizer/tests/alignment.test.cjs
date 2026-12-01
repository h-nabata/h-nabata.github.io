const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const context = vm.createContext({window: {}});
for (const name of ['model', 'geometry', 'bonding', 'io', 'molfile', 'periodic', 'alignment']) {
  vm.runInContext(readFileSync(path.join(__dirname, '..', name + '.js'), 'utf8'), context, {filename: name + '.js'});
}
const {Alignment, Geometry: G, Model, Periodic: P} = context.window.MoleculeVisualizer;
const plain = value => JSON.parse(JSON.stringify(value));
const xyz = ({x, y, z}) => [x, y, z];
const geometry = [
  {id: 'C', element: 'C', x: -2, y: 3, z: 3},
  {id: 'H', element: 'H', x: 1, y: 5, z: 4},
  {id: 'F', element: 'F', x: 1, y: 3, z: 5},
  {id: 'N', element: 'N', x: 2, y: 1, z: 2}
];
const bonds = [{id: 'bond', order: 2, atom1: 'C', atom2: 'N'}];

function close(actual, expected, tolerance = 1e-11) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}
function preservesStructure(before, after) {
  const a = before.atoms, b = after.atoms;
  for (let i = 0; i < a.length; ++i) {
    assert.equal(a[i].id, b[i].id);
    for (let j = 0; j < i; ++j) close(G.distance(a[i], a[j]), G.distance(b[i], b[j]));
  }
  const signedVolume = ([u, v, w, x]) => G.dot(G.vsub(x, u), G.cross(G.vsub(v, u), G.vsub(w, u)));
  close(signedVolume(a), signedVolume(b));
  assert.deepEqual(plain(after.bonds), plain(before.bonds));
  assert.deepEqual([...after.selectedAtomIds], [...before.selectedAtomIds]);
}
function transform(state, target) {
  return Alignment.applyTransform(state, Alignment.fromSelection(state, target));
}

test('one selected atom becomes the origin by translating every atom', () => {
  const state = Model.createState({atoms: geometry, bonds, selectedAtomIds: ['H']});
  const before = plain(state.atoms);
  const after = transform(state, '');
  assert.deepEqual(xyz(after.atoms[1]), [0, 0, 0]);
  assert.deepEqual(xyz(after.atoms[0]), [-3, -2, -1]);
  assert.deepEqual(plain(state.atoms), before);
  preservesStructure(state, after);
});

test('two ordered atoms fit the positive selected axis, even for an antiparallel selection', () => {
  const negativeX = {...geometry[1], x: -4, y: 3, z: 3};
  for (const atoms of [geometry, [geometry[0], negativeX, ...geometry.slice(2)]]) {
    for (const [axis, idx] of [['x', 0], ['y', 1], ['z', 2]]) {
      const state = Model.createState({atoms, bonds, selectedAtomIds: ['C', 'H']});
      const after = transform(state, axis);
      assert.deepEqual(xyz(after.atoms[0]), [0, 0, 0]);
      xyz(after.atoms[1]).forEach((coordinate, i) => close(coordinate,
        i === idx ? G.distance(state.atoms[0], state.atoms[1]) : 0));
      preservesStructure(state, after);
    }
  }
});

test('all ordered planes map B to axis 1 and place C on the positive side of axis 2', () => {
  for (const plane of ['xy', 'xz', 'yx', 'yz', 'zx', 'zy']) {
    const state = Model.createState({atoms: geometry, bonds, selectedAtomIds: ['F', 'N', 'C']});
    const after = transform(state, plane);
    const [b, c, a] = [after.atoms[3], after.atoms[0], after.atoms[2]];
    const remaining = 'xyz'.split('').find(axis => !plane.includes(axis));
    assert.deepEqual(xyz(a), [0, 0, 0]);
    assert.ok(b[plane[0]] > 0);
    close(b[plane[1]], 0);
    close(b[remaining], 0);
    close(c[remaining], 0);
    assert.ok(c[plane[1]] > 0);
    preservesStructure(state, after);
  }
});

test('reject duplicate coordinates and nearly collinear points before starting an edit', () => {
  const a = {...geometry[0], x: 0, y: 0, z: 0};
  const b = {...geometry[1], x: 1, y: 0, z: 0};
  const c = {...geometry[2], x: 1e4, y: 5e-5, z: 0};
  const state = Model.createState({atoms: [a, b, c], selectedAtomIds: ['C', 'H', 'F']});
  assert.throws(() => transform(state, 'xy'), /一直線/);
  assert.throws(() => transform(state, 'yy'), /順に選んで/);
  state.atoms[1] = {...a, id: 'H'};
  assert.throws(() => transform(state, 'yz'), /同じ位置/);
  state.atoms[1].z = Infinity;
  assert.throws(() => transform(state, 'xz'), /座標/);
});

test('all trajectory frames, each cell and known Cartesian vectors rotate together', () => {
  const state = Model.createState({
    atoms: [
      {...geometry[0], x: 0, y: 0, z: 0, xyzExtras: {force: {type: 'R', values: ['1', '2', '3']}}},
      {...geometry[1], x: 0, y: 2, z: 0},
      ...geometry.slice(2)
    ],
    bonds,
    selectedAtomIds: ['C', 'H'],
    metadata: {
      cell: P.cell([[4, 0, 0], [1, 5, 0], [1, 2, 12]], [true, true, false]),
      optimization: {fixedComponents: [
        {atomId: 'F', axes: [true, false, false], basis: 'cartesian'},
        {atomId: 'N', axes: [true, false, false], basis: 'fractional'}
      ]},
      externalCalculation: {energyEV: -5}
    }
  });
  const displaced = Model.cloneState(state);
  displaced.atoms = displaced.atoms.map(atom => ({...atom, x: atom.x + 3}));
  displaced.metadata.cell = P.cell([[5, 0, 0], [1, 5, 0], [1, 2, 12]], [true, true, false]);
  state.metadata.trajectory = Model.shareTrajectory([P.snapshot(displaced), P.snapshot(state)]);
  state.metadata.frameIndex = 1;
  const original = plain(state.metadata);
  const next = transform(state, 'x');
  // This 90° rotation sends +Y to +X and +X to -Y.
  close(next.metadata.cell.vectors[0][1], -4);
  close(next.metadata.trajectory[0].metadata.cell.vectors[0][1], -5);
  close(next.metadata.trajectory[0].atoms[0].y, -3);
  assert.deepEqual(xyz(next.metadata.trajectory[1].atoms[0]), [0, 0, 0]);
  assert.deepEqual(plain(next.metadata.cell.pbc), [true, true, false]);
  const [fx, fy, fz] = next.atoms[0].xyzExtras.force.values.map(Number);
  close(fx, 2); close(fy, -1); close(fz, 3);
  assert.deepEqual(plain(next.metadata.optimization.fixedComponents[0].axes), [false, true, false]);
  assert.deepEqual(plain(next.metadata.optimization.fixedComponents[1].axes), [true, false, false]);
  assert.equal(next.metadata.externalCalculation, undefined);
  assert.equal(next.metadata.trajectory[0].metadata.externalCalculation, undefined);
  assert.deepEqual(plain(state.metadata), original);
  preservesStructure(state, next);
});

test('an incompatible trajectory or an oblique Cartesian lock cannot partially edit the input', () => {
  const state = Model.createState({atoms: geometry, selectedAtomIds: ['C', 'H']});
  state.metadata.optimization = {fixedComponents: [{atomId: 'N', axes: [true, false, false], basis: 'cartesian'}]};
  const before = plain(state);
  assert.throws(() => transform(state, 'x'), /Cartesian方向固定/);
  assert.deepEqual(plain(state), before);
  delete state.metadata.optimization;
  state.metadata.trajectory = [P.snapshot(state), {atoms: [geometry[0]], bonds: [], metadata: {}}];
  const beforeTrajectory = plain(state);
  assert.throws(() => transform(state, 'x'), /原子数/);
  assert.deepEqual(plain(state), beforeTrajectory);
});

test('generic rigid transform can place the source origin at a destination', () => {
  const state = Model.createState({atoms: geometry, selectedAtomIds: ['F']});
  const fit = Alignment.fromSelection(state, '');
  const next = Alignment.applyTransform(state, {...fit, destination: {x: 1, y: 2, z: 3}});
  assert.deepEqual(xyz(next.atoms[2]), [1, 2, 3]);
  preservesStructure(state, next);
});
