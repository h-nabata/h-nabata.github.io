import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderCSL, sanitizeHTML, htmlToLatex, validateStyleXML } from '../../assets/ris-citation/citation-renderer.mjs';
import { STYLE_REGISTRY, STYLES, DEMO_RIS } from '../../assets/ris-citation/citation-data.mjs';
import { convertRequest } from '../../assets/ris-citation/citation-worker.mjs';

function article() {
  return {
    id: 'pbe', type: 'article-journal',
    author: [{ family: 'Perdew', given: 'John P.' }, { family: 'Burke', given: 'Kieron' }, { family: 'Ernzerhof', given: 'Matthias' }],
    title: 'Generalized Gradient Approximation Made Simple',
    'container-title': 'Physical Review Letters', 'container-title-short': 'Phys. Rev. Lett.',
    issued: { 'date-parts': [[1996]] }, volume: '77', issue: '18', page: '3865-3868',
    DOI: '10.1103/PhysRevLett.77.3865',
  };
}

test('ACS exact text and typography', () => {
  const result = renderCSL([article()]).formats;
  assert.equal(result.text.text, '(1) Perdew, J. P.; Burke, K.; Ernzerhof, M. Generalized Gradient Approximation Made Simple. Phys. Rev. Lett. 1996, 77 (18), 3865–3868. https://doi.org/10.1103/PhysRevLett.77.3865');
  assert.match(result.html.text, /<b>1996<\/b>/);
  assert.match(result.html.text, /<i>77<\/i>/);
  assert.match(result.latex.text, /\\textbf\{1996\}/);
  assert.match(result.latex.text, /3865--3868/);
});

test('Nature exact text', () => {
  assert.equal(renderCSL([article()], { style: 'nature' }).formats.text.text, '1. Perdew, J. P., Burke, K. & Ernzerhof, M. Generalized Gradient Approximation Made Simple. Phys. Rev. Lett. 77, 3865–3868 (1996).');
});

test('RSC title variants and exact author order', () => {
  assert.equal(renderCSL([article()], { style: 'rsc' }).formats.text.text, '1 J. P. Perdew, K. Burke and M. Ernzerhof, Phys. Rev. Lett., 1996, 77, 3865–3868.');
  assert.match(renderCSL([article()], { style: 'rsc-titles' }).formats.text.text, /Generalized Gradient/);
});

test('AIP exact quoted title', () => {
  assert.equal(renderCSL([article()], { style: 'aip' }).formats.text.text, '1 J.P. Perdew, K. Burke, and M. Ernzerhof, “Generalized Gradient Approximation Made Simple,” Phys. Rev. Lett. 77(18), 3865–3868 (1996).');
});

test('all nine presets return three formats and stable IDs', () => {
  assert.equal(Object.keys(STYLE_REGISTRY).length, 9);
  for (const style of Object.keys(STYLE_REGISTRY)) {
    const result = renderCSL([article()], { style });
    assert.deepEqual(result.warnings, []);
    for (const format of ['text', 'html', 'latex']) {
      assert.deepEqual(result.formats[format].entry_ids, ['pbe']);
      assert.match(result.formats[format].text, /Perdew/);
    }
  }
});

test('Nature truncates six authors while Science preserves all', () => {
  const item = article();
  item.author = Array.from({ length: 6 }, (_, i) => ({ family: `Author${i}`, given: 'Alice' }));
  assert.match(renderCSL([item], { style: 'nature' }).formats.text.text, /et al\./);
  assert.doesNotMatch(renderCSL([item], { style: 'nature' }).formats.text.text, /Author5/);
  assert.match(renderCSL([item], { style: 'science' }).formats.text.text, /Author5/);
});

