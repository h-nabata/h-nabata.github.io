const {chromium}=require('playwright'),assert=require('node:assert/strict');
const {clickWorkspaceCommand}=require('./workspace-commands.cjs');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    const water='3\nWater\nO 0 0 0\nH 0.9572 0 0\nH -0.24 0.9266 0\n';
    const data=()=>page.evaluate(()=>MoleculeVisualizer.App.getState().atoms.map(a=>[a.id,a.element,a.x,a.y,a.z]));
    const original=await data();
    await clickWorkspaceCommand(page,'#btnSolvent');
    await page.fill('#solventText',water);
    await page.fill('#solventCount','3');
    await page.fill('#solventEdge','1');
    await page.click('#solventRun');
    await page.waitForFunction(()=>!document.querySelector('#solventRun').disabled&&/配置できません|箱に現在の構造/.test(document.querySelector('#solventMessage').textContent));
    assert.deepEqual(await data(),original);
    await page.fill('#solventEdge','16');
    await page.selectOption('#solventBox','periodic');
    await page.click('#solventRun');
    await page.waitForFunction(()=>!document.querySelector('#solventDialog').open);
    assert.match(await page.locator('#statusBadge').textContent(),/溶媒を 3 分子配置しました/);
    const first=await data();
    assert.equal(first.length,12);
    assert.deepEqual(first.slice(0,3),original);
    assert.equal(await page.evaluate(()=>MoleculeVisualizer.App.getState().bonds.length),8);
    assert.deepEqual(await page.evaluate(()=>MoleculeVisualizer.App.getState().metadata.cell.pbc),[true,true,true]);
    assert.match(await page.locator('#dataText').inputValue(),/^12\n/);
    assert.ok(await page.evaluate(()=>{
      const s=MoleculeVisualizer.App.getState(),io=MoleculeVisualizer.IO;
      return io.parseProject(io.stateToProjectText(s)).bonds.length===s.bonds.length;
    }));
    await page.click('#btnUndo');
    assert.deepEqual(await data(),original);
    assert.equal(await page.evaluate(()=>!!MoleculeVisualizer.App.getState().metadata.cell),false);
    await clickWorkspaceCommand(page,'#btnSolvent');
    await page.selectOption('#solventBox','periodic');
    await page.click('#solventRun');
    await page.waitForFunction(()=>!document.querySelector('#solventDialog').open);
    assert.deepEqual((await data()).map(a=>a.slice(1)),first.map(a=>a.slice(1)));
    // Exercise the file input and closing a modal while its real worker is
    // still waiting for its first script, without relying on timing.
    await page.click('#btnUndo');
    await clickWorkspaceCommand(page,'#btnSolvent');
    await page.locator('#solventFile').setInputFiles({name:'water.xyz',mimeType:'text/plain',buffer:Buffer.from(water)});
    await page.waitForFunction(()=>document.querySelector('#solventText').value.includes('Water'));
    let unblock, requested;
    const ready=new Promise(resolve=>{requested=resolve;}), released=new Promise(resolve=>{unblock=resolve;});
    await page.route('**/solvent-worker.js?*',async route=>{requested();await released;await route.abort().catch(()=>{});});
    await page.click('#solventRun');
    await ready;
    await page.click('#solventDialog [data-close=solventDialog]');
    await page.waitForFunction(()=>!document.querySelector('#solventDialog').open&&!document.querySelector('#solventRun').disabled);
    unblock();
    assert.deepEqual(await data(),original);
    assert.deepEqual(errors,[]);
    console.log('Solvent placement, failure atomicity, seed reproducibility, periodic output and undo passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
