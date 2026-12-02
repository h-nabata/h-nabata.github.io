const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const { clickWorkspaceCommand } = require('./workspace-commands.cjs');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const origin = new URL(url).origin;
const modelTitle = 'Embedded editor preserves this 3D structure';
const xyz = `3\n${modelTitle}\nO 4 3 2\nH 4.9 3.1 2.2\nH 3.8 3.9 2.2\n`;
const lactate = '[13CH3][C@H](O)C(=O)[O-]';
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
  if (await choice.inputValue() !== editor) await choice.selectOption(editor);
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

async function copyDrawing(page, accept) {
  const decision = page.waitForEvent('dialog', { timeout: 45_000 }).then(dialog => {
    assert.equal(dialog.type(), 'confirm');
    return accept ? dialog.accept() : dialog.dismiss();
  });
  await Promise.all([decision, page.locator('#chemCopyDrawing').click()]);
}

async function atomMappings(page) {
  const mol = await download(page, '#chemSaveMol', 'mol');
  return page.evaluate(data => MoleculeVisualizer.IO.parseMolToState(data).atoms
    .map(atom => atom.mol?.map ?? 0).filter(Boolean).sort((a, b) => a - b), mol.toString());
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
    assert.ok(!requests.some(path => embeddedAsset.test(path)), 'initial Ketcher drawing must not fetch or initialize ReShiki');

    await chooseEditor(page, 'reshiki');
    assert.ok(requests.some(path => embeddedAsset.test(path)), 'the ReShiki editor must load lazily from bundled assets');
    const reShikiDraft = await drawSmiles(page, lactate);
    assert.match(reShikiDraft, /\[13CH3\]/);
    assert.match(reShikiDraft, /@/);
    assert.match(reShikiDraft, /\[O-\]/);

    await chooseEditor(page, 'ketcher');
    assert.equal(await readSmiles(page), 'CCO');
    await chooseEditor(page, 'reshiki');
    assert.equal(await readSmiles(page), reShikiDraft);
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

    await chooseEditor(page, 'ketcher');
    await copyDrawing(page, false);
    await chooseEditor(page, 'reshiki');
    assert.equal(await readSmiles(page), reShikiDraft, 'cancelled copy must preserve the destination drawing');

    await chooseEditor(page, 'ketcher');
    await copyDrawing(page, true);
    await page.waitForFunction(() => {
      const choice = document.querySelector('#chemEditorChoice');
      return choice.value === 'reshiki' && !choice.disabled;
    }, null, { timeout: 45_000 });
    assert.equal(await readSmiles(page), 'CCO');
    await chooseEditor(page, 'ketcher');
    assert.equal(await readSmiles(page), 'CCO', 'copy must preserve the source drawing');

    await chooseEditor(page, 'reshiki');
    assert.equal(await drawSmiles(page, 'CCN'), 'CCN');
    await copyDrawing(page, true);
    await page.waitForFunction(() => {
      const choice = document.querySelector('#chemEditorChoice');
      return choice.value === 'ketcher' && !choice.disabled;
    }, null, { timeout: 45_000 });
    assert.equal(await readSmiles(page), 'CCN', 'ReShiki can also send a drawing back to Ketcher');

    await drawSmiles(page, '[13CH3:7][C@H:8](O)C(=O)[O-]');
    assert.deepEqual(await atomMappings(page), [7, 8]);
    await copyDrawing(page, true);
    await waitForMessage(page, 'ReShikiに図をコピーしました。');
    assert.deepEqual(await atomMappings(page), [7, 8], 'copy must use MOL when CDXML would lose atom mappings');

    await chooseEditor(page, 'ketcher');
    assert.deepEqual(await atomMappings(page), [7, 8], 'copy must retain the mapped source');
    const reaction = await drawSmiles(page, 'CCBr.O>>CCO.Br');
    assert.match(reaction, />>/);
    await copyDrawing(page, true);
    await page.waitForFunction(() => document.querySelector('#chemMessage').classList.contains('error'));
    assert.equal(await page.locator('#chemEditorChoice').inputValue(), 'ketcher');
    assert.equal(await readSmiles(page), reaction, 'a rejected reaction transfer must retain the source');
    await chooseEditor(page, 'reshiki');
    assert.deepEqual(await atomMappings(page), [7, 8], 'a rejected reaction transfer must retain the destination');

    assert.deepEqual(await modelState(page), original, '2D editor operations must preserve the 3D project and its unapplied draft');
    assert.ok(!requests.includes('/api/drawings/reshiki'), 'embedded drawing and export must work without the local bridge');
    assert.deepEqual(pageErrors, []);
    await page.close();
    await startupFailure(browser);
    console.log('Embedded ReShiki loading and recovery, independent editor drafts, copy confirmation, format exports, and 3D project isolation passed.');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
