const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { openDetails } = require('./workspace-commands.cjs');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const originalPositions = [[2, -1, 4], [2, 2, 5], [0, 2, 6], [5, -.5, 2]];
const elements = ['C', 'H', 'N', 'O'];
const currentCoordinates = page => page.evaluate(() => MoleculeVisualizer.App.getState().atoms.map(({ x, y, z }) => [x, y, z]));

function xyz(name, coordinates, symbols = elements) {
  return `${coordinates.length}\n${name}\n${coordinates.map((position, i) => [symbols[i], ...position].join(' ')).join('\n')}\n`;
}

function file(name, contents) {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(contents) };
}

async function openFile(page, data) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#btnOpen').click();
  await (await chooser).setFiles(data);
}

async function hasTitle(page, title) {
  await page.waitForFunction(name => MoleculeVisualizer.App.getState().metadata.title === name, title);
}

async function pickAtom(page, index, expected) {
  const canvas = page.locator('#viewer canvas');
  await canvas.scrollIntoViewIfNeeded();
  const position = await page.evaluate(number => {
    const renderer = MoleculeVisualizer.App.renderer();
    renderer.draw();
    const point = renderer.projectedAtoms.find(p => p.index === number + 1);
    return { x: point.x, y: point.y, width: renderer.canvas.clientWidth, height: renderer.canvas.clientHeight };
  }, index);
  assert.ok(position.x >= 0 && position.x < position.width && position.y >= 0 && position.y < position.height,
    'target atom is on screen: ' + JSON.stringify(position));
  await canvas.click({ position: { x: position.x, y: position.y } });
  const selected = await page.evaluate(() => {
    const state = MoleculeVisualizer.App.getState();
    return [...state.selectedAtomIds].map(id => state.atoms.findIndex(atom => atom.id === id));
  });
  assert.deepEqual(selected, expected);
}

async function exercisePointPicking(page) {
  await openFile(page, file('point-picking.xyz', xyz('Point picking', [[0,0,-.6],[.04,0,.6]], ['C','C'])));
  await hasTitle(page, 'Point picking');
  await openDetails(page, '#viewportTools');
  await page.locator('#btnViewXY').click();
  await page.locator('#viewportTools > summary').click();
  await page.locator('#styleSelect').selectOption('wire');
  await pickAtom(page, 0, [0]);
  await pickAtom(page, 1, [1]);
  await page.locator('#styleSelect').selectOption('stickball');
}

function assertPoint(actual, expected, tolerance = 1e-8) {
  assert.equal(actual.length, expected.length);
  assert.ok(Math.hypot(...actual.map((value, k) => value - expected[k])) < tolerance,
    `expected ${expected}, got ${actual}`);
}

function assertRigid(before, after) {
  const distance = (positions, i, j) => Math.hypot(...positions[i].map((x, k) => x - positions[j][k]));
  for (let i = 0; i < before.length; i++) {
    for (let j = 0; j < i; j++) {
      assert.ok(Math.abs(distance(before, i, j) - distance(after, i, j)) < 1e-8);
    }
  }
  const signedVolume = positions => {
    const [a, b, c] = positions.slice(1).map(position => position.map((x, k) => x - positions[0][k]));
    return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  };
  assert.ok(Math.abs(signedVolume(before) - signedVolume(after)) < 1e-8, 'the alignment must preserve handedness');
}

async function openAlignment(page) {
  await page.locator('#btnAlignStructure').click();
  await page.locator('#alignmentDialog[open]').waitFor();
}

async function closeAlignment(page) {
  const dialog = page.locator('#alignmentDialog');
  if (await dialog.evaluate(element => element.open)) {
    await dialog.locator('[data-close="alignmentDialog"]').click();
  }
}

