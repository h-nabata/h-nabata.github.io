const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const { clickWorkspaceCommand } = require('./workspace-commands.cjs');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const origin = new URL(url).origin;
const modelTitle = 'Embedded editor preserves this 3D structure';
const xyz = `3\n${modelTitle}\nO 4 3 2\nH 4.9 3.1 2.2\nH 3.8 3.9 2.2\n`;
const lactate = '[13CH3][C@H](O)C(=O)[O-]';
const mappedLactate = '[13CH3:7][C@H:8](O)C(=O)[O-]';
const mappedReaction = '[CH3:1][Br:2].[OH-:3]>>[CH3:1][OH:3].[Br-:2]';
const embeddedAsset = /\/vendor\/reshiki(?:\/|-)/;

function fixture(name, data) {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(data) };
}

async function modelState(page) {
  return page.evaluate(() => ({
    data: MoleculeVisualizer.IO.stateToProjectText(MoleculeVisualizer.App.getState()),
    draft: document.querySelector('#dataText').value
  }));
}

function waitForMessage(page, text) {
  return page.waitForFunction(text => {
    const status = document.querySelector('#chemMessage');
    return status.textContent.includes(text) && !status.classList.contains('error');
  }, text, { timeout: 45_000 });
}

async function readSmiles(page) {
  const input = page.locator('#smilesText');
  await input.fill('');
  await page.locator('#chemSmiles').click();
  await page.waitForFunction(() => document.querySelector('#smilesText').value.trim(), null, { timeout: 45_000 });
  return input.inputValue();
}

async function drawSmiles(page, smiles) {
  await page.locator('#smilesText').fill(smiles);
  await page.locator('#chemReadSmiles').click();
  await waitForMessage(page, 'SMILESを描画');
  return readSmiles(page);
}

async function chooseEditor(page, editor) {
  const choice = page.locator('#chemEditorChoice');
  if (await choice.inputValue() !== editor) {
    const expected = editor === 'reshiki' ? 'ReShikiに切り替えました。' : 'Ketcherに切り替えました。';
    await choice.selectOption(editor);
    await page.waitForFunction(text => {
      const status = document.querySelector('#chemMessage');
      return status.textContent.includes(text) || status.classList.contains('error');
    }, expected, { timeout: 45_000 });
    const result = await page.locator('#chemMessage').textContent();
    assert.ok(result.includes(expected), result);
  }
  await page.locator(editor === 'reshiki' ? '#reshikiEditorHost iframe' : '#ketcherFrame').waitFor();
  await page.waitForFunction(() => !document.querySelector('#chemEditorChoice').disabled, null, { timeout: 45_000 });
  assert.equal(await choice.inputValue(), editor);
}

async function download(page, selector, extension) {
  const pending = page.waitForEvent('download', { timeout: 45_000 });
  await page.locator(selector).click();
  const file = await pending;
  assert.ok(file.suggestedFilename().toLowerCase().endsWith('.' + extension));
  return readFile(await file.path());
}

async function nativeRoundtrip(page, extension) {
  const before = await readSmiles(page);
  const saved = await download(page, '#chemSaveNative', extension);
  const doc = JSON.parse(saved.toString());
  assert.ok(extension === 'ket' ? doc.root.nodes.length : doc.atoms.length);
  await drawSmiles(page, 'C#N');
  const input = page.locator('#chemOpenCdxml');
  await input.setInputFiles(fixture('drawing.' + extension, saved));
  await waitForMessage(page, extension.toUpperCase() + 'を2D描画に読み込みました');
  assert.equal(await readSmiles(page), before);
  await input.setInputFiles(fixture('broken.' + extension, '{}'));
  await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
  assert.equal(await readSmiles(page), before, 'a failed import preserves the current drawing');
}

async function molecularEvidence(page) {
  const mol = await download(page, '#chemSaveMol', 'mol');
  return page.evaluate(data => {
    const { atoms, bonds } = MoleculeVisualizer.IO.parseMolToState(data);
    const mappings = atoms.filter(atom => atom.mol?.map).map(atom => ({
      element: atom.element, map: atom.mol.map, mass: Number(atom.mol.props?.MASS || 0)
    })).sort((a, b) => a.map - b.map);
    return {
      atoms: atoms.length, bonds: bonds.length, mappings,
      charges: atoms.filter(atom => atom.charge).map(atom => [atom.element, atom.charge]).sort()
    };
  }, mol.toString());
}

