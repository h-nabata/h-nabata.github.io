import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBibTeX } from '../../assets/ris-citation/bibtex-parser.mjs';
import { parseRIS } from '../../assets/ris-citation/ris-parser.mjs';
import { renderCSL, STYLE_REGISTRY } from '../../assets/ris-citation/citation-renderer.mjs';
import { DEMO_BIBTEX } from '../../assets/ris-citation/bibtex-samples.mjs';
import { DEMO_RIS } from '../../assets/ris-citation/citation-data.mjs';

const article = (extra = '') => `@article{paper, author={Doe, Jane and Smith, John}, title={A chemical study}, journal={Journal of Examples}, shortjournal={J. Ex.}, year=2024, volume=12, number=3, pages={101--109}, doi={10.1234/example}${extra ? ',' + extra : ''}}`;
const errors = result => result.diagnostics.filter(entry => entry.severity === 'error');
function success(source, options) { const result = parseBibTeX(source, options); assert.deepEqual(errors(result), []); return result; }

test('BibTeX article fields are converted without numeric coercion', () => {
  const item = success(article()).items[0];
  assert.equal(item.type, 'article-journal');
  assert.equal(item.title, 'A chemical study');
  assert.equal(item['container-title'], 'Journal of Examples');
  assert.equal(item['container-title-short'], 'J. Ex.');
  assert.deepEqual(item.author, [{ family: 'Doe', given: 'Jane' }, { family: 'Smith', given: 'John' }]);
  assert.deepEqual(item.issued, { 'date-parts': [[2024]] });
  assert.equal(item.page, '101-109');
  assert.equal(item.volume, '12');
  assert.equal(item.issue, '3');
  assert.equal(item.DOI, '10.1234/example');
  assert.equal(item['citation-label'], 'paper');
});
for (const style of Object.keys(STYLE_REGISTRY)) test(`Real BibTeX demo matches RIS text in ${style}`, () => {
  const bibtex = success(DEMO_BIBTEX).items;
  const ris = parseRIS(DEMO_RIS).items;
  assert.equal(renderCSL(bibtex, { style }).formats.text.text, renderCSL(ris, { style }).formats.text.text);
});
test('String macros, concatenation, month macros, quoted values and final comma', () => {
  const item = success('@string{j = "Journal of " # {Examples},}\n@article(x,author="Doe, Jane",title={Study}, journal=j, year=2024, month=jan, pages=074111,)').items[0];
  assert.equal(item['container-title'], 'Journal of Examples');
  assert.deepEqual(item.issued, { 'date-parts': [[2024, 1]] });
  assert.equal(item.page, '074111');
});
test('Multiline comments and comment-line @entries never produce phantom items', () => {
  const source = `% @article{wrong,title={Bad}}\n@comment{arbitrary " text\n @article{phantom,title={No}}\n}\n@comment bare line\n${article()}`;
  const parsed = success(source);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0]['citation-label'], 'paper');
  assert.equal(parsed.records[0].startLine, 6);
  assert.equal(source.slice(parsed.records[0].startOffset, parsed.records[0].endOffset), article());
});
test('BOM, CRLF and Unicode offsets preserve source positions', () => {
  const source = '\uFEFF% 日本語\r\n' + article();
  const parsed = success(source);
  assert.equal(parsed.records[0].startLine, 2);
  assert.equal(parsed.records[0].startOffset, source.indexOf('@article'));
});
test('Nested braces protect capitalization without sentence-casing other words', () => {
  const parsed = success(String.raw`@article{x,title={An Original Title about {B97M-V} and {DNA}},author={Doe, Jane},year=2024}`);
  assert.equal(parsed.items[0].title, 'An Original Title about <span class="nocase">B97M-V</span> and <span class="nocase">DNA</span>');
});
test('TeX accents, particles, suffixes, hyphens and corporate names', () => {
  const item = success(String.raw`@article{x,title={Study},author={Garc{\'i}a, Juan and John von Neumann and Doe, Jr., Jane and Smith, Anne-Marie and {Research and Development Group}},year=2024}`).items[0];
  assert.deepEqual(item.author, [
    { family: 'García', given: 'Juan' },
    { family: 'Neumann', given: 'John', 'non-dropping-particle': 'von' },
    { family: 'Doe', given: 'Jane', suffix: 'Jr.' },
    { family: 'Smith', given: 'Anne-Marie' },
    { literal: 'Research and Development Group' },
  ]);
});
test('Basic TeX typography and mathematical indices remain readable', () => {
  const item = success(String.raw`@article{x,title={H$_2$O, \textit{italic}, \textbf{bold} and $\alpha$},author={Doe, Jane},year=2024}`).items[0];
  assert.match(item.title, /H₂O/); assert.match(item.title, /<i>/); assert.match(item.title, /<b>/); assert.match(item.title, /α/);
});
test('Unknown TeX is retained with an actionable warning', () => {
  const parsed = success(String.raw`@article{x,title={A \mystery{value}},author={Doe, Jane},year=2024}`);
  assert.match(parsed.items[0].title, /\\mystery\{/);
  assert.ok(parsed.diagnostics.some(item => item.code === 'unsupported_tex_command'));
  const rendered = renderCSL(parsed.items).formats.latex.text;
  assert.doesNotMatch(rendered, /\\mystery\{/);
  assert.match(rendered, /textbackslash/);
});
test('Preamble and unsupported BibLaTeX directives are reported, never executed', () => {
  const parsed = success(String.raw`@preamble{"\newcommand{\danger}{bad}"} @article{x,title={Study},author={Doe, Jane},year=2024,xdata={external}}`);
  assert.ok(parsed.diagnostics.some(item => item.code === 'ignored_preamble'));
  assert.ok(parsed.diagnostics.some(item => item.code === 'unsupported_biblatex_field'));
});
test('Forward crossref inherits parent book fields while preserving chapter title', () => {
  const parsed = success(String.raw`@incollection{child,title={Chapter},author={Doe, Jane},pages={5--9},crossref={parent}}
@book{parent,title={Collected Works},editor={{Research Group}},publisher={Example Press},address={Tokyo},year=2023}`);
  const child = parsed.items[0];
  assert.equal(child.type, 'chapter'); assert.equal(child.title, 'Chapter');
  assert.equal(child['container-title'], 'Collected Works');
  assert.equal(child.publisher, 'Example Press'); assert.equal(child['publisher-place'], 'Tokyo');
  assert.deepEqual(child.editor, [{ literal: 'Research Group' }]);
  assert.deepEqual(child.issued, { 'date-parts': [[2023]] });
  assert.equal(parsed.items.length, 2);
});
test('Missing crossref warns, cyclic crossref stops conversion', () => {
  assert.ok(success('@book{x,title={Local},year=2024,crossref={absent}}').diagnostics.some(entry => entry.code === 'missing_crossref'));
  const parsed = parseBibTeX('@book{a,title={A},crossref={b}} @book{b,title={B},crossref={a}}');
  assert.equal(parsed.items.length, 0);
  assert.ok(errors(parsed).some(entry => entry.code === 'cyclic_crossref'));
});
test('Duplicate citation keys are errors, duplicate fields produce an explicit warning', () => {
  assert.ok(errors(parseBibTeX(article() + '\n' + article())).some(entry => entry.code === 'duplicate_citation_key'));
  const parsed = success(article('year=2025'));
  assert.deepEqual(parsed.items[0].issued, { 'date-parts': [[2025]] });
  assert.ok(parsed.diagnostics.some(entry => entry.code === 'duplicate_field'));
});
test('Undefined macros fail instead of silently deleting metadata', () => {
  const parsed = parseBibTeX('@article{x,title=notDefined,year=2024}');
  assert.equal(parsed.items.length, 0); assert.ok(errors(parsed).length);
  assert.match(errors(parsed)[0].message, /未定義/);
});
test('User string macros never leak into later parsing', () => {
  success('@string{private="Secret"}\n@article{x,title=private,year=2024}');
  assert.ok(errors(parseBibTeX('@article{x,title=private,year=2024}')).length);
  assert.equal(success(article()).items[0].title, 'A chemical study');
});
test('Exponentially expanding macros are stopped before allocation explodes', () => {
  let source = '@string{x0="0123456789"}\n';
  for (let n = 1; n < 30; n++) source += `@string{x${n}=x${n - 1} # x${n - 1}}\n`;
  source += '@article{x,title=x29,year=2024}';
  const parsed = parseBibTeX(source);
  assert.equal(parsed.items.length, 0); assert.match(errors(parsed)[0].message, /256 Ki文字|4 Mi文字/);
});
test('Crossref inheritance also observes the total expanded metadata budget', () => {
  const source = '@book{parent,title={' + 'X'.repeat(48 * 1024) + '},year=2024}\n' +
    Array.from({ length: 100 }, (_, n) => `@inbook{child${n},title={Chapter},crossref={parent}}`).join('\n');
  const parsed = parseBibTeX(source);
  assert.equal(parsed.items.length, 0);
  assert.match(errors(parsed)[0].message, /4 Mi文字/);
});
test('Article identifiers, year zero checks and first-page options', () => {
  const item = success('@article{x,title={Study},author={Doe, Jane},journal={Science},year=2024,eid=074111}').items[0];
  assert.equal(item['article-number'], '074111'); assert.equal(item.page, '074111');
  assert.equal(success(article(), { pages: 'first' }).items[0].page, '101');
  assert.equal(success('@article{x,title={Study},eid={e123-45},year=2024}', { pages: 'first' }).items[0].page, 'e123-45');
  const parsed = success('@book{x,title={Book},year=0}'); assert.equal(parsed.items[0].issued, undefined);
  assert.ok(parsed.diagnostics.some(entry => entry.code === 'invalid_date'));
});
test('DOI resolver query is removed while bare DOI reserved characters survive', () => {
  let parsed = success(article().replace('10.1234/example', 'https://doi.org/10.1234/foo%3Fbar%23baz?tracking=yes#ignored'));
  assert.equal(parsed.items[0].DOI, '10.1234/foo?bar#baz');
  parsed = success(article().replace('10.1234/example', '10.1234/foo?bar#baz'));
  assert.equal(parsed.items[0].DOI, '10.1234/foo?bar#baz');
});
test('Journal modes and supplied abbreviations never invent abbreviations', () => {
  assert.equal(success(article(), { journalMode: 'full' }).items[0]['container-title-short'], 'Journal of Examples');
  assert.equal(success(article(), { journalMode: 'short' }).items[0]['container-title'], 'J. Ex.');
  const source = article().replace('shortjournal={J. Ex.},', '');
  assert.ok(success(source).diagnostics.some(entry => entry.code === 'journal_abbreviation_missing'));
  assert.equal(success(source, { journalAbbreviations: { 'Journal of Examples': 'Mapped J.' } }).items[0]['container-title-short'], 'Mapped J.');
});
test('Prototype-like citation keys are safe and references remain associated', () => {
  const parsed = success('@book{__proto__,title={Parent},year=2024} @inbook{constructor,title={Child},crossref={__proto__}}');
  assert.equal(parsed.items[0]['citation-label'], '__proto__');
  assert.equal(parsed.items[1]['container-title'], 'Parent');
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
  for (const source of ['@string{__proto__="bad"} @book{x,title={X}}', '@book{x,constructor={bad}}', '@book{x,title=constructor}']) {
    assert.ok(errors(parseBibTeX(source)).length);
  }
});
test('Invalid grammar yields diagnostics without partial formatted results', () => {
  for (const source of ['@article{x,title={Unclosed}', '@article{x title={No comma}}', '@article{x,title={A},year=2024)', '@book{x,}', 'not a bibliography']) {
    const parsed = parseBibTeX(source); assert.equal(parsed.items.length, 0); assert.ok(errors(parsed).length, source);
  }
});
test('Record, byte and recursion limits are enforced', () => {
  assert.ok(errors(parseBibTeX('x'.repeat(2 * 1024 * 1024 + 1))).length);
  assert.ok(errors(parseBibTeX(Array.from({ length: 501 }, (_, n) => `@book{x${n},title={Book}}`).join('\n'))).length);
  assert.ok(errors(parseBibTeX('@book{x,title={' + '{'.repeat(200) + 'X' + '}'.repeat(200) + '}}')).length);
  assert.equal(success(Array.from({ length: 500 }, (_, n) => `@book{x${n},title={Book},year=2024}`).join('\n')).items.length, 500);
});
test('Hostile HTML/URL content cannot create executable output', () => {
  const parsed = success(String.raw`@article{x,title={<img src="https://example.invalid/sentinel" onerror="alert(1)"><script>alert(1)</script>},author={Doe, Jane},year=2024,url={javascript:alert(1)}}`);
  assert.equal(parsed.items[0].URL, undefined);
  const html = renderCSL(parsed.items).formats.html.text;
  assert.doesNotMatch(html, /<(?:script|img|iframe)\b/i);
  assert.doesNotMatch(html, /href="javascript:/i);
});
test('Bibliographic dates are validated after mapping', () => {
  const parsed = success('@article{x,title={Study},date={2024-02-30}}');
  assert.deepEqual(parsed.items[0].issued, { 'date-parts': [[2024, 2]] });
  assert.ok(parsed.diagnostics.some(entry => entry.code === 'invalid_date_component'));
});
test('Input options are validated', () => {
  assert.throws(() => parseBibTeX(null), TypeError);
  assert.throws(() => parseBibTeX(article(), { pages: 'invalid' }), RangeError);
  assert.throws(() => parseBibTeX(article(), { journalMode: 'invalid' }), RangeError);
});
test('The browser dependency bundle contains no I/O or dynamic code execution', () => {
  const source = readFileSync(new URL('../../assets/ris-citation/vendor/bibtex-engine.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|eval)\s*\(/);
  assert.doesNotMatch(source, /new\s+Function\s*\(/);
});
