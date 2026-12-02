const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { chromium } = require('playwright');
const { openDetails, openInspector } = require('./workspace-commands.cjs');

const origin = 'http://127.0.0.1:8765';
const url = origin + '/molecule-visualizer/';
const gaussian = join(__dirname, 'fixtures', 'visual-analysis-water.log');
const coordinates = [[0, 0, 0], [0, .757, .587], [0, -.757, .587]];
const inputAtoms = page => page.evaluate(() => MoleculeVisualizer.App.getState().atoms.map(
  ({ id, element, x, y, z }) => ({ id, element, position: [x, y, z] })));

async function openFromMainPicker(page, file) {
  const opening = page.waitForEvent('filechooser');
  await page.locator('#btnOpen').click();
  await (await opening).setFiles(file);
}

async function exerciseVibrations(page) {
  await openFromMainPicker(page, gaussian);
  await page.waitForFunction(() => !document.querySelector('#vibrationToggle').disabled);
  const original = await inputAtoms(page);
  assert.deepEqual(original.map(atom => atom.element), ['O', 'H', 'H']);
  assert.deepEqual(original.map(atom => atom.position), coordinates);
  await openInspector(page, 'coordinates');
  if (!await page.locator('#vibrationPanel').isVisible()) await page.locator('#vibrationToggle').click();
  await page.locator('#vibrationPanel').waitFor();
  const rows = page.locator('#vibrationRows tr');
  assert.equal(await rows.count(), 3);
  assert.deepEqual(await rows.locator('td:nth-child(2)').allTextContents(), ['120.00 i', '1595.00', '3650.00']);
  await rows.nth(1).click();
  assert.equal(await rows.nth(1).getAttribute('aria-selected'), 'true');

  await page.locator('#vibrationShowVectors').uncheck();
  await page.waitForFunction(() => MoleculeVisualizer.App.renderer().vibrationVectors === null);
  await page.locator('#vibrationShowVectors').check();
  await openDetails(page, '#vibrationPanel details:has(#vibrationVectorAtoms)');
  const firstArrow = page.locator('#vibrationVectorAtoms [data-mode-atom="0"]');
  await firstArrow.uncheck();
  await page.waitForFunction(() => {
    const { vectors } = MoleculeVisualizer.App.renderer().vibrationVectors || {};
    return vectors?.[0] === null && vectors[1]?.some(value => value !== 0);
  });
  await page.locator('#vibrationVectorsAll').click();
  assert.equal(await firstArrow.isChecked(), true);

  await page.locator('#vibrationPlay').click();
  await page.waitForFunction(() => {
    const { App } = MoleculeVisualizer;
    const engine = App.renderer();
    return engine.previewOnly && engine.state.atoms.some((atom, index) =>
      Math.abs(atom.z - App.getState().atoms[index].z) > .025);
  });
  assert.deepEqual(await inputAtoms(page), original, 'animation must not change the input coordinates');
  await page.locator('#vibrationPlay').click();
  await page.locator('#vibrationRestore').click();
  await page.waitForFunction(() => !MoleculeVisualizer.App.renderer().previewOnly);
  return original;
}