async function exerciseAlignment(page) {
  await openFile(page, file('ordered-atoms.xyz', xyz('Ordered atoms', originalPositions)));
  await hasTitle(page, 'Ordered atoms');

  // Use a nonmonotonic pick order so the desired orientation can't be derived
  // from file order. Every operation is undone before the next selection.
  const order = [2, 0, 1];
  const operations = [
    { count: 1, button: '#alignOrigin', confirm(coordinates) {
      assertPoint(coordinates[order[0]], [0, 0, 0]);
    }},
    { count: 2, button: '#alignOnAxis', choose: ['#alignAxis', 'z'], confirm(coordinates) {
      assertPoint(coordinates[order[0]], [0, 0, 0]);
      const [x, y, z] = coordinates[order[1]];
      assert.ok(Math.hypot(x, y) < 1e-8 && z > 0);
    }},
    { count: 3, button: '#alignOnPlane', choose: ['#alignPlane', 'yz'], confirm(coordinates) {
      assertPoint(coordinates[order[0]], [0, 0, 0]);
      const [bx, by, bz] = coordinates[order[1]], [cx, , cz] = coordinates[order[2]];
      assert.ok(Math.hypot(bx, bz) < 1e-8 && by > 0);
      assert.ok(Math.abs(cx) < 1e-8 && cz > 0);
    }},
  ];
  for (const { count, button, choose, confirm } of operations) {
    await page.locator('#btnClearSel').click();
    await page.locator('#btnFit').click();
    await page.locator('#multiSelect').check();
    for (let i = 0; i < count; i++) await pickAtom(page, order[i], order.slice(0, i + 1));
    await openAlignment(page);
    if (choose) await page.locator(choose[0]).selectOption(choose[1]);
    await page.locator(button).click();
    await closeAlignment(page);
    const aligned = await currentCoordinates(page);
    confirm(aligned);
    assertRigid(originalPositions, aligned);
    await page.locator('#btnUndo').click();
    assert.deepEqual(await currentCoordinates(page), originalPositions);
  }
}

async function exerciseComparison(page) {
  const before = await currentCoordinates(page);
  const reference = originalPositions.map(([x, y, z]) => [x + 3, y - 1, z + .3]);
  const comparison = reference.map(([x, y, z]) => [7 - y, x - 3, z + 5]);
  await page.locator('#analysisToggle').click();
  await page.locator('#analysisSource').selectOption('pair');
  await page.locator('#analysisReferenceFile').setInputFiles(file('reference.xyz', xyz('Reference', reference)));
  await page.locator('#analysisMobileFile').setInputFiles(file('comparison.xyz', xyz('Comparison', comparison)));
  await page.locator('#analysisFit').click();
  const report = page.locator('#analysisMessage');
  await page.waitForFunction(() => document.getElementById('analysisMessage').textContent.includes('整列後 RMSD'));
  const summary = await report.textContent();
  const rmsd = label => Number(summary.match(new RegExp(label + '\\s+RMSD\\s*=\\s*([\\d.eE+-]+)'))?.[1]);
  assert.ok(rmsd('整列前') > 1, summary);
  assert.ok(rmsd('整列後') < 1e-7, summary);
  assert.deepEqual(await currentCoordinates(page), before);

  await page.locator('#analysisOverlay').click();
  const overlay = await page.evaluate(() => {
    const renderer = MoleculeVisualizer.App.renderer();
    return { preview: renderer.previewOnly, atoms: renderer.analysisOverlay?.atoms.map(a => [a.x, a.y, a.z]) };
  });
  assert.ok(overlay.preview);
  overlay.atoms.forEach((point, i) => assertPoint(point, reference[i]));
  assert.deepEqual(await currentCoordinates(page), before);
  await page.locator('#analysisRestore').click();
  assert.equal(await page.evaluate(() => MoleculeVisualizer.App.renderer().analysisOverlay), null);
  await page.locator('#analysisApplyAligned').click();
  (await currentCoordinates(page)).forEach((point, i) => assertPoint(point, reference[i]));
  await page.locator('#btnUndo').click();
  assert.deepEqual(await currentCoordinates(page), before);

  const permutation = [2, 0, 3, 1];
  const reordered = xyz('Reordered', permutation.map(index => comparison[index]), permutation.map(index => elements[index]));
  await page.locator('#analysisMobileFile').setInputFiles(file('reordered.xyz', reordered));
  await page.waitForFunction(() => document.getElementById('analysisMobileLabel').textContent === 'reordered.xyz');
  await page.locator('#analysisCorrespondence').selectOption('explicit');
  await page.locator('#analysisAtomOrder').fill('2 4 1 3');
  await page.locator('#analysisFit').click();
  await page.waitForFunction(() => document.getElementById('analysisMessage').textContent.includes('整列後 RMSD'));
  assert.match(await report.textContent(), /整列後 RMSD = 0\.00000/);
  assert.match(await report.textContent(), /指定した原子番号/);
  assert.deepEqual(await currentCoordinates(page), before);
  await page.locator('#analysisHide').click();
}

function orbitalCube() {
  const lines = ['Two synthetic orbital fields', 'Coordinates in bohr',
    '-2 -3 -3 -3', '9 .75 0 0', '9 0 .75 0', '9 0 0 .75',
    '8 0 0 0 0', '1 0 2 0 0', '2 5 7'];
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < 9; j++) {
      const x = i * .75 - 3, y = j * .75 - 3, values = [];
      for (let k = 0; k < 9; k++) {
        const z = k * .75 - 3, envelope = .3 * Math.exp(-(x * x + y * y + z * z) / 4);
        values.push((x * envelope).toExponential(8), (y * envelope).toExponential(8));
      }
      lines.push(values.join(' '));
    }
  }
  return lines.join('\n') + '\n';
}

