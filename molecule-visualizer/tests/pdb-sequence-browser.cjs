const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {pdb}=require('./pdb-sequence-fixture.cjs');
const {openDetails,openInspector}=require('./workspace-commands.cjs');
const url='http://127.0.0.1:8765/molecule-visualizer/';
async function openFile(page,name,contents){
  const chooser=page.waitForEvent('filechooser');
  await page.locator('#btnOpen').click();
  await (await chooser).setFiles({name,mimeType:'text/plain',buffer:Buffer.from(contents)});
}
const selected=page=>page.evaluate(()=>{
  const state=MoleculeVisualizer.App.getState();
  return [...state.selectedAtomIds].map(id=>state.atoms.findIndex(a=>a.id===id));
});
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:1000}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(url);
    await page.locator('#viewer canvas').waitFor();
    assert.equal(await page.locator('#pdbSequencePanel').isVisible(),false);
    await openFile(page,'sequence-fixture.pdb',pdb);
    await openInspector(page,'editing');
    await openDetails(page,'#pdbSequencePanel');
    const a=page.getByRole('button',{name:'鎖 A · SEQRES 1 · DA · 残基 10',exact:true});
    const gap=page.getByRole('button',{name:'鎖 A · SEQRES 2 · DT · 選択できる座標なし',exact:true});
    const c=page.getByRole('button',{name:'鎖 A · SEQRES 3 · DC · 残基 10A',exact:true});
    const u=page.getByRole('button',{name:'鎖 A · SEQRES 4 · PSU · 残基 20',exact:true});
    assert.equal(await gap.isDisabled(),true);
    await a.click();
    assert.deepEqual(await selected(page),[0,1]);
    assert.equal(await a.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await page.evaluate(()=>[...MoleculeVisualizer.App.renderer().state.selectedAtomIds]),
      await page.evaluate(()=>[...MoleculeVisualizer.App.getState().selectedAtomIds]));
    await c.click({modifiers:['Shift']});
    assert.deepEqual(await selected(page),[0,1,2]);
    assert.equal(await c.getAttribute('aria-pressed'),'true');
    await a.click({modifiers:['Shift']});
    assert.deepEqual(await selected(page),[2]);
    await u.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await selected(page),[3]);
    assert.equal(await u.getAttribute('aria-pressed'),'true');
    const repeated=page.getByRole('button',{name:'鎖 T · SEQRES 1 · G · 選択できる座標なし',exact:true});
    assert.equal(await repeated.isDisabled(),true);
    await page.getByRole('button',{name:'鎖 T · G · 残基 -1',exact:true}).click();
    assert.deepEqual(await selected(page),[5]);
    await page.locator('#frameNext').click();
    await a.click();
    assert.deepEqual(await selected(page),[0]);
    assert.equal(await gap.isDisabled(),true);
    // Ordinary PDB import/control path is now tested. Swapping to another format
    // must clear both the displayed sequence and its old residue handlers.
    await openFile(page,'different.xyz','1\nAnother format\nC 0 0 0\n');
    await page.locator('#pdbSequencePanel').waitFor({state:'hidden'});
    assert.deepEqual(await selected(page),[]);
    assert.deepEqual(errors,[]);
    console.log('PDB import, residue/renderer selection, missing residues, alternate conformer, keyboard, model change and clearing passed');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