async function exerciseIR(page) {
  await page.locator('#irSpectrum').waitFor();
  const curve = page.locator('#irSpectrumCurve');
  const initialCurve = await curve.getAttribute('d');
  assert.match(initialCurve, /^M/);
  assert.match(await page.locator('#irSpectrumStatus').textContent(), /2本の実振動/);
  await page.locator('#irFwhm').fill('45');
  await page.locator('#irFwhm').press('Tab');
  await page.waitForFunction(first => document.querySelector('#irSpectrumCurve')?.getAttribute('d') !== first, initialCurve);
  for (const [selector, value] of [['#irAxisUnit', 'um'], ['#irAxisDirection', 'ascending'],
    ['#irHorizontalAxis', 'top'], ['#irVerticalAxis', 'right']]) {
    await page.locator(selector).selectOption(value);
  }
  await page.locator('#irAxisMin').fill('2');
  await page.locator('#irAxisMin').press('Tab');
  await page.locator('#irAxisMax').fill('8');
  await page.locator('#irAxisMax').press('Tab');
  const graph = page.locator('#irSpectrumGraph');
  const ticks = graph.locator('.mv-ir-ordinate-tick');
  const yPositions = () => ticks.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('y'))));
  const up = await yPositions();
  assert.ok(up[0] > up.at(-1), 'by default intensity increases upwards');
  await page.locator('#irVerticalDirection').selectOption('down');
  const down = await yPositions();
  assert.ok(down[0] < down.at(-1), 'reversing the ordinate moves zero to the top');
  await page.locator('#irIntensityScale').selectOption('percent');
  assert.deepEqual(await ticks.allTextContents(), ['0','25','50','75','100']);
  await page.locator('#irIntensityScale').selectOption('density');
  assert.match(await graph.textContent(), /km\/mol \/ cm⁻¹/);
  const expectedDensity = 44 * Math.sqrt(4 * Math.LN2 / Math.PI) / 45;
  assert.ok(Math.abs(Number(await ticks.last().textContent()) - expectedDensity) < 5e-5);
  const settings = await graph.evaluate(graph => ({ ...graph.dataset }));
  for (const [property, value] of Object.entries({ unit: 'um', direction: 'ascending', horizontalAxis: 'top', verticalAxis: 'right',
    verticalDirection: 'down', intensityScale: 'density' })) {
    assert.equal(settings[property], value);
  }
  assert.equal(await page.locator('#irSpectrumPlot').isVisible(), true);
  assert.match(await curve.getAttribute('d'), /^M/);
  assert.match(await page.locator('#irSpectrumStatus').textContent(), /2本の実振動/);
}

async function exercisePolarizability(page, original) {
  await page.locator('#btnPolarizability').click();
  await page.locator('#polarizabilityDialog[open]').waitFor();
  assert.equal(await page.locator('#polarizabilityEntry option').count(), 1,
    'the tensor should already be available from the same main-picker import');
  const matrix = await page.locator('#polarizabilityTable tr').evaluateAll(rows => rows.map(row =>
    [...row.cells].slice(-3).map(cell => Number(cell.textContent))));
  assert.deepEqual(matrix, [[11, 1, -2], [1, 13, 3], [-2, 3, 17]]);
  const axes = await page.locator('#polarizabilityAxes tr').evaluateAll(rows => rows.map(row =>
    Number(row.cells[1].textContent)).sort((a, b) => a - b));
  const eigenvalues = [9.260253, 12.908291, 18.831456];
  assert.equal(axes.length, 3);
  axes.forEach((value, index) => assert.ok(Math.abs(value - eigenvalues[index]) < .001, String(value)));
  await page.locator('#polarizabilityVisible').check();
  await page.waitForFunction(() => MoleculeVisualizer.App.renderer().projectedPolarizabilityAxes?.length === 3);
  await page.locator('#polarizabilityVisible').uncheck();
  await page.waitForFunction(() => !MoleculeVisualizer.App.renderer().projectedPolarizabilityAxes?.length);
  await page.locator('[data-close="polarizabilityDialog"]').click();
  assert.equal(await page.locator('#vibrationPanel').isVisible(), true);
  assert.equal(await page.locator('#vibrationRows tr').nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#irAxisUnit').inputValue(), 'um');
  assert.deepEqual(await inputAtoms(page), original);
}

function potentialCube() {
  const count = 17, step = .5, start = -4;
  const atoms = coordinates.map((position, index) => `${index === 0 ? 8 : 1} 0 ${position.join(' ')}`);
  const values = Array.from({ length: count }, (_, i) => Array(count * count).fill(start + i * step).join(' '));
  // Negative axis sizes declare Å. Scalar values follow V(x,y,z)=x for analytic interpolation checks.
  const source = ['Synthetic ESP grid for water', 'Scalar potential proportional to Cartesian x',
    `3 ${start} ${start} ${start}`, `-${count} ${step} 0 0`, `-${count} 0 ${step} 0`, `-${count} 0 0 ${step}`,
    ...atoms, ...values].join('\n') + '\n';
  return { name: 'visual-analysis-esp.cube', mimeType: 'text/plain', buffer: Buffer.from(source) };
}

async function waitForSurface(page, type) {
  await page.waitForFunction(mode => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.mode === mode && mesh.bounds && mesh.positive.length > 0;
  }, type);
  return page.evaluate(() => MoleculeVisualizer.OrbitalsUI.getMesh().bounds);
}