test('Harvard sorting, year suffixes, and DOI association survive reordered entries', () => {
  const z = { ...article(), id: 'z', author: [{ family: 'Zed', given: 'Zelda' }], DOI: '10.1234/z' };
  const a = { ...article(), id: 'a', author: [{ family: 'Abel', given: 'Ada' }], DOI: '10.1234/a' };
  const a2 = { ...a, id: 'a2', title: 'A second work', DOI: '10.1234/a2' };
  const result = renderCSL([z, a, a2], { style: 'elsevier-harvard', doi: 'always' }).formats.text;
  assert.deepEqual(result.entry_ids, ['a', 'a2', 'z']);
  assert.match(result.entries[0], /1996a/);
  assert.match(result.entries[1], /1996b/);
  assert.match(result.entries[2], /10\.1234\/z/);
});

test('leading-zero article IDs are retained', () => {
  assert.match(renderCSL([{ ...article(), page: '074111' }], { style: 'aip' }).formats.text.text, /074111/);
});

test('DOI overrides do not mutate original metadata or duplicate resolver URLs', () => {
  const item = article(), before = structuredClone(item);
  assert.doesNotMatch(renderCSL([item], { doi: 'omit' }).formats.text.text, /10\.1103/);
  for (const style of ['acs', 'nature']) assert.equal(renderCSL([item], { style, doi: 'always' }).formats.text.text.match(/10\.1103/g).length, 1);
  assert.deepEqual(item, before);
});

test('reserved DOI suffix characters are path encoded without losing original DOI', () => {
  const item = { ...article(), DOI: '10.1234/a?b#c%d' };
  for (const style of ['acs', 'nature']) {
    const text = renderCSL([item], { style, doi: 'always' }).formats.text.text;
    assert.match(text, /https:\/\/doi\.org\/10\.1234\/a%3Fb%23c%25d/);
    assert.equal(text.match(/doi\.org/g).length, 1);
  }
  assert.equal(item.DOI, '10.1234/a?b#c%d');
});

test('title omission affects articles but preserves book titles', () => {
  const book = { ...article(), id: 'book', type: 'book', title: 'Physical Chemistry', publisher: 'Oxford' };
  const result = renderCSL([article(), book], { title: 'omit' });
  assert.doesNotMatch(result.formats.text.entries[0], /Generalized Gradient/);
  assert.match(result.formats.text.entries[1], /Physical Chemistry/);
  assert.ok(result.warnings.length);
});

test('corporate author is rendered as a literal name', () => {
  const item = { ...article(), author: [{ literal: 'World Health Organization' }] };
  assert.match(renderCSL([item]).formats.text.text, /World Health Organization\./);
});

test('RSC advance articles produce an actionable warning', () => {
  const item = article(); delete item.page;
  assert.ok(renderCSL([item], { style: 'rsc' }).warnings.some(w => w.includes('年を省略')));
});

test('chemistry markup preserves subscript and nocase text', () => {
  const item = { ...article(), title: 'CO<sub>2</sub> & <span class="nocase">ωB97M-V</span>' };
  const result = renderCSL([item]).formats;
  assert.match(result.html.text, /CO<sub>2<\/sub>/);
  assert.match(result.html.text, /&amp;/);
  assert.match(result.html.text, /ωB97M-V/);
  assert.match(result.latex.text, /CO\\textsubscript\{2\}/);
});

