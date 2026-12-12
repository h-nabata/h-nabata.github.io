// With scripts/preview.py running, exercise the actual worker and the last uncommitted edit.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const {clickWorkspaceCommand}=require('./workspace-commands.cjs');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1360,height:1050}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.env.RELAX_TEST_URL||'http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    const atoms=()=>page.evaluate(()=>JSON.parse(JSON.stringify(MoleculeVisualizer.App.getState().atoms)));
    const status=()=>page.locator('#statusBadge').textContent();
    const run=async()=>{
      await clickWorkspaceCommand(page,'#btnRelax');
      await page.waitForFunction(()=>!document.querySelector('#btnRelax').disabled);
    };
    await page.evaluate(()=>MoleculeVisualizer.App.change('stretch',s=>{s.atoms[1].x+=.65;}));
    const initial=await atoms();
    await clickWorkspaceCommand(page,'#btnConstraints');
    const position=await page.evaluate(()=>{
      const {x,y}=MoleculeVisualizer.App.renderer().projectedAtoms.find(p=>p.index===1);
      return {x,y};
    });
    await page.locator('#viewer canvas').click({position});await page.click('#constraintAddSelected');
    assert.equal(await page.inputValue('#constraintAtoms'),'1');
    await page.fill('#constraintAtoms','1,3');await run();
    assert.match(await status(),/構造を整えました。収束、固定 2原子/);
    const adjusted=await atoms();assert.deepEqual(adjusted[0],initial[0]);
    assert.deepEqual(adjusted[2],initial[2]);assert.notDeepEqual(adjusted[1],initial[1]);
    await page.click('#btnExport');
    const pending=page.waitForEvent('download');await page.click('#btnSaveProject');
    const saved=JSON.parse(fs.readFileSync(await (await pending).path(),'utf8'));
    assert.deepEqual(saved.atoms,adjusted);
    assert.deepEqual(saved.metadata.constraints.fixedAtomIds,[initial[0].id,initial[2].id]);
    await page.locator('#exportDialog [data-close]').click();
    await page.click('#btnUndo');assert.deepEqual(await atoms(),initial);
    await page.fill('#constraintAtoms','1-3');await run();
    assert.match(await status(),/全原子/);assert.deepEqual(await atoms(),initial);
    await page.click('#constraintClear');
    await page.evaluate(()=>MoleculeVisualizer.App.change('fix axes',s=>{
      s.metadata.optimization={fixedComponents:[{atomId:s.atoms[1].id,axes:[true,true,false]}]};
    }));
    await run();assert.match(await status(),/方向固定 1原子/);
    const locked=await atoms();assert.equal(locked[1].x,initial[1].x);assert.equal(locked[1].y,initial[1].y);
    await page.evaluate(()=>MoleculeVisualizer.App.change('rigid',s=>{
      s.metadata.optimization={rigidGroups:[{atomIds:s.atoms.slice(0,2).map(a=>a.id)}]};
    }));
    await run();assert.match(await status(),/外部エンジン/);assert.deepEqual(await atoms(),locked);
    assert.deepEqual(errors,[]);
    console.log('Relaxation: selected atom, pending fixed numbers, worker, project, undo, all-fixed guard, direction lock and rigid-group guard passed.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
