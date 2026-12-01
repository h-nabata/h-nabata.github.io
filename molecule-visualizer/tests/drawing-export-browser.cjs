const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const { clickWorkspaceCommand } = require('./workspace-commands.cjs');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const referenceTitle = 'Independent 3D reference for drawing exports';
const referenceXYZ = `3\n${referenceTitle}\nO 4 3 2\nH 4.9 3.1 2.2\nH 3.8 3.9 2.2\n`;
const lactate = '[13CH3][C@H](O)C(=O)[O-]';

function structureFile(name, contents) {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(contents) };
}

async function openMainFile(page, file) {
  const pending = page.waitForEvent('filechooser');
  await page.locator('#btnOpen').click();
  await (await pending).setFiles(file);
}

async function mainModel(page) {
  return page.evaluate(() => {
    const state = MoleculeVisualizer.App.getState();
    return {
      project: MoleculeVisualizer.IO.stateToProjectText(state),
      draft: document.querySelector('#dataText').value,
    };
  });
}

async function drawSmiles(page, smiles) {
  await page.locator('#smilesText').fill(smiles);
  await page.locator('#chemReadSmiles').click();
  await waitForStatus(page, 'SMILESを描画しました。');
  return currentDrawing(page);
}

function currentDrawing(page) {
  return page.evaluate(() => document.querySelector('#ketcherFrame').contentWindow.ketcher.getSmiles());
}

async function waitForStatus(page, marker) {
  await page.waitForFunction(marker => document.querySelector('#chemMessage').textContent.includes(marker), marker);
}

async function download(page, button, extension) {
  const pending = page.waitForEvent('download');
  await page.locator(button).click();
  const file = await pending;
  assert.ok(file.suggestedFilename().toLowerCase().endsWith('.' + extension));
  return readFile(await file.path());
}