async function waitForOrbitalMesh(page) {
  await page.waitForFunction(() => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.positive.length > 0 && mesh.negative.length > 0;
  });
}

async function exerciseOrbitalRequestReplacement(page, dialog, fields) {
  const iso=dialog.locator('#orbitalsIso');
  await page.evaluate(()=>{window.testOrbitalSurface.hold=true;});
  await iso.fill('0.02');
  await iso.dispatchEvent('change');
  await page.waitForFunction(()=>window.testOrbitalSurface.responses.length===1);
  await iso.fill('0');
  await iso.dispatchEvent('change');
  const status=dialog.locator('#orbitalsStatus');
  assert.match(await status.textContent(),/正の有限値/);
  await page.evaluate(()=>{
    const delayed=window.testOrbitalSurface;
    delayed.hold=false;
    delayed.responses.splice(0).forEach(respond=>respond());
  });
  assert.match(await status.textContent(),/正の有限値/,'a superseded worker reply must not replace the invalid-input message');
  assert.equal(await page.evaluate(()=>MoleculeVisualizer.OrbitalsUI.getMesh()),null);
  await fields.selectOption({index:0});
  await waitForOrbitalMesh(page);
}

async function exerciseOrbitals(page) {
  await openFile(page, file('two-orbitals.cube', orbitalCube()));
  const dialog = page.locator('#orbitalsDialog');
  await dialog.locator('#orbitalsField option').last().waitFor({ state: 'attached' });
  await waitForOrbitalMesh(page);
  await page.waitForFunction(() => document.querySelector('#fileInput').value === '');
  assert.match(await page.locator('#statusBadge').textContent(), /Two synthetic orbital fields/);
  assert.equal(await page.locator('#statusBadge').evaluate(badge => badge.classList.contains('error')), false);
  const fields = dialog.locator('#orbitalsField');
  assert.equal(await fields.locator('option').count(), 2);
  const labels = await fields.locator('option').allTextContents();
  assert.match(labels[0], /\b5\b/);
  assert.match(labels[1], /\b7\b/);
  const previousMesh = await page.evaluate(() => Array.from(MoleculeVisualizer.OrbitalsUI.getMesh().positive.slice(0, 9)));
  await fields.selectOption({ index: 1 });
  await page.waitForFunction(before => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.positive.length && mesh.negative.length &&
      JSON.stringify([...mesh.positive.slice(0, 9)]) !== JSON.stringify(before);
  }, previousMesh);
  await exerciseOrbitalRequestReplacement(page, dialog, fields);
  const initial = await currentCoordinates(page);
  assertPoint(initial[0], [0, 0, 0]);
  assertPoint(initial[1], [1.058354421806, 0, 0]);
  await dialog.locator('[data-close="orbitalsDialog"]').click();

  await page.locator('#btnClearSel').click();
  await pickAtom(page, 1, [1]);
  await openAlignment(page);
  await page.locator('#alignOrigin').click();
  await closeAlignment(page);
  assert.equal(await page.evaluate(() => MoleculeVisualizer.OrbitalsUI.isAttached(MoleculeVisualizer.App.getState())), false);
  await page.locator('#btnUndo').click();
  assert.deepEqual(await currentCoordinates(page), initial);
  await waitForOrbitalMesh(page);

  await page.locator('#btnOrbitals').click();
  await dialog.locator('#orbitalsFile').setInputFiles(path.join(__dirname, 'fixtures', 'orbitals', 'h2-sto3g.fchk'));
  await page.waitForFunction(() => MoleculeVisualizer.App.getState().metadata.sourceFile === 'h2-sto3g.fchk');
  await fields.locator('option[value="1"]').waitFor({ state: 'attached' });
  await fields.selectOption('1');
  await waitForOrbitalMesh(page);
  const fchk = await currentCoordinates(page);
  assertPoint(fchk[0], [0, 0, -.3704240476321]);
  assertPoint(fchk[1], [0, 0, .3704240476321]);
  const withSurface = await canvasImage(page);
  await dialog.locator('#orbitalsVisible').uncheck();
  assert.equal(await page.evaluate(() => MoleculeVisualizer.OrbitalsUI.getMesh()), null);
  assert.notEqual(await canvasImage(page), withSurface, 'turning off the surface must remove the drawn mesh');
  await dialog.locator('#orbitalsVisible').check();
  await waitForOrbitalMesh(page);
  await dialog.locator('[data-close="orbitalsDialog"]').click();

  await openFile(page, file('same-coordinates.xyz', xyz('Separate H2 structure', fchk, ['H', 'H'])));
  await hasTitle(page, 'Separate H2 structure');
  assert.equal(await page.evaluate(() => MoleculeVisualizer.OrbitalsUI.getMesh()), null);
  await page.locator('#btnUndo').click();
  await waitForOrbitalMesh(page);
}

