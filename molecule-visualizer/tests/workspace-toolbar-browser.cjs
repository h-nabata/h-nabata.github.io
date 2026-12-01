const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');

const url = 'http://127.0.0.1:8765/molecule-visualizer/';
const shortcuts = [
  '#styleSelect', '#btnToggleElement', '#btnToggleIndex', '#btnToggleAxes',
  '#btnFit', '#btnResetCamera', '#btnDataDock', '#btnUndo', '#btnRedo'
];

async function checkLayout(page, viewport) {
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    content: document.documentElement.scrollWidth
  }));
  assert.ok(widths.content <= widths.viewport + 1,
    `page overflows by ${widths.content - widths.viewport}px at ${viewport.width}px`);
  for (const selector of shortcuts) {
    const bounds = await page.locator(selector).boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1 &&
      bounds.y >= 0 && bounds.y + bounds.height <= viewport.height,
    `${selector} should be accessible on the first screen at ${viewport.width}px`);
  }
}

async function canvasLabels(page) {
  return page.evaluate(() => {
    window.moleculeLabels.length = 0;
    MoleculeVisualizer.App.renderer().draw();
    return window.moleculeLabels.slice().sort();
  });
}

const geometry = page => page.evaluate(() => {
  const { atoms, bonds } = MoleculeVisualizer.App.getState();
  return { atoms, bonds };
});

async function importFile(page, name, mimeType, data) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#btnOpen').click();
  await (await chooser).setFiles({ name, mimeType, buffer: Buffer.from(data) });
}

const viewSettings = page => page.evaluate(() => MoleculeVisualizer.App.getState().viewSettings);

async function checkTransparency(page, expected) {
  const tools = page.locator('#viewportTools > summary');
  await tools.click();
  for (const [id, value] of Object.entries(expected)) {
    const slider = page.locator('#' + id);
    assert.equal(await slider.evaluate(input => input.type), 'range');
    assert.equal(Number(await slider.inputValue()), value);
    assert.match(await page.locator('#' + id + 'Value').textContent(), new RegExp('^' + value + '\\s*%$'));
  }
  await tools.click();
}

async function exerciseDisplayControls(page) {
  const axes = page.locator('#btnToggleAxes');
  assert.equal(await axes.getAttribute('aria-pressed'), 'false');
  await axes.click();
  assert.equal(await axes.getAttribute('aria-pressed'), 'true');
  assert.equal((await viewSettings(page)).showAxes, true);
  assert.ok((await canvasLabels(page)).includes('X'));
  await axes.click();

  const tools = page.locator('#viewportTools > summary');
  await tools.click();
  await page.locator('#btnViewXY').click();
  await tools.click();
  const camera = () => page.evaluate(() => {
    const { orientation, zoom } = MoleculeVisualizer.App.renderer();
    return { orientation, zoom };
  });
  await page.locator('#btnZoomIn').click();
  const zoomed = await camera();
  assert.ok(zoomed.zoom > 1);
  await page.locator('#btnResetCamera').click();
  const reset = await camera();
  assert.equal(reset.zoom, 1);
  assert.notDeepEqual(reset.orientation, zoomed.orientation);

  await tools.click();
  const atom = page.locator('#atomTransparency');
  const bond = page.locator('#bondTransparency');
  assert.equal(await atom.inputValue(), '0');
  assert.equal(await bond.inputValue(), '0');
  await atom.fill('40');
  let view = await viewSettings(page);
  assert.equal(view.atomOpacity, 0.6);
  assert.equal(view.bondOpacity, 1);
  await bond.fill('60');
  view = await viewSettings(page);
  assert.equal(view.atomOpacity, 0.6);
  assert.equal(view.bondOpacity, 0.4);
  await tools.click();
  await checkTransparency(page, { atomTransparency: 40, bondTransparency: 60 });
}

async function exerciseCoordinateFormatting(page) {
  const input = page.locator('#dataText');
  await page.locator('#btnDataDock').click();
  const before = await geometry(page);
  const precise = 0.123456789012345;
  const draft = `O ${precise}	0   0\nH   .9572 0 0\nH -.239987 .926627 0`;
  await input.fill(draft);
  await page.locator('#btnToggleAxes').click();
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(await geometry(page), before);

  await page.locator('#dataApply').click();
  assert.equal((await geometry(page)).atoms[0].x, precise);
  const lines = (await input.inputValue()).trimEnd().split('\n').slice(2);
  assert.equal(lines.length, 3);
  const decimalColumns = lines.map(line =>
    [...line.matchAll(/[+-]?\d+\.\d{6,}/g)].map(match => match.index + match[0].indexOf('.'))
  );
  assert.equal(decimalColumns[0].length, 3);
  assert.deepEqual(decimalColumns[1], decimalColumns[0]);
  assert.deepEqual(decimalColumns[2], decimalColumns[0]);
  assert.ok(lines[0].includes(String(precise)));

  const periodicDraft = ['3', 'Cell', ...lines, 'TV 9 0 0', 'TV 1 8 0', 'TV 0 0 7'].join('\n');
  await input.fill(periodicDraft);
  await page.locator('#dataApply').click();
  const cell = () => page.evaluate(() => MoleculeVisualizer.App.getState().metadata.cell);
  assert.deepEqual((await cell()).pbc, [true, true, true]);
  await input.fill(periodicDraft.replace('\nCell\n', '\nCell pbc="T F T"\n'));
  await page.locator('#dataApply').click();
  assert.deepEqual((await cell()).pbc, [true, false, true]);
  assert.match(await input.inputValue(), /pbc="T F T"/);
  assert.equal((await geometry(page)).atoms[0].x, precise);
}

