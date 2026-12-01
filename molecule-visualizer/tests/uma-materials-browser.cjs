/* Real HTTP, Chromium and ASE EMT. This test never loads a UMA checkpoint. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const {openCalculationPane, openDetails} = require('./workspace-commands.cjs');

const root = path.resolve(__dirname, '..');
const model = 'uma-s-1p2p1';

async function runAndDownload(page, task, token) {
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/jobs'));
  await page.click('#engineRun');
  assert.ok((await created).ok());
  await page.waitForFunction(() => !MoleculeVisualizer.EngineUI.isBusy() && !document.getElementById('engineResult').hidden);
  await openCalculationPane(page, 'results');
  assert.ok(await page.locator('#engineResult').isVisible(), await page.locator('#engineMessage').textContent());
  const download = page.waitForEvent('download');
  await page.click('#engineDownload');
  const report = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
  assert.ok(!JSON.stringify(report).includes(token));
  assert.equal(report.result.engine, 'uma');
  assert.equal(report.result.method, `UMA / ${model} / ${task}`);
  assert.equal(report.result.provenance.uma.model, model);
  assert.equal(report.result.provenance.uma.task, task);
  assert.deepEqual(report.result.provenance.testFixture, {potential:'ASE EMT', realUMAWeights:false});
  return report;
}

async function checkTask(browser, {task, port, file, count, expectedEnergy}) {
  const engine = spawn(process.env.PYTHON || 'python', ['-u', path.join(__dirname, 'uma_fixture_bridge.py'),
    '--engine','uma','--uma-model',model,'--uma-task',task,'--uma-device','cpu','--no-history','--port',String(port),'--site-dir',root],
    {env:{...process.env, OMP_NUM_THREADS:'1', OPENBLAS_NUM_THREADS:'1'}});
  let stderr = '', output = '', page;
  engine.stderr.on('data', d => { stderr += d; });
  try {
    const token = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`Bridge startup timed out: ${stderr}`)), 20000);
      engine.stdout.on('data', d => {
        output += d;
        const match = output.match(/Token: (\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      engine.once('error', e => { clearTimeout(timer); reject(e); });
      engine.once('exit', code => { clearTimeout(timer); reject(Error(`Bridge exited ${code}: ${stderr}`)); });
    });
    page = await browser.newPage({viewport:{width:1360,height:1000}});
    const errors = [], posts = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/api/jobs')) posts.push(r.postDataJSON());
    });
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.setInputFiles('#fileInput', path.join(root, 'examples', 'materials', file));
    await page.waitForFunction(n => MoleculeVisualizer.App.getState().atoms.length === n &&
      MoleculeVisualizer.App.getState().metadata.cell?.pbc.every(Boolean), count);
    await page.click('#btnExternalEngine');
    await openCalculationPane(page, 'connection');
    await page.fill('#engineToken', token);
    await page.click('#engineConnect');
    await page.waitForFunction(() => document.getElementById('engineConnected').textContent.includes('接続済み'));
    assert.match(await page.locator('#engineUMASummary').textContent(), new RegExp(`task: ${task}`));
    await openCalculationPane(page, 'setup');
    assert.equal(await page.locator('#engineMode option[value=ts]').evaluate(el => el.disabled), false, await page.locator('#engineMode option[value=ts]').evaluate(el=>el.outerHTML));
    assert.equal(await page.locator('#engineMode option[value=dsafir]').evaluate(el => el.disabled), false);
    await page.selectOption('#engineMode', 'evaluate');
    await page.uncheck('#engineLive');
    const sp = await runAndDownload(page, task, token);
    assert.equal(sp.input.symbols.length, count);
    assert.deepEqual(sp.input.cell.pbc, [true,true,true]);
    assert.equal(sp.result.reason, 'evaluated');
    assert.ok(Math.abs(sp.result.energies[0] - expectedEnergy) < 1e-7);
    assert.equal(sp.result.forces[0].length, count);
    await openCalculationPane(page, 'setup');
    await page.selectOption('#engineMode', 'optimize');
    await openDetails(page, '#engineNumericOptions');
    await openDetails(page, '#advancedOptimizationSettings');
    await page.selectOption('#cellOptimizationMode', 'isotropic');
    if (task === 'omat') {
      await page.selectOption('#engineOptimizer', 'lbfgs');
      await page.fill('#engineSteps', '100');
      await page.fill('#cellStressTolerance', '0.00001');
      const min = await runAndDownload(page, task, token);
      assert.deepEqual(posts.map(j => j.mode), ['evaluate','optimize']);
      assert.equal(min.input.cellOptimization.mode, 'isotropic');
      assert.ok(min.result.converged && min.result.stressResidual <= 1e-5);
      assert.equal(min.result.units.stress, 'eV/angstrom^3');
      assert.ok(min.result.energies[0] < sp.result.energies[0]);
      // Reference from scalar minimization of ASE EMT E(a) with the four-atom Cu cell.
      assert.ok(Math.abs(min.result.cell.vectors[0][0] - 3.58982562) < .0001);
      assert.deepEqual(min.result.trajectory.cells.at(-1), min.result.cell);
      await page.click('#engineApply');
      const state = await page.evaluate(() => MoleculeVisualizer.App.getDisplayedState().metadata);
      assert.deepEqual(state.cell.vectors, min.result.cell.vectors);
      assert.equal(state.externalCalculation.uma.task, task);
    } else if (task === 'omc') {
      // One cell step exercises OMC stress plumbing on a molecular crystal; EMT is only a fixture here.
      await page.fill('#engineSteps', '1');
      const min = await runAndDownload(page, task, token);
      assert.deepEqual(posts.map(j => j.mode), ['evaluate','optimize']);
      assert.equal(min.input.cellOptimization.mode, 'isotropic');
      assert.ok(Number.isFinite(min.result.stressResidual));
      assert.ok(min.result.energies[0] < sp.result.energies[0]);
    } else {
      // A stress-free head must fail in the UI before a second job is sent.
      await page.click('#engineRun');
      assert.match(await page.locator('#engineMessage').textContent(), /応力/);
      assert.equal(posts.length, 1);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (page) await page.close();
    if (engine.exitCode === null && engine.signalCode === null) {
      const stopped = new Promise(resolve => engine.once('exit', resolve));
      engine.kill('SIGINT');
      const forceStop = setTimeout(() => engine.kill('SIGKILL'), 5000);
      await stopped;
      clearTimeout(forceStop);
    }
  }
}

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    await checkTask(browser, {task:'omat',port:8783,file:'copper.xyz',count:4,expectedEnergy:-.02272604543432344});
    await checkTask(browser, {task:'omc',port:8784,file:'dry-ice.xyz',count:12,expectedEnergy:3.2056911051360446});
    await checkTask(browser, {task:'oc20',port:8789,file:'copper.xyz',count:4,expectedEnergy:-.02272604543432344});
    console.log('UMA materials UI/HTTP contract passed for omat, omc and oc20 (ASE EMT fixture, no UMA weights).');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
