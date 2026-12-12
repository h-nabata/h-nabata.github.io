// Run with node scripts/reaction-network-browser.cjs after installing Playwright Chromium.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.join(__dirname, '..');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(15000);
    const errors=[], requests=[];
    page.on('pageerror', e => errors.push(e.message));
    const [,metadata,body] = readFileSync(path.join(root,'reaction-network.html'),'utf8').split('---');
    await page.setContent('<!DOCTYPE html><meta charset="utf-8">' + body.split('<script')[0]);
    for (const name of ['stylesheet.css','assets/grrm-tools.css'])
      await page.addStyleTag({path:path.join(root,name)});
    await page.addStyleTag({content:metadata.match(/<style>([^]*?)<\/style>/)[1]});
    await page.addScriptTag({path:path.join(root,'assets/reaction-network.js')});
    page.on('request', req => requests.push(req.url()));
    const field = name => page.locator('#network-' + name);
    const text = name => field(name).textContent();
    const upload = (kind,data) => field(kind+'-file').setInputFiles({
      name:'trial_'+kind+'.cysdat',mimeType:'text/plain',buffer:Buffer.from(data)
    });
    const draw = () => field('draw').click();
    const node=field('node-text'), edge=field('edge-text');
    await page.locator('.network-paste summary').click();
    await upload('node','\uFEFF# comment\r\n# ID Label\r\nEQ001 A\r\nEQ2 B\r\nEQ3 C');
    await page.waitForFunction(()=>document.querySelector('#network-node-text').value.includes('A'));
    await node.fill((await node.inputValue()).replace('EQ2 B','EQ2 edited'));
    await upload('edge','TS,Source,Target,Smaller Ea\n0,1,2,-3.0D-01\n1,2,3,.4\n2,1,3,');
    await draw();
    assert.equal(await page.locator('.network-node').count(),3);
    assert.equal(await field('node-id-col').inputValue(),'0');
    assert.equal(await field('edge-source-col').inputValue(),'1');
    assert.equal(await field('edge-target-col').inputValue(),'2');
    assert.equal(await field('ea-filter').inputValue(),'0.4');
    assert.match(await text('svg'),/edited/);
    assert.match(await text('stats'),/3 \/ 3 件/);
    assert.match(await text('stats'),/連結成分 1/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await field('ea-filter').evaluate(e=>{e.value=e.min;e.dispatchEvent(new Event('input'));});
    assert.equal(await text('ea-value'),'-0.3');
    assert.equal(await page.locator('.network-edge:visible').count(),2);
    await field('show-unknown').uncheck();
    assert.match(await text('stats'),/1 \/ 3 件/);
    assert.match(await text('stats'),/連結成分 2/);
    await field('zoom-in').click();
    assert.notEqual(await field('svg').getAttribute('viewBox'),'0 0 1200 800');
    const pending=page.waitForEvent('download');
    await field('save-svg').click();
    const doc=readFileSync(await (await pending).path(),'utf8');
    assert.equal((doc.match(/class="network-edge"/g)||[]).length,1);
    assert.doesNotMatch(doc,/filtered/);
    const saved=await browser.newPage();
    await saved.goto('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(doc));
    assert.equal(await saved.locator('parsererror').count(),0);
    assert.equal(await saved.locator('svg').getAttribute('viewBox'),'0 0 1200 800');
    assert.notEqual(await saved.locator('.network-edge').evaluate(e=>getComputedStyle(e).stroke),'none');
    await saved.close();

    await field('edge-target-col').selectOption('1');
    assert.ok(await field('view').isHidden());
    await draw();
    assert.match(await text('status'),/同じ列/);
    await node.fill('');
    assert.ok(await field('mapping').isHidden());
    assert.equal(await page.locator('.network-edge').count(),0);
    await node.fill('ID,Label\n0,"zero, ""start"""\nEQ00,duplicate\n,empty\nEQ_B,B');
    await edge.fill('source,target,Ea\n0,EQ_B,1e309\nEQ_B,0,1D-\n0,0,42\n0,M,7.1\nM,EQ_B,TS7\n0,,0');
    await draw();
    assert.match(await text('svg'),/zero, "start"/);
    assert.match(await text('stats'),/EQノード 3 件/);
    assert.match(await text('stats'),/5 \/ 5 件/);
    assert.match(await text('stats'),/Ea不明 3 件/);
    assert.match(await text('status'),/重複ID.*3行目/);
    assert.match(await text('status'),/ID欠落.*4行目/);
    assert.match(await text('status'),/端点欠落.*7行目/);
    assert.match(await text('status'),/端点 1件/);
    const paths=await page.locator('path.network-edge').evaluateAll(es=>es.map(e=>e.getAttribute('d')));
    assert.equal(new Set(paths).size,3);
    assert.ok(paths.every(d=>!d.includes('NaN')));
    await node.fill('ID,Label\n1,"invalid');
    assert.match(await text('status'),/2行目の引用符/);
    assert.ok(await field('view').isHidden());
    await edge.fill('0\n1');
    await node.fill('EQ1\nEQ2');
    assert.match(await text('status'),/別々の列/);
    await edge.fill('EQ1\tEQ2');
    await draw();
    assert.equal(await field('ea-filter').isDisabled(),true);
    await field('node-header').selectOption('yes');
    await field('edge-header').selectOption('no');
    assert.equal(await field('view').isHidden(),true);
    assert.match(await text('status'),/NODE 1行（見出しあり）/);
    // Do not overwrite pasted text when the previously chosen file finishes loading.
    await page.evaluate(()=>{
      const original=File.prototype.text;
      File.prototype.text=function(){
        File.prototype.text=original;
        return new Promise(resolve=>{ window.releaseFile=()=>resolve('old\nfile'); });
      };
    });
    await upload('node','old file');
    await node.fill('new text');
    await page.evaluate(()=>window.releaseFile());
    assert.equal(await node.inputValue(),'new text');
    await field('node-header').selectOption('no');
    const n=1000;
    await node.fill(Array.from({length:n},(_,i)=>'EQ'+i).join('\n'));
    await edge.fill(Array.from({length:n-1},(_,i)=>[i,i+1,i%2].join(' ')).join('\n'));
    await field('edge-ea-col').selectOption('2');
    await draw();
    assert.match(await text('stats'),/連結成分 1$/);
    await field('ea-filter').evaluate(e=>{e.value='0';e.dispatchEvent(new Event('input'));});
    assert.match(await text('stats'),/連結成分 500$/);
    // Zoom about the pointer in a portrait viewport with letterboxing.
    const delta=await field('svg').evaluate(svg=>{
      const point=svg.querySelector('.network-node');
      const pos=()=>new DOMPoint(0,0).matrixTransform(point.getScreenCTM());
      const start=pos();
      svg.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,clientX:start.x,clientY:start.y}));
      const end=pos();
      return Math.hypot(end.x-start.x,end.y-start.y);
    });
    assert.ok(delta<.3,'zoom keeps the point under the cursor in place');
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests,[]);
    console.log('Network input edits, mappings, decimal Ea, diagnostics, SVG, multiple paths and mobile layout passed.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