async function exerciseIsolatedAtom(page) {
  const style = page.locator('#styleSelect');
  const centerPainted = () => page.evaluate(() => {
    const renderer = MoleculeVisualizer.App.renderer();
    renderer.draw();
    const { x, y } = renderer.projectedAtoms[0];
    const { ctx, pixelRatio } = renderer;
    const center = ctx.getImageData(Math.floor(x * pixelRatio), Math.floor(y * pixelRatio), 1, 1).data;
    const background = ctx.getImageData(0, 0, 1, 1).data;
    return center.some((value, i) => value !== background[i]);
  });
  await style.selectOption('stickball');
  assert.equal(await centerPainted(), true);
  for (const mode of ['stick', 'wire']) {
    await style.selectOption(mode);
    assert.equal(await centerPainted(), false, mode + ' should show no sphere for an isolated atom');
    assert.deepEqual(await canvasLabels(page), ['1']);
  }
  const position = await page.evaluate(() => {
    const { x, y } = MoleculeVisualizer.App.renderer().projectedAtoms[0];
    return { x, y };
  });
  await page.locator('#viewer canvas').click({ position });
  assert.equal(await page.evaluate(() => MoleculeVisualizer.App.getState().selectedAtomIds.size), 1);
}

async function exerciseDatabaseSamples(page) {
  const appOrigin = new URL(url).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === appOrigin
    ? route.continue()
    : route.abort());
  const menu = page.locator('#workspaceFileMenu');
  async function load(option, recordId, filename) {
    if (!(await menu.evaluate(details => details.open))) await page.locator('#workspaceFileMenu > summary').click();
    await page.locator('#databaseSample').selectOption(option);
    assert.ok((await page.locator('#databaseSampleSource').getAttribute('href')).includes(recordId));
    const fileUrl = new URL('examples/database/' + filename, url).href;
    const localData = page.waitForResponse(response => response.url() === fileUrl);
    await page.locator('#loadDatabaseSample').click();
    assert.ok((await localData).ok());
    await page.waitForFunction(id => String(MoleculeVisualizer.App.getState().metadata.sampleSource?.id) === id, recordId);
    return page.evaluate(() => {
      const { atoms, metadata } = MoleculeVisualizer.App.getState();
      return { elements: atoms.map(atom => atom.element), cell: metadata.cell };
    });
  }
  const caffeine = await load('caffeine', '2519', 'pubchem-2519.sdf');
  assert.deepEqual(caffeine.elements.sort(), [
    ...Array(8).fill('C'), ...Array(10).fill('H'), ...Array(4).fill('N'), ...Array(2).fill('O')
  ]);
  assert.ok(!caffeine.cell);
  const rutile = await load('rutile', '9004141', 'cod-9004141.cif');
  assert.deepEqual(rutile.elements.sort(), ['O', 'O', 'O', 'O', 'Ti', 'Ti']);
  assert.deepEqual(rutile.cell.pbc, [true, true, true]);
  const lengths = rutile.cell.vectors.map(vector => Math.hypot(...vector));
  for (const [i, expected] of [4.593, 4.593, 2.959].entries()) {
    assert.ok(Math.abs(lengths[i] - expected) < 1e-8);
  }
}