test('HTML injection is inert even for malformed tag and attribute payloads', () => {
  const attacks = [
    '<script>alert(1)</script><img src=x onerror=alert(1)>',
    '<svg><a xlink:href="javascript:alert(1)">X</a></svg>',
    '<i onclick="alert(1)" style="background:url(https://bad.test/x)">X</i>',
    '<a href="java&#x73;cript:alert(1)">X</a>',
    '<a href="https://good.test/x" onclick="evil()">X</a>',
    '<math><mtext><table><mglyph><style><!--</style><img src=x onerror=alert(1)>',
    '<i title="> <script>">Y</i>',
    '<span style="font-style:italic; background-image: url(https://bad.test)">Y</span>',
  ];
  for (const source of attacks) {
    const result = sanitizeHTML(source);
    assert.doesNotMatch(result, /<(?:script|img|svg|math|style|table|mglyph)\b/i);
    assert.doesNotMatch(result, /<[^>]+\bon(?:click|error)\s*=/i);
    assert.doesNotMatch(result, /href="(?:javascript|data):/i);
    assert.doesNotMatch(result, /style="[^"<>]*(?:url\(|background)/i);
  }
  const rendered = renderCSL([{ ...article(), title: attacks[0] }]).formats.html.text;
  assert.doesNotMatch(rendered, /<script|<img/i);
  assert.match(rendered, /&lt;script&gt;/i);
});

test('special TeX characters are escaped and literal input cannot execute TeX', () => {
  assert.equal(htmlToLatex('<i>A&amp;B</i> 50% $x_1$ #2 {C} ~ \\ <sup>2</sup>'), String.raw`\textit{A\&B} 50\% \$x\_1\$ \#2 \{C\} \textasciitilde{} \textbackslash{} \textsuperscript{2}`);
  assert.equal(htmlToLatex('\\input{secrets}'), String.raw`\textbackslash{}input\{secrets\}`);
});

test('all bundled XML styles also work as custom independent styles', () => {
  for (const style of Object.keys(STYLES)) {
    assert.equal(renderCSL([article()], { customStyleXml: STYLES[style] }).formats.text.text,
      renderCSL([article()], { style }).formats.text.text);
  }
});

test('dependent, malformed, entity-containing, and oversized styles fail closed', () => {
  const dependent = '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info><link rel="independent-parent" href="https://www.zotero.org/styles/nature"/></info></style>';
  assert.throws(() => validateStyleXML(dependent), /独立型CSL.*nature/);
  assert.throws(() => validateStyleXML('<style xmlns="http://purl.org/net/xbiblio/csl"><bibliography></style>'), /一致/);
  assert.throws(() => validateStyleXML('<!DOCTYPE style [<!ENTITY x SYSTEM "file:///x">]>' + STYLES.nature), /DOCTYPE/);
  assert.throws(() => validateStyleXML(' '.repeat(256 * 1024) + STYLES.nature), /256 KiB/);
});

test('duplicate IDs are rejected', () => {
  assert.throws(() => renderCSL([article(), article()]), /重複/);
});

test('worker end-to-end conversion returns all formats and normalized JSON', () => {
  const result = convertRequest({ id: 42, source: DEMO_RIS, style: 'acs' });
  assert.equal(result.id, 42);
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[1].page, '074111');
  assert.equal(result.items[2].author.length, 9);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.formats.latex.text, /\\textbf\{2000\}/);
  assert.equal(JSON.parse(result.formats['csl-json'].text).length, 3);
});

test('worker rejects invalid input and enforces document/byte limits', () => {
  assert.equal(convertRequest({ id: 1, source: 'not RIS' }).ok, false);
  const huge = convertRequest({ id: 2, source: 'X'.repeat(2 * 1024 * 1024 + 1) });
  assert.equal(huge.ok, false);
  assert.match(huge.diagnostics[0].message, /2 MiB/);
  const tooMany = convertRequest({ id: 3, source: 'TY  - JOUR\nTI  - x\nER  -\n'.repeat(501) });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.diagnostics[0].message, /500/);
});

test('worker preserves article number when C7 and a conflicting EP coexist', () => {
  const source = 'TY  - JOUR\nAU  - Doe, Jane\nTI  - Article\nJO  - Journal\nJA  - J.\nPY  - 2020\nSP  - 074111\nC7  - 074111\nEP  - 12\nER  -\n';
  const result = convertRequest({ id: 4, source, style: 'acs' });
  assert.equal(result.ok, true);
  assert.match(result.formats.text.text, /074111/);
  assert.doesNotMatch(result.formats.text.text, /074112/);
  assert.ok(result.diagnostics.some(d => d.code === 'article_number_end_page_conflict'));
});
