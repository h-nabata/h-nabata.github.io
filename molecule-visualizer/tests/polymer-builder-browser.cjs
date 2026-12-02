const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {clickWorkspaceCommand}=require('./workspace-commands.cjs');
async function main(){
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:960}});
    const errors=[];page.on('pageerror',err=>errors.push(err.message));
    await page.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    const snapshot=()=>page.evaluate(()=>MoleculeVisualizer.IO.stateToProjectText(MoleculeVisualizer.App.getState()));
    const before=await snapshot();
    await clickWorkspaceCommand(page,'#btnPolymer');
    await page.locator('#polymerExample').click();
    const first=page.locator('#polymerTemplates textarea').first(),text=await first.inputValue();
    await first.fill(text.replace('X1','H'));
    await page.locator('#polymerRun').click();
    await page.waitForFunction(()=>document.querySelector('#polymerMessage').textContent.includes('X1'));
    assert.equal(await snapshot(),before);
    await first.fill(text);
    await page.locator('#polymerCount').fill('6');
    await page.locator('#polymerSequence').selectOption('alternating');
    await page.locator('#polymerOrientation').selectOption('alternating');
    await page.locator('#polymerTacticity').selectOption('syndiotactic');
    for(const input of await page.locator('#polymerTemplates [data-center]').all())await input.fill('1');
    await page.locator('#polymerRun').click();
    await page.waitForFunction(()=>!document.querySelector('#polymerDialog').open);
    const result=await page.evaluate(()=>{
      const MV=MoleculeVisualizer,state=MV.App.getState();
      const save=MV.IO.parseProject(MV.IO.stateToProjectText(state));
      return [state.atoms.length,state.bonds.length,save.metadata.polymer];
    });
    assert.equal(result[0],20);assert.equal(result[1],19);
    assert.deepEqual(result[2].units.map(u=>[u.label,u.chainRelativeParity===result[2].units[0].chainRelativeParity]),[['A',true],['B',false],['A',true],['B',false],['A',true],['B',false]]);
    assert.deepEqual(result[2].joins.map(j=>j.leftPort+'-'+j.rightPort),['X2-X2','X1-X1','X2-X2','X1-X1','X2-X2']);
    await page.locator('#btnUndo').click();
    assert.equal(await snapshot(),before);
    assert.deepEqual(errors,[]);
    console.log('copolymer browser: validation, worker-based generation, stereochemical plan, join provenance, project and undo passed');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