const canvasImage = page => page.evaluate(() => {
  const renderer = MoleculeVisualizer.App.renderer();
  renderer.draw();
  return renderer.canvas.toDataURL();
});

async function exerciseCartoon(page) {
  await openFile(page, path.join(__dirname, 'fixtures', 'secondary-structure.pdb'));
  await hasTitle(page, 'SYNTHETIC HELIX, COIL AND STRAND');
  const counts = await page.evaluate(() => {
    const { Cartoon, App } = MoleculeVisualizer;
    return Cartoon.prepare(App.getState().atoms).residueCounts;
  });
  assert.deepEqual(counts, { helix: 3, sheet: 3, coil: 1 });
  await page.locator('#styleSelect').selectOption('stickball');
  await openDetails(page, '#viewportTools');
  const mode = page.locator('#cartoonMode');
  await mode.selectOption('off');
  const atomsOnly = await canvasImage(page);
  await mode.selectOption('overlay');
  assert.notEqual(await canvasImage(page), atomsOnly, 'overlay must change the actual canvas pixels');
  await mode.selectOption('backbone');
  assert.notEqual(await canvasImage(page), atomsOnly, 'backbone mode must change the actual canvas pixels');
  const visible = await page.evaluate(() => {
    const renderer = MoleculeVisualizer.App.renderer();
    const atoms = renderer.state.atoms, sphere = renderer.drawAtomSphere, drawn = new Set();
    renderer.drawAtomSphere = function (point) { drawn.add(point.atom.id); sphere.call(this, point); };
    try { renderer.draw(); }
    finally { renderer.drawAtomSphere = sphere; }
    return { firstCA: drawn.has(atoms[1].id), firstCB: drawn.has(atoms[4].id), count: renderer.projectedAtoms.length };
  });
  assert.equal(visible.firstCA, false);
  assert.equal(visible.firstCB, true);
  assert.equal(visible.count, 36);

  await page.locator('#btnViewXY').click();
  await page.locator('#viewportTools > summary').click();
  await page.locator('#btnClearSel').click();
  await pickAtom(page, 1, [1]);
  const before = await currentCoordinates(page);
  await page.locator('#toolMove').click();
  const canvas = page.locator('#viewer canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const point = await page.evaluate(() => {
    const renderer = MoleculeVisualizer.App.renderer();
    renderer.draw();
    const { x, y } = renderer.projectedAtoms.find(atom => atom.index === 2);
    return { x, y };
  });
  await page.mouse.move(box.x + point.x, box.y + point.y);
  await page.mouse.down();
  await page.mouse.move(box.x + point.x + 14, box.y + point.y + 8, { steps: 4 });
  await page.mouse.up();
  const moved = await currentCoordinates(page);
  assert.notDeepEqual(moved[1], before[1], 'a hidden Cα must remain draggable');
  assert.deepEqual(moved.filter((_, i) => i !== 1), before.filter((_, i) => i !== 1));
  await page.locator('#btnUndo').click();
  assert.deepEqual(await currentCoordinates(page), before);
}

async function main() {
  const executablePath = process.env.CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(()=>{
      const OriginalWorker=window.Worker;
      const delayed=window.testOrbitalSurface={hold:false,responses:[]};
      window.Worker=class extends OriginalWorker {
        constructor(url,options){super(url,options);this.isOrbital=String(url).includes('orbitals-worker.js');}
        set onmessage(callback){
          super.onmessage=event=>{
            if(this.isOrbital && delayed.hold && event.data?.result?.positive)delayed.responses.push(()=>callback(event));
            else callback(event);
          };
        }
      };
    });
    await page.goto(url);
    await page.locator('#viewer canvas').waitFor();

    await exercisePointPicking(page);
    await exerciseAlignment(page);
    await exerciseComparison(page);
    await exerciseOrbitals(page);
    await exerciseCartoon(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await openDetails(page, '#viewportTools');
    assert.ok(await page.locator('#cartoonMode').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator('#viewportTools > summary').click();
    await openAlignment(page);
    assert.ok(await page.locator('#alignmentDialog').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    await closeAlignment(page);
    assert.deepEqual(errors, []);
    console.log('Selected-atom alignment, pair RMSD, signed cube orbitals, protein ribbons and mobile controls passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
