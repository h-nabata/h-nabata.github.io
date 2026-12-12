const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { clickWorkspaceCommand } = require('./workspace-commands.cjs');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const origin = new URL(url).origin;
const mappedLactate = '[13CH3:7][C@H:8](O)C(=O)[O-]';

async function generate(browser, editor, smiles) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = new URL(route.request().url());
    requests.push(request.pathname);
    return request.origin === origin ? route.continue() : route.abort();
  });
  try {
    await page.goto(url);
    await clickWorkspaceCommand(page, '#btnKetcher');
    if (editor === 'reshiki') {
      await page.locator('#chemEditorChoice').selectOption('reshiki');
      await page.waitForFunction(() => {
        const choice = document.querySelector('#chemEditorChoice');
        return choice.value === 'reshiki' && !choice.disabled;
      }, null, { timeout: 45_000 });
    }
    await page.locator('#smilesText').fill(smiles);
    const fromSmiles = editor === 'smiles';
    if (!fromSmiles) {
      await page.locator('#chemReadSmiles').click();
      await page.waitForFunction(() => document.querySelector('#chemMessage').textContent.includes('SMILESを描画'));
    }
    await page.locator(fromSmiles ? '#chemSmilesTo3D' : '#chemTo3D').click();
    await page.waitForFunction(() => {
      const dialog = document.querySelector('#chemDialog');
      return !dialog.open || document.querySelector('#chemMessage').classList.contains('error');
    }, null, { timeout: 130_000 });
    assert.equal(await page.locator('#chemDialog').evaluate(dialog => dialog.open), false,
      await page.locator('#chemMessage').textContent());

    const state = await page.evaluate(() => {
      const model = MoleculeVisualizer.App.getState();
      return {
        atoms: model.atoms.map(({ id, element, x, y, z, charge, mol }) =>
          ({ id, element, position: [x, y, z], charge, isotope: mol?.props?.MASS, radical: mol?.props?.RAD, map: mol?.map })),
        bonds: model.bonds.map(({ atom1, atom2 }) => [atom1, atom2]),
        sourceFormat: model.metadata.sourceFormat
      };
    });
    assert.equal(state.sourceFormat, editor);
    assert.ok(state.atoms.every(atom => atom.position.every(Number.isFinite)));
    assert.ok(requests.some(path => path.endsWith('/chem-worker.js')));
    assert.ok(!requests.some(path => path.startsWith('/api/')), '3D generation must work without a local engine');
    assert.deepEqual(errors, []);
    return state;
  } finally {
    await page.close();
  }
}

function checkLactate(state) {
  assert.equal(state.atoms.length, 11);
  assert.equal(state.bonds.length, 10);
  assert.equal(state.atoms.filter(atom => atom.element === 'H').length, 5);
  assert.equal(state.atoms.reduce((sum, atom) => sum + atom.charge, 0), -1);
  assert.deepEqual(state.atoms.filter(atom => atom.map).map(atom => atom.map).sort((a, b) => a - b), [7, 8]);

  const carbon13 = state.atoms.find(atom => atom.map === 7);
  const stereocenter = state.atoms.find(atom => atom.map === 8);
  assert.equal(carbon13.isotope, '13');
  const neighboringIds = state.bonds.filter(bond => bond.includes(stereocenter.id))
    .map(bond => bond.find(id => id !== stereocenter.id));
  const neighbors = state.atoms.filter(atom => neighboringIds.includes(atom.id));
  assert.equal(neighbors.length, 4);
  // Use a fixed ligand order to compare the coordinates with the input configuration.
  const positions = [
    neighbors.find(atom => atom.element === 'O'),
    carbon13,
    neighbors.find(atom => atom.element === 'C' && atom.id !== carbon13.id),
    neighbors.find(atom => atom.element === 'H')
  ].map(atom => atom.position);
  const vectors = positions.slice(0, 3).map(position => position.map((coordinate, i) => coordinate - positions[3][i]));
  const [u, v, w] = vectors;
  const determinant = u[0] * (v[1] * w[2] - v[2] * w[1])
    - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
  assert.ok(determinant < -0.1, 'Force-field coordinates must be nonplanar and retain the input stereocenter');
}