async function startupFailure(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  try {
    await page.route('**/*', route => {
      const address = new URL(route.request().url());
      return address.origin === origin && !address.pathname.endsWith('/vendor/reshiki/src/embed.js')
        ? route.continue()
        : route.abort();
    });
    await page.goto(url);
    await clickWorkspaceCommand(page, '#btnKetcher');
    await page.waitForFunction(() => document.querySelector('#ketcherFrame').contentWindow.ketcher, null, { timeout: 90_000 });
    assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
    await page.locator('#chemEditorChoice').selectOption('reshiki');
    await page.waitForFunction(() => {
      const choice = document.querySelector('#chemEditorChoice');
      return choice.value === 'ketcher' && document.querySelector('#chemMessage').classList.contains('error');
    }, null, { timeout: 45_000 });
    await page.locator('#ketcherFrame').waitFor();
    assert.equal(await readSmiles(page), 'CCO', 'startup failure must restore the previous editor and its drawing');
  } finally {
    await page.close();
  }
}

async function simpleReaction(page) {
  const inKetcher = await drawSmiles(page, mappedReaction);
  assert.match(inKetcher, />>/);
  await chooseEditor(page, 'reshiki');
  const reactionData = await page.evaluate(async () => {
    const editor = await MoleculeVisualizer.DrawingEditors.get('reshiki');
    return editor.save('rxn');
  });
  assert.match(reactionData, /^\$RXN V3000\b/);
  assert.match(reactionData, /^M  V30 COUNTS 2 2(?: 0)?$/m);
  for (const role of ['REACTANT', 'PRODUCT']) {
    const molecules = reactionData.split(`M  V30 BEGIN ${role}\n`)[1].split(`M  V30 END ${role}`)[0];
    const maps = [...molecules.matchAll(/^M  V30 \d+ (?:C|Br|O) \S+ \S+ \S+ (\d+)\b/gm)].map(match => Number(match[1]));
    assert.deepEqual(maps.sort((a, b) => a - b), [1, 2, 3]);
    assert.match(molecules, /CHG=-1/);
  }
  await chooseEditor(page, 'ketcher');
  assert.equal(await readSmiles(page), inKetcher, 'RXN must preserve sides, atom maps and charges');
}

function nativeSnapshot(page, engine) {
  return page.evaluate(async engine => (await MoleculeVisualizer.DrawingEditors.get(engine)).snapshot(), engine);
}

async function addKetcherText(page, text) {
  await page.evaluate(async text => {
    const ketcher = document.querySelector('#ketcherFrame').contentWindow.ketcher;
    const source = JSON.parse(await ketcher.getKet());
    source.root.nodes.push({
      type: 'text', boundingBox: { x: 12, y: -8, width: 3.5, height: .5 },
      paragraphs: [{ parts: [{ text, font: { size: 18 } }] }]
    });
    await ketcher.setMolecule(JSON.stringify(source));
  }, text);
}

async function annotationTransfer(page) {
  assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
  const original = 'Proof annotation α';
  await addKetcherText(page, original);
  await chooseEditor(page, 'reshiki');
  const received = JSON.parse(await nativeSnapshot(page, 'reshiki'));
  assert.deepEqual(received.annotations.map(label => label.text), [original]);
  assert.equal(await readSmiles(page), 'CCO');

  const edited = 'ReShiki edit β';
  received.annotations[0].text = edited;
  await page.evaluate(async content => {
    const editor = await MoleculeVisualizer.DrawingEditors.get('reshiki');
    await editor.restore(content);
  }, JSON.stringify(received));
  await chooseEditor(page, 'ketcher');
  assert.match(await nativeSnapshot(page, 'ketcher'), /ReShiki edit β/);
  assert.equal(await readSmiles(page), 'CCO');
}

async function guardedTransfer(page) {
  await drawSmiles(page, mappedLactate);
  await addKetcherText(page, 'Keep this annotation');
  const source = await nativeSnapshot(page, 'ketcher');
  const target = await nativeSnapshot(page, 'reshiki');
  assert.match(source, /Keep this annotation/);
  await page.locator('#chemEditorChoice').selectOption('reshiki');
  await page.waitForFunction(() => {
    const choice = document.querySelector('#chemEditorChoice');
    return choice.value === 'ketcher' && !choice.disabled && document.querySelector('#chemMessage').classList.contains('error');
  }, null, { timeout: 45_000 });
  assert.equal(await nativeSnapshot(page, 'ketcher'), source, 'rejected transfer must preserve the source drawing and its annotation');
  assert.equal(await nativeSnapshot(page, 'reshiki'), target, 'rejected transfer must preserve the destination drawing');
}

