const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {clickWorkspaceCommand, openInspector, openDetails} = require('./workspace-commands.cjs');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1400,height:1050}});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('canvas');
    await clickWorkspaceCommand(page,'#sampleCrystal');
    await openInspector(page,'coordinates');
    await page.click('#btnCell');
    await page.fill('#slabIndices','0 0 0');
    await page.click('#cellSlab');
    assert.match(await page.textContent('#cellMessage'),/面指数/);
    assert.equal(await page.locator('#cellDialog').evaluate(e=>e.open),true);
    await page.fill('#slabIndices','1 1 1');
    await page.fill('#slabLayers','4');
    await page.click('#cellSlab');
    assert.match(await page.textContent('#structureStats'),/8 原子/);
    assert.match(await page.textContent('#cellStatus'),/ab—/);
    await openDetails(page,'#viewportTools');
    await page.click('#btnViewXZ');
    await page.click('#viewportTools > summary');
    await clickWorkspaceCommand(page,'#btnConstraints');
    await page.click('#constraintBox');
    assert.equal(await page.getAttribute('#toolBox','aria-pressed'),'true');
    assert.match(await page.textContent('#gestureHint'),/矩形/);
    await page.locator('canvas').scrollIntoViewIfNeeded();
    const box=await page.evaluate(()=>{
      const r=MoleculeVisualizer.App.renderer(), rect=r.canvas.getBoundingClientRect();
      const bottom=Math.min(...r.projectedAtoms.map(a=>a.atom.z));
      const row=r.projectedAtoms.filter(a=>Math.abs(a.atom.z-bottom)<1e-6);
      return {left:rect.x+Math.min(...row.map(a=>a.x))-5,right:rect.x+Math.max(...row.map(a=>a.x))+5,
        top:rect.y+Math.min(...row.map(a=>a.y))-5,bottom:rect.y+Math.max(...row.map(a=>a.y))+5, count:row.length};
    });
    await page.mouse.move(box.left,box.top);
    await page.mouse.down();
    await page.mouse.move(box.right,box.bottom,{steps:5});
    await page.mouse.up();
    await page.click('#constraintAddSelected');
    const indices=()=>page.evaluate(()=>MoleculeVisualizer.Constraints.indices(MoleculeVisualizer.App.getState()));
    const original=await indices();
    assert.equal(original.length,box.count);
    assert.ok(original.length>0 && original.length<8);
    await openInspector(page,'coordinates');
    await page.click('#btnCell');
    await page.fill('#repeatCell','2 1 1');
    await page.click('#cellSuper');
    assert.match(await page.textContent('#structureStats'),/16 原子/);
    assert.deepEqual(await indices(),[...original,...original.map(i=>i+8)]);
    await page.click('#btnUndo');
    assert.deepEqual(await indices(),original);
    assert.match(await page.textContent('#structureStats'),/8 原子/);
    await page.click('#btnRedo');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('molecule-studio-v1') || '{}').atoms?.length===16);
    await page.reload();
    await page.waitForSelector('canvas');
    assert.deepEqual(await indices(),[...original,...original.map(i=>i+8)]);
    assert.deepEqual(errors,[]);
    console.log('NaCl slab, failed input recovery, rectangle fixation, supercell, Undo/Redo and reload passed.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
