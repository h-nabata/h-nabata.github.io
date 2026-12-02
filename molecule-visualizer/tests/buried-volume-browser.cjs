const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {openDetails} = require('./workspace-commands.cjs');

async function main() {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1340,height:1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    await page.evaluate(() => MoleculeVisualizer.App.loadText('3\nTest centered octant\nFe 7 -4 3\nC 8.2 -2.85 4.1\nH 5.4 -4 3\n'));
    await openDetails(page,'#buriedVolumeTools');
    assert.equal(await page.locator('#buriedVolumeRun').isDisabled(),true);
    const center = await page.evaluate(() => {
      const renderer=MoleculeVisualizer.App.renderer();renderer.draw();
      const {x,y}=renderer.projectedAtoms.find(atom => atom.index===1);
      return {x,y};
    });
    await page.locator('#viewer canvas').click({position:center});
    assert.match(await page.locator('#buriedVolumeCenter').textContent(),/1 Fe/);
    await page.locator('#buriedVolumeRegion').selectOption('octant');
    await page.locator('#buriedVolumeScale').fill('0.35');
    await page.locator('#buriedVolumeStep').fill('0.05');

    const overlay = () => page.evaluate(() => {
      const {BuriedVolumeUI,App}=MoleculeVisualizer;
      return BuriedVolumeUI.overlayFor(App.getDisplayedState());
    });
    assert.deepEqual((await overlay()).origin,[7,-4,3]);
    assert.equal((await overlay()).region,'octant');
    const labels = () => page.evaluate(() => {
      const renderer=MoleculeVisualizer.App.renderer(), items=[], fillText=renderer.ctx.fillText;
      renderer.ctx.fillText=function(text,...args){items.push(text);return fillText.call(this,text,...args);};
      try {renderer.draw();} finally {renderer.ctx.fillText=fillText;}
      return items;
    });
    assert.ok((await labels()).includes('Z′'),'local axis is drawn in the main renderer');
    await page.locator('#buriedVolumeAxes').uncheck();
    assert.equal(await overlay(),null);
    assert.equal((await labels()).includes('Z′'),false);
    await page.locator('#buriedVolumeAxes').check();

    const run = async () => {
      await page.locator('#buriedVolumeRun').click();
      await page.waitForFunction(() => document.querySelector('#buriedVolumeResult').textContent.includes('Å³'));
      const output = await page.locator('#buriedVolumeResult').textContent();
      assert.match(output,/^\d+\.\d{2} %（[\d.]+ \/ [\d.]+ Å³）$/);
      return Number(output.split(' ')[0]);
    };
    const octant=await run();
    assert.ok(octant>3.8 && octant<4.1,`analytic octant predicts 3.93%, obtained ${octant}%`);
    await page.locator('#buriedVolumeRotateZ').fill('180');
    assert.equal(await page.locator('#buriedVolumeResult').textContent(),'');
    assert.equal(await run(),0,'rotating the local octant to the opposite side excludes the carbon sphere');

    const scene = () => page.evaluate(() => {
      const {App}=MoleculeVisualizer, renderer=App.renderer(), s=App.getState();
      return {atoms:s.atoms, bonds:s.bonds, selected:[...s.selectedAtomIds], orientation:renderer.orientation,
        zoom:renderer.zoom, showAxes:s.viewSettings.showAxes};
    });
    const before=await scene();
    const sectors=page.locator('#buriedVolumeSectors tbody tr');
    assert.equal(await sectors.count(),8);
    assert.deepEqual(await sectors.first().locator('td').allTextContents(),['+X′ +Y′ +Z′','0.00','0.000','22.449']);
    assert.ok((await sectors.locator('td:nth-child(2)').allTextContents()).some(n=>Number(n)>3.8));
    await page.locator('#buriedVolumeMap').check();await run();
    assert.equal(await page.locator('#buriedVolumeMapOutput').isVisible(),true);
    assert.ok(await page.locator('#buriedVolumeMapCanvas').evaluate(c=>{
      const {data}=c.getContext('2d').getImageData(50,16,247,250);
      return data.some((v,i)=>i%4===3&&v>0);
    }));
    const canvas=page.locator('#viewer canvas');
    await canvas.scrollIntoViewIfNeeded();
    const tip=await canvas.evaluate(c=>{
      const renderer=MoleculeVisualizer.App.renderer();renderer.draw();
      const r=c.getBoundingClientRect();
      const point=renderer.buriedVolumeTips.find(p=>p.x>12&&p.x<r.width-100&&p.y>12&&p.y<r.height-100);
      return point&&{x:r.left+point.x,y:r.top+point.y};
    });
    assert.ok(tip,'visible draggable projected handle');
    await page.mouse.move(tip.x,tip.y);
    assert.equal(await canvas.evaluate(c=>c.style.cursor),'grab');
    const initialAxes=(await overlay()).axes;
    await page.mouse.down();await page.mouse.move(tip.x+45,tip.y+62,{steps:8});await page.mouse.up();
    assert.notDeepEqual((await overlay()).axes,initialAxes);
    assert.deepEqual(await scene(),before,'main-canvas handle rotates the split sphere without touching the scene');
    assert.equal(await sectors.count(),0);
    assert.equal(await page.locator('#buriedVolumeMapOutput').isVisible(),false);
    await page.locator('#buriedVolumeMap').uncheck();
    await page.locator('#buriedVolumeRotateX').fill('0');
    await page.locator('#buriedVolumeRotateY').fill('0');
    await page.locator('#buriedVolumeRotateZ').fill('180');
    const widget=page.locator('#buriedVolumeOrientation');
    await widget.scrollIntoViewIfNeeded();
    const box=await widget.boundingBox(), cx=box.x+box.width/2, cy=box.y+box.height/2;
    await page.mouse.move(cx,cy);await page.mouse.down();await page.mouse.move(cx+22,cy+15,{steps:5});await page.mouse.up();
    assert.notEqual(await page.locator('#buriedVolumeRotateY').inputValue(),'0');
    assert.equal(await page.locator('#buriedVolumeResult').textContent(),'');
    await widget.press('Shift+ArrowRight');
    assert.notEqual(await page.locator('#buriedVolumeRotateZ').inputValue(),'180');
    assert.deepEqual(await scene(),before,'local orientation does not change molecule, camera, selection or world axes');
    assert.deepEqual((await overlay()).origin,[7,-4,3]);

    await page.locator('#buriedVolumeRegion').selectOption('sphere');
    const heavyOnly=await run();
    assert.ok(Math.abs(8*heavyOnly-octant)<=.05);
    await page.locator('#buriedVolumeHydrogen').check();
    assert.ok(await run()>heavyOnly);
    const result = page.locator('#buriedVolumeResult');
    await page.evaluate(() => {
      const {App,EnergyProfile,Periodic}=MoleculeVisualizer, base=Periodic.snapshot(App.getState());
      EnergyProfile.set({title:'Buried volume preview',kind:'path',energies:[0,1],base:()=>base,
        positions:i=>base.atoms.map(({x,y,z},j)=>[x+(j===1?3*i:0),y,z])});
      EnergyProfile.select(1);
    });
    assert.equal(await result.textContent(),'','a moved ligand must invalidate the base-geometry result');
    await run();
    await page.evaluate(()=>MoleculeVisualizer.EnergyProfile.reset());
    assert.equal(await result.textContent(),'','restoring inputs must invalidate a result measured on the preview');
    await run();
    await page.evaluate(() => {
      const {App,VibrationUI}=MoleculeVisualizer,s=App.getState();
      VibrationUI.set({status:'completed',schema:'molecule-vibrations/1',spectrum:'imported',
        symbols:s.atoms.map(a=>a.element),positions:s.atoms.map(a=>[a.x,a.y,a.z]),
        units:{frequency:'cm^-1',quantum:'meV'},frequenciesCM:[100],quantaMEV:[12.4],
        imaginary:[false],modes:[[[0,0,0],[1,0,0],[0,0,0]]]},s,'Test');
      VibrationUI.show();
      document.querySelector('#vibrationPlay').click();
    });
    await page.waitForFunction(()=>document.querySelector('#buriedVolumeResult').textContent==='');
    assert.ok(await page.evaluate(()=>MoleculeVisualizer.App.renderer().previewOnly));
    await page.evaluate(()=>MoleculeVisualizer.VibrationUI.restore());
    await run();
    await page.locator('#btnClearSel').click();
    assert.equal(await page.locator('#buriedVolumeResult').textContent(),'');
    assert.equal(await overlay(),null);
    assert.deepEqual(errors,[]);

    const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await mobile.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await openDetails(mobile,'#buriedVolumeTools');
    const touchWidget=mobile.locator('#buriedVolumeOrientation');await touchWidget.scrollIntoViewIfNeeded();
    const touchBox=await touchWidget.boundingBox(), x=touchBox.x+touchBox.width/2, y=touchBox.y+touchBox.height/2;
    const rim=Math.min(touchBox.width,touchBox.height)*.3;
    const touch=await mobile.context().newCDPSession(mobile);
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+rim,y}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+rim}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.ok(Math.abs(Number(await mobile.locator('#buriedVolumeRotateZ').inputValue()))>70,'mobile rim drag should roll the local frame');
    assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    console.log('Buried volume: actual selected center, analytic sphere/octant, local mouse/touch/keyboard, main renderer axes, H inclusion and invalidation passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