async function exerciseSurfaces(page, original) {
  await page.locator('#btnOrbitals').click();
  await page.locator('#orbitalsDialog[open]').waitFor();
  await page.locator('#orbitalsMode').selectOption('vdw');
  const vdw = await waitForSurface(page, 'vdw');
  await page.locator('#orbitalsMode').selectOption('sas');
  const sas = await waitForSurface(page, 'sas');
  assert.ok(sas.max[0] > vdw.max[0] + 1, JSON.stringify({ vdw, sas }));
  await page.locator('#orbitalsProbe').fill('0.8');
  await page.locator('#orbitalsProbe').press('Tab');
  await page.waitForFunction(() => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.mode === 'sas' && mesh.probe === .8;
  });
  const smallerProbe = await waitForSurface(page, 'sas');
  assert.ok(smallerProbe.max[0] < sas.max[0] - .4, JSON.stringify({ sas, smallerProbe }));
  assert.deepEqual(await inputAtoms(page), original, 'generating a molecular surface must not modify the underlying structure');

  await page.locator('#orbitalsFile').setInputFiles(potentialCube());
  await page.waitForFunction(() => !document.querySelector('#orbitalsField').disabled);
  await page.locator('#orbitalsMode').selectOption('vdw');
  await page.locator('#orbitalsColor').selectOption('esp');
  await page.waitForFunction(() => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.mode === 'vdw' && mesh.potential?.length;
  });
  const proof = await page.evaluate(() => {
    const { positive, potential, potentialRange } = MoleculeVisualizer.OrbitalsUI.getMesh();
    let error = 0;
    for (let face = 0; face < potential.length; face++) {
      const offset = 9 * face;
      const x = (positive[offset] + positive[offset+3] + positive[offset+6]) / 3;
      error = Math.max(error, Math.abs(potential[face] - x));
    }
    return { faces: positive.length / 9, sampled: potential.length, error, potentialRange };
  });
  assert.equal(proof.faces, proof.sampled);
  assert.ok(Number.isFinite(proof.error) && proof.error < 1e-4 && proof.potentialRange > 0, JSON.stringify(proof));
  assert.equal(await page.locator('#orbitalsColorLegend').isVisible(), true);

  await page.locator('#orbitalsMode').selectOption('iso');
  await page.locator('#orbitalsPolarity').selectOption('positive');
  await page.waitForFunction(() => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.positive.length > 0 && mesh?.negative.length === 0 && !mesh.potential;
  });
  await page.locator('#orbitalsPolarity').selectOption('negative');
  await page.waitForFunction(() => {
    const mesh = MoleculeVisualizer.OrbitalsUI.getMesh();
    return mesh?.positive.length === 0 && mesh?.negative.length > 0 && !mesh.potential;
  });
}

async function exercisePartialGaussian(page) {
  await page.locator('[data-close="orbitalsDialog"]').click();
  const original = await readFile(gaussian, 'utf8');
  const truncated = original.replace(/^    3   1 {6}0\.00.*\n/m, '');
  assert.notEqual(truncated, original);
  await openFromMainPicker(page, {name:'partial.log',mimeType:'text/plain',buffer:Buffer.from(truncated)});
  await page.locator('#polarizabilityDialog[open]').waitFor();
  assert.equal(await page.locator('#vibrationToggle').isDisabled(), true);
  assert.match(await page.locator('#polarizabilityStatus').textContent(), /振動解析/);
  assert.equal(await page.locator('#polarizabilityTable tr').count(), 3);
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [], submissions = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.method() === 'POST') submissions.push(request.url()); });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(url);
    const original = await exerciseVibrations(page);
    await exerciseIR(page);
    await exercisePolarizability(page, original);
    console.log('Main-picker Gaussian import, atom-by-atom arrows, vibration playback, IR axes and polarizability context passed.');
    await exerciseSurfaces(page, original);
    console.log('Molecular vdW and SAS surfaces, analytic ESP mapping and sign-selective isosurfaces passed.');
    await exercisePartialGaussian(page);
    console.log('A truncated mode table leaves Gaussian polarizability available with an import warning.');
    assert.deepEqual(submissions, [], 'visual analysis must not transmit the imported molecule');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
