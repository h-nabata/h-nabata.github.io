// Run against a Jekyll preview with Playwright installed.
// node scripts/site-review-browser.cjs http://127.0.0.1:4000/
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const origin = new URL(process.argv[2] || 'http://127.0.0.1:4000/').origin;
const tools = ['/molecule-visualizer/', '/grrm-input-check.html', '/reaction-network.html', '/ris-citation.html'];

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:390, height:844}, hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    async function open(path) {
      const response = await page.goto(origin + path, {waitUntil:'domcontentloaded'});
      assert.ok(response.ok(), path);
      assert.equal(await page.locator('main').count(), 1, path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path);
      if (['/', '/search.html', ...tools].includes(path)) {
        assert.deepEqual(await page.evaluate(() =>
          [...document.querySelectorAll('script[src],link[rel="stylesheet"]')].map(e => e.src || e.href)
            .filter(u => new URL(u).origin !== location.origin)), [], path);
      }
    }
    const byId = id => page.locator('#' + id);
    const search = part => byId('site-search-' + part);
    const items = page.locator('#site-search-results li');
    const menu = page.locator('[data-menu-target="menu-main"]');
    await open('/');
    assert.deepEqual(await page.locator('.home-tool-grid a').evaluateAll(links => links.map(a => a.pathname)), tools);
    await menu.tap();
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#menu-main [aria-current="page"]').count(), 1);
    await page.keyboard.press('Escape');
    assert.ok(await byId('menu-main').isHidden());
    assert.ok(await menu.evaluate(el => el === document.activeElement));
    await page.setViewportSize({width:320,height:720});
    await open('/mynote.html');
    await page.locator('[data-menu-target="menu2"]').tap();
    assert.ok(await byId('menu2').isVisible());
    assert.equal(await page.locator('#menu2 a').count(), await page.locator('.note-toc a[href^="#"]').count());
    await menu.tap();
    assert.ok(await byId('menu2').isHidden());
    assert.ok(await byId('menu-main').isVisible());

    let requests = 0, release;
    const delay = new Promise(resolve => { release = resolve; });
    await page.route('**/search-index.json*', async route => {
      ++requests;
      if (requests === 1) return route.fulfill({status:503, body:'unavailable'});
      if (requests === 2) await delay;
      return route.continue();
    });
    await open('/search.html');
    assert.equal(requests, 0);
    await search('scope').selectOption('tool');
    await search('retry').click();
    assert.equal(requests, 2);
    const loaded = page.waitForResponse(r => r.url().includes('/search-index.json'));
    await search('clear').tap();
    release();
    const data = await (await loaded).json();
    await page.waitForTimeout(150);
    assert.equal(await items.count(), 0);
    assert.ok(await search('retry').isHidden());
    await search('scope').selectOption('tool');
    await items.nth(3).waitFor();
    assert.equal(await items.count(), 4);
    const input = search('query');
    await input.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart'));
      el.value = 'ＧＲＲＭ';
      el.dispatchEvent(new InputEvent('input',{isComposing:true}));
    });
    await page.waitForTimeout(200);
    assert.equal(await items.count(), 4);
    await input.dispatchEvent('compositionend');
    await page.waitForFunction(() => new URL(location.href).searchParams.get('q') === 'ＧＲＲＭ');
    assert.equal(await items.first().locator('a').evaluate(e => e.pathname), '/grrm-input-check.html');
    assert.equal(await items.first().locator('mark').first().textContent(), 'GRRM');
    await search('clear').tap();
    await search('scope').selectOption('qiita');
    const expected = data.filter(p => /^\/qiita\/.+\.html$/.test(p.url)).length;
    assert.ok(expected > 50);
    await items.nth(24).waitFor();
    assert.equal(await items.count(), 25);
    await search('more').click();
    assert.equal(await items.count(), 50);
    await search('more').click();
    assert.equal(await items.count(), Math.min(75, expected));
    assert.equal(await search('more').isHidden(), expected <= 75);
    assert.equal(requests, 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await open('/search.html?scope=tool&q=GRRM+入力');
    await items.first().waitFor();
    assert.equal(await search('scope').inputValue(), 'tool');
    assert.equal(await input.inputValue(), 'GRRM 入力');
    assert.equal(await items.first().locator('a').evaluate(e => e.pathname), '/grrm-input-check.html');

    await open('/qiita/?q=ＬＬＭ');
    const cards = page.locator('.mirror-card');
    assert.equal(await cards.count(), expected);
    const filtered = await page.locator('.mirror-card:visible').count();
    assert.ok(filtered > 0 && filtered < expected);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.mirror-category-section')].every(section => {
      const count = section.querySelectorAll('.mirror-card:not([hidden])').length;
      const link = document.querySelector('.mirror-category-nav a[href="#' + section.id + '"]');
      return link.hidden === !count && section.hidden === !count &&
        section.querySelector('h2 small').textContent === '（' + count + '件）';
    })));
    await byId('mirror-query').fill('zzzwontmatch1234');
    assert.equal(await page.locator('.mirror-category-nav a:visible').count(), 0);
    await byId('mirror-query').fill('');
    assert.equal(await page.locator('.mirror-card:visible').count(), expected);

    await page.setViewportSize({width:390,height:844});
    for (const path of [...tools, '/toc.html', '/polymer/chainmodel_derivation.html', '/gallery.html',
      '/chemcraft-tips.html', '/theory-research.html', '/grrm-tips.html', '/qiita/0b99e16b8e0ed4e32a82.html']) {
      await open(path);
    }
    assert.deepEqual(errors, []);
    console.log('Site review passed. Navigation, mobile layout, retry, stale requests, IME, URL state and', expected, 'articles.');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