async function cancelIndependentTarget(page) {
  await page.evaluate(async () => {
    const independentlyEdited = await MoleculeVisualizer.DrawingEditors.get('reshiki');
    await independentlyEdited.load('CCBr', 'smiles');
  });
  const source = await nativeSnapshot(page, 'ketcher');
  const target = await nativeSnapshot(page, 'reshiki');
  const decision = page.waitForEvent('dialog', { timeout: 45_000 }).then(async dialog => {
    await dialog.dismiss();
    assert.equal(dialog.type(), 'confirm');
  });
  await Promise.all([decision, page.locator('#chemEditorChoice').selectOption('reshiki')]);
  await waitForMessage(page, '切り替えを中止しました。');
  assert.equal(await page.locator('#chemEditorChoice').inputValue(), 'ketcher');
  assert.equal(await nativeSnapshot(page, 'ketcher'), source);
  assert.equal(await nativeSnapshot(page, 'reshiki'), target, 'the independently edited destination must survive cancellation');
}

function editorIsEmpty(page, engine) {
  return page.evaluate(async engine => {
    const editor = await MoleculeVisualizer.DrawingEditors.get(engine);
    return (await editor.inspect()).empty;
  }, engine);
}

async function clearEditor(page, engine) {
  await page.evaluate(async engine => (await MoleculeVisualizer.DrawingEditors.get(engine)).clear(), engine);
  assert.equal(await editorIsEmpty(page, engine), true, `${engine} must accept its native empty document`);
}

async function synchronizedDeletion(page) {
  await clearEditor(page, 'ketcher');
  await chooseEditor(page, 'reshiki');
  assert.equal(await editorIsEmpty(page, 'reshiki'), true, 'switching must not revive the synchronized Ketcher drawing after deletion');
  await drawSmiles(page, 'CCO');
  await chooseEditor(page, 'ketcher');
  await chooseEditor(page, 'reshiki');
  await clearEditor(page, 'reshiki');
  await chooseEditor(page, 'ketcher');
  assert.equal(await editorIsEmpty(page, 'ketcher'), true, 'switching must not revive the synchronized ReShiki drawing after deletion');
}

