// Runs the packaged editors and a local RDKit bridge. No preview server is needed.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { startupToken } = require('./native-bridge-test.cjs');
const { clickWorkspaceCommand, openCalculationPane } = require('./workspace-commands.cjs');

const root = path.resolve(__dirname, '..');
const origin = 'http://127.0.0.1:8797';
const reaction = '[CH3:1][OH:2]>>[CH2:1]=[O:2]';
const lactate = '[13CH3:7][C@H:8](O)C(=O)[O-]';

async function operation(page, button) {
  await page.click(button);
  await page.waitForFunction(() => !document.querySelector('#chemEditorChoice').disabled,
    null, { timeout: 90_000 });
  const status = page.locator('#chemMessage');
  assert.equal(await status.evaluate(el => el.classList.contains('error')), false, await status.textContent());
}

async function draw(page, notation) {
  await page.fill('#smilesText', notation);
  await operation(page, '#chemReadSmiles');
}

async function swap(page, editor) {
  await operation(page, '#chemEditorSwap');
  assert.equal(await page.inputValue('#chemEditorChoice'), editor);
}

async function readNotation(page) {
  await page.fill('#smilesText', '');
  await operation(page, '#chemSmiles');
  return page.inputValue('#smilesText');
}

async function interchange(page) {
  const methane = '[H]C([H])([H])[H]';
  await draw(page, methane);
  await swap(page, 'reshiki');
  assert.equal(await readNotation(page), methane, 'keep explicitly drawn hydrogen atoms');

  await draw(page, '[CH3:1001][CH2:1002]O');
  await swap(page, 'ketcher');
  const mapped = await readNotation(page);
  assert.match(mapped, /\[CH3:1001\]/);
  assert.match(mapped, /\[CH2:1002\]/);

  await draw(page, 'c1cc[nH]c1');
  await swap(page, 'reshiki');
  assert.match(await readNotation(page), /\[nH\]/, 'retain the pyrrole N–H bond');
  await swap(page, 'ketcher');

  await draw(page, reaction);
  await swap(page, 'reshiki');
  assert.equal(await readNotation(page), reaction);
  const withAgent = 'CCO>O>CC=O';
  await draw(page, withAgent);
  assert.equal(await readNotation(page), withAgent, 'retain the reagent field of reaction SMILES');

  // Edit the reaction in ReShiki so the return trip cannot reuse a stale Ketcher document.
  const reversed = reaction.split('>>').reverse().join('>>');
  await draw(page, reversed);
  assert.equal(await readNotation(page), reversed);
  const pending = page.waitForEvent('download');
  await page.click('#chemSaveSmiles');
  const file = await pending;
  assert.equal((await readFile(await file.path(), 'utf8')).trim(), reversed);
  await swap(page, 'ketcher');
  assert.equal(await readNotation(page), reversed);
  await draw(page, lactate);
  await swap(page, 'reshiki');
}

async function generate(page, token) {
  assert.equal(await page.inputValue('#chem3DMethod'), 'browser');
  await page.selectOption('#chem3DMethod', 'rdkit');
  await page.fill('#smilesText', 'CO'); // The drawing and the SMILES field are independent.
  await page.fill('#chem3DCount', '3');
  await page.click('#chemTo3D');
  await page.waitForFunction(() => !document.querySelector('#chemDialog').open ||
    document.querySelector('#chemMessage').classList.contains('error'), null, { timeout: 90_000 });
  assert.equal(await page.isVisible('#chemDialog'), false, await page.textContent('#chemMessage'));
  const project = await page.evaluate(() => {
    const { IO, App } = MoleculeVisualizer;
    return IO.stateToProjectText(App.getState());
  });
  assert.ok(!project.includes(token));
  const { atoms, bonds, metadata } = JSON.parse(project);
  assert.equal(metadata.sourceFormat, 'reshiki');
  const result = metadata.generation3D;
  assert.equal(result.method, 'ETKDGv3');
  assert.equal(result.forceField, 'MMFF94s');
  assert.equal(result.requested, 3);
  assert.ok(result.embedded >= 1 && result.embedded <= 3);
  assert.ok(result.selectedConverged && Number.isFinite(result.energyKcalMol));
  assert.equal(atoms.length, 11);
  assert.equal(bonds.length, 10);
  assert.equal(atoms.reduce((sum, atom) => sum + atom.charge, 0), -1);
  assert.equal(atoms.find(a => a.mol?.map === 7).mol.props.MASS, '13');
  assert.equal(atoms.find(a => a.mol?.map === 8).element, 'C');
  assert.ok(atoms.every(a => [a.x, a.y, a.z].every(Number.isFinite)));
  assert.ok(atoms.some(a => Math.abs(a.z - atoms[0].z) > .1));
}

(async () => {
  const service = spawn(process.env.PYTHON || 'python', [path.join(root, 'local-engine/bridge.py'),
    '--engine', 'rdkit', '--port', new URL(origin).port, '--site-dir', root, '--no-history'],
  { env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' } });
  let browser;
  try {
    const token = await startupToken(service);
    browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() === 'POST' && url.pathname === '/api/drawings/3d') requests.push(request.postDataJSON());
      return route.continue();
    });
    await page.goto(origin);
    await page.click('#btnExternalEngine');
    await openCalculationPane(page, 'connection');
    await page.fill('#engineURL', origin);
    await page.fill('#engineToken', token);
    await page.click('#engineConnect');
    await page.waitForFunction(() => !!MoleculeVisualizer.EngineUI.getConnection());
    await page.click('#engineClose');
    await clickWorkspaceCommand(page, '#btnKetcher');
    await interchange(page);
    assert.equal(requests.length, 0, 'switching editors must not start a local 3D calculation');
    await generate(page, token);
    assert.equal(requests.length, 1);
    assert.match(requests[0].mol, /V[23]000/);
    assert.equal(requests[0].conformers, 3);
    assert.deepEqual(errors, []);
    console.log('Ketcher and ReShiki reaction interchange and local RDKit 3D generation passed');
  } finally {
    await browser?.close();
    service.kill('SIGINT');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
