const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const project = path.resolve(__dirname, '..');
const context = vm.createContext({ window: {}, console, TextDecoder, Uint8Array });
for (const name of ['model', 'bonding', 'geometry', 'io', 'molfile', 'periodic', 'formats', 'structure-import']) {
    vm.runInContext(fs.readFileSync(path.join(project, name + '.js'), 'utf8'), context);
}
const { Formats, IO } = context.window.MoleculeVisualizer;
const systems = [
    ['materials/water.xyz', 3], ['materials/dry-ice.xyz', 12], ['materials/copper.xyz', 4],
    ['materials/halite.xyz', 2], ['materials/mgo-surface.xyz', 16], ['materials/mgo-water.xyz', 19],
    ['materials/graphene-epoxide-path.xyz', 9, 5], ['polyethylene-periodic.xyz', 24],
    ['materials/polyethylene-disordered.xyz', 258], ['materials/silica-glass.xyz', 192],
    ['materials/liquid-argon.xyz', 108],
];
test('all material benchmarks preserve file-order coordinates and cells through XYZ import/export', () => {
    for (const [filename, atoms, count = 1] of systems) {
        const content = fs.readFileSync(path.join(project, 'examples', filename), 'utf8');
        const model = Formats.parse(content, 'auto', { filename });
        const original = model.metadata.trajectory || [model];
        const exported = IO.parseXYZToState(original.map(IO.stateToXYZText).join(''));
        const copies = exported.metadata.trajectory || [exported];
        assert.equal(original.length, count, filename);
        assert.equal(copies.length, count, filename);
        for (let k = 0; k < count; ++k) {
            assert.equal(original[k].atoms.length, atoms, filename);
            assert.equal(copies[k].atoms.length, atoms, filename);
            const cell = original[k].metadata.cell;
            const copyCell = copies[k].metadata.cell;
            if (filename === 'materials/water.xyz') {
                assert.ok(!cell && !copyCell, filename);
            } else {
                assert.ok(cell.pbc.every(Boolean) && copyCell.pbc.every(Boolean), filename);
                cell.vectors.flat().forEach((v, i) => assert.ok(Math.abs(v - copyCell.vectors.flat()[i]) < 1e-7, filename));
            }
            original[k].atoms.forEach((p, i) => {
                const q = copies[k].atoms[i];
                assert.equal(q.element, p.element, filename);
                assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-5, filename);
            });
        }
    }
});
test('nonperiodic ASE XYZ needs no cell, periodic and malformed flags still require valid data', () => {
    for (const flags of ['F F', 'F 0 other', 'F F F T', 'T F F', '']) {
        assert.throws(() => IO.parseXYZToState(`1\npbc="${flags}"\nH 0 0 0\n`));
    }
    const tv = IO.parseXYZToState('1\npbc="T F F"\nH 0 0 0\nTV 3 0 0\nTV 0 4 0\nTV 0 0 5');
    assert.deepEqual(Array.from(tv.metadata.cell.pbc), [true, false, false]);
});
