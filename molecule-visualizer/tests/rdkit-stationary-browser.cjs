const assert=require('node:assert/strict');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const {openCalculationPane, openDetails}=require('./workspace-commands.cjs');
const {startupToken}=require('./native-bridge-test.cjs');

(async()=>{
  const root=path.resolve(__dirname,'..'), url='http://127.0.0.1:8796';
  const service=spawn(process.env.PYTHON||'python',[path.join(root,'local-engine/bridge.py'),
    '--engine','rdkit','--port','8796','--site-dir',root],{env:{...process.env,OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'}});
  let browser;
  try{
    const token=await startupToken(service);
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1400,height:1050}}), submissions=[], errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/jobs'))submissions.push(r.postDataJSON());});
    await page.goto(url);await page.waitForSelector('#viewer canvas');
    await page.click('#btnExternalEngine');
    await openCalculationPane(page,'connection');await page.fill('#engineToken',token);await page.fill('#engineURL',url);
    await page.click('#engineConnect');await page.waitForFunction(()=>!!MoleculeVisualizer.EngineUI.getConnection());
    assert.equal(submissions.length,0);
    assert.equal(await page.inputValue('#engineMode'),'evaluate');
    assert.equal(await page.isVisible('#mdForceField'),true);
    await page.selectOption('#mdForceField','UFF');
    await page.uncheck('#engineLive');
    const run=async mode=>{
      await page.click('#engineRun');
      await page.waitForFunction(m=>MoleculeVisualizer.EngineUI.getResult()?.result.mode===m&&!MoleculeVisualizer.EngineUI.isBusy(),mode);
      return page.evaluate(()=>MoleculeVisualizer.EngineUI.getResult().result);
    };
    const energy=await run('evaluate');
    assert.equal(energy.forceField.model,'UFF');
    assert.equal(energy.forces[0].length,3);
    await openCalculationPane(page,'setup');
    await page.selectOption('#engineMode','optimize');await openDetails(page,'#engineNumericOptions');await page.selectOption('#engineOptimizer','lbfgs');
    await page.fill('#engineFmax','0.001');
    const min=await run('optimize');
    assert.equal(min.converged,true);
    assert.ok(min.energies[0]<energy.energies[0]);
    await page.click('#engineApply');
    const s=await page.evaluate(()=>MoleculeVisualizer.App.getState().bonds.map(b=>b.order));
    assert.deepEqual(s,[1,1]);
    await page.evaluate(()=>{
      const M=MoleculeVisualizer, app=M.App, first=app.getState(), next=M.Model.cloneState(first);
      next.bonds[0].order=2;
      app.change('different second topology',s=>{
        s.metadata.trajectory=[M.Periodic.snapshot(first),M.Periodic.snapshot(next)];s.metadata.frameIndex=0;
      });
    });
    await page.click('#btnExternalEngine');await openCalculationPane(page,'setup');
    await page.selectOption('#engineMode','evaluate');await page.selectOption('#engineScope','all');
    await page.click('#engineRun');
    assert.match(await page.textContent('#engineMessage'),/全構造の結合相手・次数/);
    assert.equal(submissions.length,2);
    // Negotiation with a saved MD-only bridge keeps the compatible mode.
    await page.route('**/api/info',async route=>{const old=await route.fetch(), info=await old.json();info.modes=['md'];await route.fulfill({json:info});});
    await openCalculationPane(page,'connection');await page.click('#engineConnect');
    await page.waitForFunction(()=>MoleculeVisualizer.EngineUI.getConnection()?.info.modes.join(',')==='md');
    assert.equal(await page.inputValue('#engineMode'),'md');
    assert.equal(submissions.length,2);assert.deepEqual(errors,[]);
    console.log('RDKit UFF single-point, L-BFGS, fixed-topology results and legacy capability negotiation passed.');
  }finally{if(browser)await browser.close();service.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