function checkPyridine(state) {
  const counts = {};
  for (const { element, radical } of state.atoms) {
    counts[element] = (counts[element] ?? 0) + 1;
    assert.equal(Number(radical ?? 0), 0, 'pyridine must remain closed-shell');
  }
  assert.deepEqual(counts, { C: 5, H: 5, N: 1 });
  assert.equal(state.bonds.length, 11);
}

function checkSulfonicAcid(state) {
  const elements = {};
  for (const {element, charge} of state.atoms) {
    elements[element] = (elements[element] ?? 0) + 1;
    assert.equal(charge, 0, 'neutral ethanesulfonic acid should retain its formal charges');
  }
  assert.deepEqual(elements, {C: 2, S: 1, O: 3, H: 6});
  const symbols = new Map(state.atoms.map(atom => [atom.id,atom.element]));
  assert.equal(state.bonds.filter(bond => bond.map(id=>symbols.get(id)).sort().join('')==='HO').length, 1);
}

async function checkSingleSMILESEntry(page) {
  const project = () => page.evaluate(() => MoleculeVisualizer.IO.stateToProjectText(MoleculeVisualizer.App.getState()));
  const before = await project();
  for (const [input, expected] of [['CCO>>CC=O','分子を単独のSMILES'], ['CCO\nCC=O','SMILESを1行だけ'], ['CCO C#N','空白'], ['C(C','丸括弧'], ['C=','結合先']]) {
    await page.locator('#smilesText').fill(input);
    await page.locator('#chemSmilesTo3D').click();
    await page.waitForFunction(() => !document.querySelector('#chemDialog').open || document.querySelector('#chemMessage').classList.contains('error'));
    assert.equal(await page.locator('#chemDialog').evaluate(dialog => dialog.open), true);
    const message = await page.locator('#chemMessage').textContent();
    assert.ok(message.includes(expected), message);
    assert.equal(await project(), before);
  }
  await page.locator('#smilesText').fill('CCO.O');
  await page.locator('#chemSmilesTo3D').click();
  await page.waitForFunction(() => !document.querySelector('#chemDialog').open || document.querySelector('#chemMessage').classList.contains('error'));
  assert.equal(await page.locator('#chemDialog').evaluate(dialog => dialog.open), false, await page.locator('#chemMessage').textContent());
  assert.equal(await page.evaluate(() => MoleculeVisualizer.App.getState().atoms.length), 12);
  await clickWorkspaceCommand(page, '#btnKetcher');
}