async function exerciseReShikiProvider(page, cdxml, original) {
  const provider = page.locator('#chemDrawingEngine');
  const reshikiOption = provider.locator('option[value="reshiki"]');
  assert.equal(await provider.inputValue(), 'ketcher');
  assert.equal(await reshikiOption.evaluate(option => option.disabled), true);

  const mol = await page.evaluate(() => document.querySelector('#ketcherFrame').contentWindow.ketcher.getMolfile('v3000'));
  const requests = [];
  await page.route('**/api/drawings/reshiki', async route => {
    const request = route.request();
    const payload = request.postDataJSON();
    requests.push({ auth: request.headers().authorization, method: request.method(), payload });
    await route.fulfill({ json: { text: payload.to === 'mol' ? mol : cdxml.toString() } });
  });
  await page.evaluate(() => {
    MoleculeVisualizer.EngineUI.getConnection = () => ({
      url: location.origin,
      token: 'drawing-provider-test',
      info: { reshikiDrawing: true },
    });
  });

  await page.locator('#chemDialog [data-close="chemDialog"]').click();
  await clickWorkspaceCommand(page, '#btnKetcher');
  assert.equal(await reshikiOption.evaluate(option => option.disabled), false);
  await provider.selectOption('reshiki');
  assert.deepEqual(await download(page, '#chemSaveCdxml', 'cdxml'), cdxml);
  assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
  await page.locator('#chemOpenCdxml').setInputFiles(structureFile('from-reshiki.cdxml', cdxml));
  await waitForStatus(page, 'CDXMLを2D描画に読み込みました。');
  assert.equal(await currentDrawing(page), original);

  const annotated = cdxml.toString().replace('</page>', '<t p="0 0"><s>Independent note</s></t></page>');
  assert.notEqual(annotated, cdxml.toString());
  await page.locator('#chemOpenCdxml').setInputFiles(structureFile('annotated.cdxml', annotated));
  await waitForStatus(page, '反応式や注釈を含むCDXMLはKetcherで開いてください。');
  assert.equal(await currentDrawing(page), original);

  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.auth, 'Bearer drawing-provider-test');
    assert.equal(request.method, 'POST');
  }
  assert.equal(requests[0].payload.from, 'mol');
  assert.equal(requests[0].payload.to, 'cdxml');
  assert.match(requests[0].payload.data, /V3000[\s\S]*BEGIN ATOM/);
  assert.equal(requests[1].payload.from, 'cdxml');
  assert.equal(requests[1].payload.to, 'mol');
  assert.match(requests[1].payload.data, /^<CDXML\b/);
  assert.match(requests[1].payload.data, /\bIsotope="13"/);
  assert.doesNotMatch(requests[1].payload.data, /<!DOCTYPE/i);
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1360, height: 950 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue()
      : route.abort());
    await page.goto(url);

    await openMainFile(page, structureFile('input-reference.xyz', referenceXYZ));
    await page.waitForFunction(title => MoleculeVisualizer.App.getState().metadata.title === title, referenceTitle);
    const dataText = page.locator('#dataText');
    await dataText.fill(referenceXYZ.replace('O 4 3 2', 'O 4.123456 3 2'));
    const before = await mainModel(page);
    assert.ok(before.draft.includes('4.123456'), 'leave a distinct unapplied draft in the coordinate editor');

    await clickWorkspaceCommand(page, '#btnKetcher');
    await page.waitForFunction(() => document.querySelector('#ketcherFrame').contentWindow.ketcher, undefined, { timeout: 90000 });
    await page.locator('#chemFrom3D').click();
    await waitForStatus(page, '分子を2Dに配置');
    const drawing = await page.evaluate(async () => {
      const editor = document.querySelector('#ketcherFrame').contentWindow.ketcher;
      const state = MoleculeVisualizer.IO.parseMolToState(await editor.getMolfile('v3000'));
      return { elements: state.atoms.map(atom => atom.element).sort(), planar: state.atoms.every(atom => Math.abs(atom.z) < 1e-8), bonds: state.bonds.length };
    });
    assert.deepEqual(drawing, { elements: ['H', 'H', 'O'], planar: true, bonds: 2 });
    assert.deepEqual(await mainModel(page), before);

    const original = await drawSmiles(page, lactate);
    assert.match(original, /\[13CH3\]/);
    assert.match(original, /@/);
    assert.match(original, /\[O-\]/);

    await page.locator('#chemLayout').click();
    await waitForStatus(page, '2D配置を整えました。');
    assert.equal(await currentDrawing(page), original, '2D layout must preserve stereochemistry and isotope');

    const svg = await download(page, '#chemSaveSvg', 'svg');
    const svgInfo = await page.evaluate(source => {
      const document = new DOMParser().parseFromString(source, 'image/svg+xml');
      return { root: document.documentElement.localName, paths: document.querySelectorAll('path').length };
    }, svg.toString());
    assert.equal(svgInfo.root, 'svg');
    assert.ok(svgInfo.paths > 0, 'SVG must contain vector paths');

    const png = await download(page, '#chemSavePng', 'png');
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.toString('ascii', 12, 16), 'IHDR');
    assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, 'PNG must have non-zero dimensions');

    const cdxml = await download(page, '#chemSaveCdxml', 'cdxml');
    const cdxmlInfo = await page.evaluate(source => {
      const document = new DOMParser().parseFromString(source, 'application/xml');
      return { root: document.documentElement.localName, atoms: document.querySelectorAll('n').length,
        bonds: document.querySelectorAll('b').length };
    }, cdxml.toString());
    assert.deepEqual(cdxmlInfo, { root: 'CDXML', atoms: 6, bonds: 5 });
    assert.match(cdxml.toString(), /\bIsotope="13"/);
    assert.match(cdxml.toString(), /\bCharge="-1"/);
    assert.match(cdxml.toString(), /\bDisplay="(?:Wedge|WedgedHash)[^"]*"/);

    assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
    const input = page.locator('#chemOpenCdxml');
    await input.setInputFiles(structureFile('lactate.cdxml', cdxml));
    await waitForStatus(page, 'CDXMLを2D描画に読み込みました。');
    assert.equal(await currentDrawing(page), original, 'CDXML import must restore the exported chiral molecule');

    await input.setInputFiles(structureFile('malformed.cdxml', '<CDXML><page><fragment>'));
    await waitForStatus(page, 'CDXMLの書式');
    assert.equal(await currentDrawing(page), original, 'malformed CDXML must leave the current drawing in place');

    await exerciseReShikiProvider(page, cdxml, original);
    assert.equal(await drawSmiles(page, 'CCO'), 'CCO');
    await page.evaluate(() => { MoleculeVisualizer.EngineUI.getConnection = () => null; });
    await page.locator('#chemDialog [data-close="chemDialog"]').click();
    await openMainFile(page, structureFile('from-main-open.cdxml', cdxml));
    await page.locator('#chemDialog[open]').waitFor();
    await waitForStatus(page, 'CDXMLを2D描画に読み込みました。');
    assert.equal(await page.locator('#chemDrawingEngine').inputValue(), 'ketcher');
    assert.equal(await currentDrawing(page), original, 'the main file picker must route CDXML to the 2D editor');
    assert.deepEqual(await mainModel(page), before, '2D export and import must preserve the 3D project and coordinate draft');
    assert.deepEqual(pageErrors, []);
    console.log('2D layout, SVG and PNG bytes, chiral CDXML roundtrip, ReShiki routing and immutable 3D state passed.');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