async function interruptedTransfer(page) {
  await drawSmiles(page, 'CCCN');
  const source = await nativeSnapshot(page, 'ketcher');
  const target = await nativeSnapshot(page, 'reshiki');
  const before = await modelState(page);
  await page.evaluate(() => MoleculeVisualizer.DrawingGeneration.releaseIdleWorker());
  const workerUrl = /\/chem-worker\.js\?/;
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const delayWorker = async route => {
    await hold;
    await route.continue().catch(() => {});
  };
  const workerRequest = page.waitForRequest(workerUrl, { timeout: 45_000 });
  await page.route(workerUrl, delayWorker);
  try {
    await page.locator('#chemEditorChoice').selectOption('reshiki');
    await workerRequest;
    await page.locator('#chemDialog [data-close="chemDialog"]').click();
    await page.waitForFunction(() => {
      const choice = document.querySelector('#chemEditorChoice');
      return !choice.disabled && choice.value === 'ketcher';
    });
    assert.equal(await nativeSnapshot(page, 'ketcher'), source);
    assert.equal(await nativeSnapshot(page, 'reshiki'), target, 'closing the dialog during validation must roll back the imported drawing');
    assert.deepEqual(await modelState(page), before);
  } finally {
    release();
    await page.unroute(workerUrl, delayWorker);
  }
  await clickWorkspaceCommand(page, '#btnKetcher');
  assert.equal(await readSmiles(page), 'CCCN');
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.DRAWING_CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1360, height: 950 } });
    const requests = [];
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', route => {
      const request = new URL(route.request().url());
      requests.push(request.pathname);
      return request.origin === origin ? route.continue() : route.abort();
    });

    await page.goto(url);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#btnOpen').click();
    await (await chooser).setFiles(fixture('original.xyz', xyz));
    await page.waitForFunction(title => MoleculeVisualizer.App.getState().metadata.title === title, modelTitle);
    await page.locator('#dataText').fill(xyz.replace('O 4 3 2', 'O 4.123456 3 2'));
    const original = await modelState(page);

    await clickWorkspaceCommand(page, '#btnKetcher');
    await page.waitForFunction(() => document.querySelector('#ketcherFrame').contentWindow.ketcher, null, { timeout: 90_000 });
    assert.equal(await page.locator('#chemEditorChoice').inputValue(), 'ketcher');
    assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
    await nativeRoundtrip(page, 'ket');
    // Ketcher can report malformed input only inside its frame while resolving
    // setMolecule with the previous diagram still in place.
    await page.fill('#smilesText', 'C1CCC');
    await page.click('#chemReadSmiles');
    await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
    assert.equal(await readSmiles(page), 'CCO');
    assert.ok(!requests.some(path => embeddedAsset.test(path)), 'initial Ketcher drawing must not fetch or initialize ReShiki');

    await chooseEditor(page, 'reshiki');
    assert.ok(requests.some(path => embeddedAsset.test(path)), 'the ReShiki editor must load lazily from bundled assets');
    assert.equal(await readSmiles(page), 'CCO', 'the first switch must automatically transfer the drawing');
    await page.fill('#smilesText', '[H:1]C');
    await page.click('#chemReadSmiles');
    await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
    assert.match(await page.textContent('#chemMessage'), /原子マッピング/);
    assert.equal(await readSmiles(page), 'CCO', 'restore the drawing after loss of an H map');
    const reShikiDraft = await drawSmiles(page, lactate);
    assert.match(reShikiDraft, /\[13CH3\]/);
    await nativeRoundtrip(page, 'rsk');
    assert.match(reShikiDraft, /@/);
    assert.match(reShikiDraft, /\[O-\]/);

    await chooseEditor(page, 'ketcher');
    const ketcherLactate = await readSmiles(page);
    assert.match(ketcherLactate, /\[13CH3\]/);
    assert.match(ketcherLactate, /@/);
    assert.match(ketcherLactate, /\[O-\]/);
    await chooseEditor(page, 'reshiki');
    assert.equal(await readSmiles(page), reShikiDraft, 'returning to ReShiki keeps the transferred molecular graph');
    await page.locator('#chemDialog [data-close="chemDialog"]').click();
    await clickWorkspaceCommand(page, '#btnKetcher');
    await chooseEditor(page, 'reshiki');
    assert.equal(await readSmiles(page), reShikiDraft);

    const mol = await download(page, '#chemSaveMol', 'mol');
    const molState = await page.evaluate(data => {
      const model = MoleculeVisualizer.IO.parseMolToState(data);
      return { atoms: model.atoms.length, bonds: model.bonds.length };
    }, mol.toString());
    assert.deepEqual(molState, { atoms: 6, bonds: 5 });
    const svg = await download(page, '#chemSaveSvg', 'svg');
    assert.match(svg.toString(), /<svg\b/);
    assert.match(svg.toString(), /<(?:line|path|polygon)\b/);
    const png = await download(page, '#chemSavePng', 'png');
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0);
    const pdf = await download(page, '#chemSavePdf', 'pdf');
    assert.equal(pdf.toString('ascii', 0, 5), '%PDF-');
    const cdxml = await download(page, '#chemSaveCdxml', 'cdxml');
    assert.match(cdxml.toString(), /<CDXML\b/);
    assert.match(cdxml.toString(), /\bIsotope="13"/);
    assert.match(cdxml.toString(), /\bCharge="-1"/);

    assert.equal(await drawSmiles(page, 'CC'), 'CC');
    await page.locator('#chemOpenCdxml').setInputFiles(fixture('lactate.cdxml', cdxml));
    await waitForMessage(page, 'CDXMLを2D描画に読み込みました。');
    assert.equal(await readSmiles(page), reShikiDraft);
    await page.locator('#chemOpenCdxml').setInputFiles(fixture('malformed.cdxml', '<CDXML><page>'));
    await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
    assert.equal(await readSmiles(page), reShikiDraft, 'a malformed file must leave the destination drawing intact');

    assert.equal(await drawSmiles(page, 'CCN'), 'CCN');
    await chooseEditor(page, 'ketcher');
    assert.equal(await readSmiles(page), 'CCN', 'the latest edit in ReShiki must be the drawing sent back to Ketcher');

    const mappedInKetcher = await drawSmiles(page, mappedLactate);
    const evidence = await molecularEvidence(page);
    assert.deepEqual(evidence, {
      atoms: 6, bonds: 5,
      mappings: [{ element: 'C', map: 7, mass: 13 }, { element: 'C', map: 8, mass: 0 }],
      charges: [['O', -1]]
    });
    await chooseEditor(page, 'reshiki');
    assert.deepEqual(await molecularEvidence(page), evidence, 'MOL transfer must retain atom maps, isotope and charge');
    assert.equal(await readSmiles(page), 'O=C([O-])[C@@H:8](O)[13CH3:7]');
    await chooseEditor(page, 'ketcher');
    assert.equal(await readSmiles(page), mappedInKetcher);
    assert.deepEqual(await molecularEvidence(page), evidence);

    for (const stereomer of ['F/C=C/F', 'F/C=C\\F']) {
      assert.equal(await drawSmiles(page, stereomer), stereomer);
      await chooseEditor(page, 'reshiki');
      assert.equal(await readSmiles(page), stereomer, 'moving to ReShiki preserves alkene configuration');
      await chooseEditor(page, 'ketcher');
      assert.equal(await readSmiles(page), stereomer);
    }
    const pyridineInKetcher = await drawSmiles(page, 'c1ncccc1');
    await chooseEditor(page, 'reshiki');
    assert.match(await readSmiles(page), /^c1[cn]{5}1$/);
    await chooseEditor(page, 'ketcher');
    assert.equal(await readSmiles(page), pyridineInKetcher, 'pyridine keeps aromatic bonds after both conversions');

    await simpleReaction(page);
    await annotationTransfer(page);
    await guardedTransfer(page);

    assert.deepEqual(await modelState(page), original, '2D editor operations must preserve the 3D project and its unapplied draft');
    await drawSmiles(page, mappedLactate);
    await chooseEditor(page, 'reshiki');
    await page.locator('#chemDialog [data-close="chemDialog"]').click();
    await page.evaluate(() => {
      const { App, EnergyProfile, Periodic } = MoleculeVisualizer;
      const base = Periodic.snapshot(App.getState());
      EnergyProfile.set({ title: 'Coordinate draft preview', kind: 'path', energies: [0, 1], base: () => base,
        positions: frame => base.atoms.map(atom => [atom.x + 2 * frame, atom.y, atom.z]) });
      EnergyProfile.select(1);
    });
    await clickWorkspaceCommand(page, '#btnKetcher');
    await chooseEditor(page, 'reshiki');
    assert.notEqual(await page.locator('#dataText').inputValue(), original.draft, 'the displayed preview should temporarily conceal the unapplied coordinate text');
    await page.locator('#chemTo3D').click();
    await page.waitForFunction(() => {
      return MoleculeVisualizer.App.getState().metadata.sourceFormat === 'reshiki' ||
        document.querySelector('#chemMessage').classList.contains('error');
    }, null, { timeout: 120_000 });
    const generated = await page.evaluate(() => {
      const state = MoleculeVisualizer.App.getState();
      return {
        editor: state.metadata.sourceFormat,
        elements: state.atoms.map(atom => atom.element).sort(), nonplanar: state.atoms.some(atom => Math.abs(atom.z) > 1e-3),
        mappings: state.atoms.filter(atom => atom.mol?.map).map(atom => [atom.mol.map, Number(atom.mol.props?.MASS || 0)]),
        charges: state.atoms.filter(atom => atom.charge).map(atom => [atom.element, atom.charge])
      };
    });
    assert.deepEqual(generated, {
      editor: 'reshiki',
      elements: ['C', 'C', 'C', 'H', 'H', 'H', 'H', 'H', 'O', 'O', 'O'], nonplanar: true,
      mappings: [[7, 13], [8, 0]], charges: [['O', -1]]
    }, await page.locator('#chemMessage').textContent());
    assert.equal(await page.locator('#previousXYZDraft').inputValue(), original.draft, 'explicit generation keeps the concealed coordinate draft recoverable');
    await clickWorkspaceCommand(page, '#btnKetcher');
    await chooseEditor(page, 'ketcher');
    await interruptedTransfer(page);
    await synchronizedDeletion(page);
    await drawSmiles(page, 'CCO');
    await cancelIndependentTarget(page);
    await clearEditor(page, 'ketcher');
    await chooseEditor(page, 'reshiki');
    assert.equal(await readSmiles(page), 'CCBr', 'switching from an empty drawing must preserve an independently edited target');
    assert.ok(!requests.includes('/api/drawings/reshiki'), 'embedded drawing and export must work without the local bridge');
    assert.deepEqual(pageErrors, []);
    await page.close();
    await startupFailure(browser);
    console.log('Embedded ReShiki loading, synchronized edits and deletion, interrupted transfer, guarded overwrite, format exports, and 3D generation passed.');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