async function rejectAlteredBondOrder(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  try {
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(url);
    // Hold the first editor-ready notification until after invalid SMILES has
    // been reported. The delayed notification must not erase the newer error.
    await page.evaluate(() => {
      const editors = MoleculeVisualizer.DrawingEditors, get = editors.get;
      const ready = new Promise(resolve => { window.releaseEditorReady = resolve; });
      editors.get = function(kind) { editors.get = get; return ready.then(() => get(kind)); };
    });
    await clickWorkspaceCommand(page, '#btnKetcher');
    // Cancelling during editor startup must immediately unlock direct SMILES
    // generation. The delayed export cannot reset or overwrite the new result.
    await page.evaluate(() => {
      const editors = MoleculeVisualizer.DrawingEditors, get = editors.get;
      editors.get = () => new Promise(resolve => {
        editors.get = get;
        window.releaseDelayedExport = () => resolve({
          inspect: () => { throw Error('The cancelled export must not start'); }
        });
      });
    });
    await page.click('#chemTo3D');
    await page.click('#chemCancel');
    assert.equal(await page.isEnabled('#chemSmilesTo3D'), true);
    assert.match(await page.textContent('#chemMessage'), /中止/);
    await page.locator('#smilesText').fill('CCO>>CC=O');
    await page.locator('#chemSmilesTo3D').click();
    await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
    await page.evaluate(async () => {
      window.releaseDelayedExport();
      window.releaseEditorReady();
      await MoleculeVisualizer.DrawingEditors.get('ketcher');
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    assert.match(await page.locator('#chemMessage').textContent(), /分子を単独のSMILES/);
    await checkSingleSMILESEntry(page);
    await page.locator('#smilesText').fill('C=C');
    await page.locator('#chemReadSmiles').click();
    await page.waitForFunction(() => document.querySelector('#chemMessage').textContent.includes('SMILESを描画'));
    const { wrongProduct, before } = await page.evaluate(async () => {
      const { DrawingEditors, IO, App } = MoleculeVisualizer;
      const editor = await DrawingEditors.get('ketcher');
      const drawing = IO.parseMolToState(await editor.save('mol'));
      drawing.bonds[0].order = 1;
      return { wrongProduct: IO.stateToMolText(drawing, 'V2000'), before: IO.stateToProjectText(App.getState()) };
    });
    await page.evaluate(() => MoleculeVisualizer.DrawingGeneration.releaseIdleWorker());
    await page.route(/\/chem-worker\.js\?/, route => route.fulfill({
      contentType: 'application/javascript',
      body: `self.onmessage = ({data}) => self.postMessage({id:data.id, result: ${JSON.stringify(wrongProduct)}});`
    }));
    await page.locator('#chemTo3D').click();
    await page.waitForFunction(() => !document.querySelector('#chemDialog').open || document.querySelector('#chemMessage').classList.contains('error'));
    assert.equal(await page.locator('#chemDialog').evaluate(dialog => dialog.open), true);
    assert.match(await page.locator('#chemMessage').textContent(), /元の原子や結合を確認できない/);
    assert.equal(await page.evaluate(() => MoleculeVisualizer.IO.stateToProjectText(MoleculeVisualizer.App.getState())), before);
  } finally {
    await page.close();
  }
}

async function reuseCoordinates(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  let workers = 0;
  page.on('worker', worker => { if (worker.url().includes('/chem-worker.js')) workers++; });
  try {
    await page.goto(url);
    async function fromSmiles(text, reuse) {
      await clickWorkspaceCommand(page, '#btnKetcher');
      await page.fill('#smilesText', text);
      await page.locator('#chem3DReuse').setChecked(reuse);
      await page.click('#chemSmilesTo3D');
      await page.waitForFunction(() => !document.querySelector('#chemDialog').open ||
        document.querySelector('#chemMessage').classList.contains('error'));
      assert.equal(await page.locator('#chemDialog').evaluate(e => e.open), false,
        await page.textContent('#chemMessage'));
      return page.evaluate(() => {
        const { atoms, metadata } = MoleculeVisualizer.App.getState();
        return { xyz: atoms.map(a => [a.x, a.y, a.z]), ...metadata.generation3D };
      });
    }
    const first = await fromSmiles('CCO', true);
    assert.equal(first.forceField, 'MMFF94');
    assert.equal(first.xyz.length, 9);
    const same = await fromSmiles('CCO', true);
    assert.equal(same.reused, true);
    assert.deepEqual(same.xyz, first.xyz);
    const changed = await fromSmiles('COC', true);
    assert.ok(!changed.reused, 'same formula but a different structure');
    assert.ok(!(await fromSmiles('CCO', false)).reused, 'explicit regeneration bypasses cache');
    assert.equal(workers, 1, 'warm WASM instance shared between conversions');
  } finally {
    await page.close();
  }
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.DRAWING_CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });
  try {
    for (const editor of ['ketcher', 'reshiki', 'smiles']) {
      checkLactate(await generate(browser, editor, mappedLactate));
    }
    checkPyridine(await generate(browser, 'ketcher', 'c1ccncc1'));
    for (const editor of ['ketcher', 'reshiki']) {
      checkSulfonicAcid(await generate(browser, editor, 'CCS(=O)(=O)O'));
    }
    await rejectAlteredBondOrder(browser);
    await reuseCoordinates(browser);
    console.log('Local 3D generation preserves isotope, charge, atom maps and tetrahedral configuration from both editors and direct SMILES.');
    console.log('Ketcher pyridine 3D generation produces closed-shell C5H5N.');
    console.log('Both editors generate neutral ethanesulfonic acid C2H6O3S with its O–H bond.');
    console.log('Direct 3D generation accepts a single disconnected SMILES entry and rejects reactions or multiple entries.');
    console.log('A generated bond-order mismatch leaves the previous 3D model intact.');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
