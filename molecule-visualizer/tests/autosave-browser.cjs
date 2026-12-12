// Run after scripts/preview.py. Both tabs deliberately share the same origin.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const url = 'http://127.0.0.1:8765/molecule-visualizer/';

(async()=>{
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({viewport:{width:390,height:844}});
    const errors = [];
    async function openEditor() {
      const page = await context.newPage();
      page.on('pageerror', e=>errors.push(e.message));
      await page.goto(url);
      await page.waitForSelector('#viewer canvas');
      return page;
    }
    const source = await openEditor(), stale = await openEditor();
    const saved = () => source.evaluate(()=>JSON.parse(localStorage.getItem('molecule-studio-v1')));
    await source.fill('#dataText','Ne 0 0 0');
    await source.click('#dataApply');
    await stale.waitForSelector('#saveState button');
    assert.equal((await saved()).atoms[0].element,'Ne');
    assert.ok(await stale.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await stale.fill('#dataText','He 0 0 0');
    await stale.click('#dataApply');
    stale.once('dialog',dialog=>dialog.dismiss());
    await stale.click('#saveState button');
    await stale.goto('about:blank');
    assert.equal((await saved()).atoms[0].element,'Ne');
    await stale.goto(url);
    await stale.waitForSelector('#viewer canvas');
    assert.match(await stale.inputValue('#dataText'),/^Ne\s/m);
    await source.fill('#dataText','Xe 0 0 0');
    await source.click('#dataApply');
    await stale.waitForSelector('#saveState button');
    await stale.fill('#dataText','O 1 0 0');
    await stale.click('#dataApply');
    stale.once('dialog',dialog=>dialog.accept());
    await stale.click('#saveState button');
    assert.equal((await saved()).atoms[0].element,'O');
    await stale.fill('#dataText','He incomplete');
    await stale.click('#dataReset');
    assert.equal(await stale.inputValue('#previousXYZDraft'),'He incomplete');
    assert.ok(await stale.locator('#previousXYZDraftPanel').isVisible());
    assert.deepEqual(errors,[]);
    console.log('Mobile cross-tab project save, stale pagehide, explicit takeover and recovery of unapplied coordinates passed.');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