async function exerciseDesktop(page) {
  const elements = page.getByRole('button', { name: '元素記号', exact: true });
  const indices = page.getByRole('button', { name: '原子番号', exact: true });
  const original = await geometry(page);
  await page.locator('#btnDataDock').click();
  assert.equal(await page.locator('#dataText').evaluate(input => input === document.activeElement), true);
  assert.equal(await elements.getAttribute('aria-pressed'), 'false');
  assert.equal(await indices.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await canvasLabels(page), []);

  await elements.focus();
  await page.keyboard.press('Space');
  assert.equal(await elements.getAttribute('aria-pressed'), 'true');
  assert.equal(await elements.evaluate(button => button === document.activeElement), true);
  assert.equal(await indices.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await canvasLabels(page), ['H', 'H', 'O']);

  await indices.click();
  const combined = await canvasLabels(page);
  assert.equal(combined.length, 3);
  for (const [i, symbol] of original.atoms.map(atom => atom.element).entries()) {
    assert.ok(combined.some(label => label.includes(String(i + 1)) && label.includes(symbol)), combined.join(', '));
  }
  assert.equal(await page.locator('#btnUndo').isDisabled(), true);
  await page.reload();
  await page.locator('#viewer canvas').waitFor();
  assert.equal(await elements.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await canvasLabels(page), combined);
  await elements.click();
  assert.equal(await elements.getAttribute('aria-pressed'), 'false');
  assert.equal(await indices.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await canvasLabels(page), ['1', '2', '3']);

  await exerciseDisplayControls(page);
  await page.locator('#styleSelect').selectOption('stick');
  assert.deepEqual(await canvasLabels(page), ['1', '2', '3']);
  await page.locator('#styleSelect').selectOption('wire');
  assert.equal(await page.evaluate(() => MoleculeVisualizer.App.getState().viewSettings.style), 'wire');
  assert.deepEqual(await canvasLabels(page), ['1', '2', '3']);
  await page.locator('#btnZoomIn').click();
  assert.ok(await page.evaluate(() => MoleculeVisualizer.App.renderer().zoom > 1));
  await page.locator('#btnFit').click();
  assert.equal(await page.evaluate(() => MoleculeVisualizer.App.renderer().zoom), 1);
  assert.deepEqual(await geometry(page), original);
  assert.equal(await page.locator('#btnUndo').isDisabled(), true);
  assert.equal(await page.locator('#btnRedo').isDisabled(), true);

  await page.reload();
  await page.locator('#viewer canvas').waitFor();
  assert.equal(await elements.getAttribute('aria-pressed'), 'false');
  assert.equal(await indices.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#styleSelect').inputValue(), 'wire');
  assert.deepEqual(await canvasLabels(page), ['1', '2', '3']);
  await checkTransparency(page, { atomTransparency: 40, bondTransparency: 60 });

  await page.locator('#btnExport').click();
  const projectDownload = page.waitForEvent('download');
  await page.locator('#btnSaveProject').click();
  const project = JSON.parse(await readFile(await (await projectDownload).path(), 'utf8'));
  assert.equal(project.viewSettings.showElementLabels, false);
  assert.equal(project.viewSettings.showIndexLabels, true);
  assert.equal(project.viewSettings.atomOpacity, 0.6);
  assert.equal(project.viewSettings.bondOpacity, 0.4);
  await page.locator('[data-close="exportDialog"]').click();

  await importFile(page, 'oxygen.xyz', 'text/plain', '1\nSingle oxygen\nO 0 0 0\n');
  await page.waitForFunction(() => MoleculeVisualizer.App.getState().atoms.length === 1);
  await exerciseIsolatedAtom(page);
  await page.locator('#btnUndo').click();
  assert.deepEqual(await geometry(page), original);
  await page.locator('#btnRedo').click();
  assert.equal((await geometry(page)).atoms.length, 1);

  delete project.viewSettings.showElementLabels;
  await importFile(page, 'legacy-project.json', 'application/json', JSON.stringify(project));
  await page.waitForFunction(() => MoleculeVisualizer.App.getState().atoms.length === 3);
  assert.equal(await elements.getAttribute('aria-pressed'), 'true');
  assert.equal(await indices.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await canvasLabels(page), combined);

  await exerciseCoordinateFormatting(page);
  const trajectory=Array.from({length:6},(_,frame)=>`1
Frame ${frame+1}
O ${frame} 0 0
`).join('');
  await importFile(page, 'trajectory.xyz', 'text/plain', trajectory);
  await page.waitForFunction(() => MoleculeVisualizer.App.getState().metadata.trajectory?.length===6);
  const playback=page.locator('#framePlay');
  await playback.click();
  await elements.click();
  assert.match(await playback.textContent(),/停止/);
  await page.locator('#btnFit').click();
  assert.match(await playback.textContent(),/停止/);
  await playback.click();

  await page.locator('#btnJobHistory').click();
  await page.getByRole('dialog', { name: '計算履歴・キュー' }).waitFor();
  await page.locator('[data-close="jobHistoryDialog"]').click();
  assert.equal(await page.locator('#jobHistoryDialog').isVisible(), false);
  await exerciseDatabaseSamples(page);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 720 }]) {
      const desktop = viewport.width === 1440;
      const page = await browser.newPage({ viewport, isMobile: !desktop, hasTouch: !desktop });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        window.moleculeLabels = [];
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
          if (this.canvas.parentElement?.id === 'viewer') window.moleculeLabels.push(String(label));
          return fillText.call(this, label, ...args);
        };
      });
      await page.goto(url);
      await page.locator('#viewer canvas').waitFor();
      await checkLayout(page, viewport);
      if (desktop) {
        await exerciseDesktop(page);
      } else {
        const elements = page.getByRole('button', { name: '元素記号', exact: true });
        await elements.tap();
        assert.equal(await elements.getAttribute('aria-pressed'), 'true');
        assert.deepEqual(await canvasLabels(page), ['H', 'H', 'O']);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Workspace toolbar, canvas labels, transparency, coordinate formatting, local database samples, legacy projects and mobile layout passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
