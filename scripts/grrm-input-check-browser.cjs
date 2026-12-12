// Run locally without Jekyll, or set GRRM_TEST_URL to exercise the generated page.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.join(__dirname, '..');

(async () => {
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage({viewport: {width:390,height:844}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (process.env.GRRM_TEST_URL) {
      await page.goto(process.env.GRRM_TEST_URL);
    } else {
      const html = readFileSync(path.join(root, 'grrm-input-check.html'), 'utf8')
        .split('---')[2].split('<script')[0].replace(/{% for sample[^]*?{% endfor %}/g,'');
      await page.setContent('<!doctype html><meta charset="utf-8">' + html);
      for (const css of ['stylesheet.css','assets/grrm-tools.css']) await page.addStyleTag({path:path.join(root,css)});
      await page.addScriptTag({path:path.join(root,'assets/grrm-input-check.js')});
    }
    const text = page.locator('#grrm-input-text');
    const results = page.locator('#grrm-check-results');
    const selectedText = () => text.evaluate(t=>t.value.slice(t.selectionStart,t.selectionEnd));
    const requests = [];
    page.on('request', request=>requests.push(request.url()));
    const lines = ['# MC-AFIR/HF/STO-3G','','0 1','O 0 0 0','Options','GauProc = 0',
      'Add Interaction','Fragm.1 = 1','1 2','GAMMA = 100','END'];
    await page.setInputFiles('#grrm-input-file', {
      name:'test.com',mimeType:'text/plain',buffer:Buffer.from(lines.join('\r\n'))
    });
    await page.waitForFunction(()=>document.getElementById('grrm-input-text').value.includes('GAMMA'));
    await text.press('Control+Enter');
    await results.getByRole('button',{name:/^エラー候補/}).click();
    assert.equal(await results.locator('li.warning').count(),0);
    await results.getByRole('button',{name:'9行目を選択',exact:true}).click();
    assert.equal(await selectedText(),'1 2');
    await results.getByRole('button',{name:/^要確認/}).click();
    await results.getByRole('button',{name:'6行目を選択',exact:true}).click();
    assert.equal(await selectedText(),'GauProc = 0');
    await text.fill(['# MIN/HF/STO-3G','','0 1','O 0 0 0','Options', ...Array(108).fill('GauProc=-1')].join('\n'));
    assert.ok(await results.isHidden());
    await page.click('#grrm-check-run');
    assert.equal(await results.locator('li').count(),50);
    await results.getByRole('button',{name:/^次の/}).click();
    assert.equal(await results.locator('li').count(),100);
    await results.locator('li').last().locator('.check-line').click();
    assert.ok(await text.evaluate(t=>t.scrollTop>0));
    assert.equal(await selectedText(),'GauProc=-1');
    await page.click('#grrm-check-clear');
    assert.equal(await text.inputValue(),'');
    assert.ok(await results.isHidden());
    assert.deepEqual(requests,[]);
    assert.deepEqual(errors,[]);
    console.log('GRRM browser checks passed: CRLF, keyboard, filters, line selection, large results, clear, local only.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
