import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBibliography } from '../../assets/ris-citation/bibliography-parser.mjs';
import { readBibTeXEntry, scanBibTeXEntries } from '../../assets/ris-citation/bibtex-scan.mjs';
import { parseRIS } from '../../assets/ris-citation/ris-parser.mjs';
import { convertRequest } from '../../assets/ris-citation/citation-worker.mjs';
import { STYLE_REGISTRY } from '../../assets/ris-citation/citation-data.mjs';

const RIS = `TY  - JOUR
AU  - Henkelman, Graeme
AU  - Uberuaga, Blas P.
AU  - Jónsson, Hannes
TI  - A climbing image nudged elastic band method for finding saddle points and minimum energy paths
JO  - The Journal of Chemical Physics
JA  - J. Chem. Phys.
PY  - 2000
VL  - 113
IS  - 22
SP  - 9901
EP  - 9904
DO  - 10.1063/1.1329672
ER  -
`;
const BIB = String.raw`@article{b97,
  author = {Mardirossian, Narbe and Head-Gordon, Martin},
  title = {Mapping the genome: The search for {B97M-V}},
  journal = {The Journal of Chemical Physics},
  shortjournal = {J. Chem. Phys.},
  year = {2015}, volume = {142}, number = {7},
  pages = {074111}, doi = {10.1063/1.4907719}
}`;
const noErrors = result => assert.deepEqual(result.diagnostics.filter(item => item.severity === 'error'), []);

test('pure RIS keeps all previous IDs, normalized fields and diagnostics', () => {
  const expected = parseRIS(RIS);
  const actual = parseBibliography(RIS);
  assert.deepEqual(actual.items, expected.items);
  assert.deepEqual(actual.diagnostics, expected.diagnostics);
  assert.deepEqual(actual.records, expected.records);
  assert.equal(actual.input_format, 'ris');
  assert.deepEqual(actual.format_counts, {ris: 1, bibtex: 0});
});

test('automatic routing preserves all 52 saved Python RIS parser fixtures', () => {
  const fixtures = JSON.parse(readFileSync(new URL('./parser-fixtures.json', import.meta.url), 'utf8'));
  assert.equal(fixtures.length, 52);
  for (const fixture of fixtures) {
    const {items, diagnostics, records} = parseBibliography(fixture.source, fixture.options);
    assert.deepEqual({items, diagnostics, records}, fixture.expected, fixture.name);
  }
});

test('BibTeX detection tolerates BOM, comments and macro declarations', () => {
  const source = '\uFEFF% A bibliography\n@string{ignored={Some Journal}}\n' + BIB;
  const result = parseBibliography(source);
  noErrors(result);
  assert.equal(result.input_format, 'bibtex');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].page, '074111');
  assert.equal(result.items[0]['citation-label'], 'b97');
  assert.deepEqual(result.format_counts, {ris: 0, bibtex: 1});
});

test('mixed documents preserve source order and unique item IDs', () => {
  for (const source of [RIS + '\n' + BIB, BIB + '\n\n' + RIS, BIB + '\n\n' + RIS + '\n' + BIB.replace('b97,', 'second,')]) {
    const result = parseBibliography(source);
    noErrors(result);
    assert.equal(result.input_format, 'mixed');
    const count = source.startsWith('@') && source.endsWith('}') ? 3 : 2;
    assert.equal(result.items.length, count);
    assert.equal(new Set(result.items.map(item => item.id)).size, count);
    assert.equal(result.items[0].author[0].family, source.startsWith('@') ? 'Mardirossian' : 'Henkelman');
    assert.deepEqual(result.format_counts, {ris: 1, bibtex: count - 1});
  }
});

test('BibTeX macros resolve across an intervening RIS entry', () => {
  const source = '@string{jcp={The Journal of Chemical Physics}}\n' + RIS + '\n' + BIB.replace('journal = {The Journal of Chemical Physics}', 'journal = jcp');
  const result = parseBibliography(source);
  noErrors(result);
  assert.equal(result.items[1]['container-title'], 'The Journal of Chemical Physics');
});

test('BibTeX crossrefs resolve across RIS while preserving both input records', () => {
  const child = '@inproceedings{child,author={Doe, Jane},title={Child Work},pages={1--9},crossref={parent}}';
  const parent = '@proceedings{parent,editor={Roe, Richard},title={Collected Work},year={2024},publisher={Example Press}}';
  const result = parseBibliography(child + '\n\n' + RIS + '\n' + parent);
  noErrors(result);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0]['container-title'], 'Collected Work');
  assert.deepEqual(result.items[0].issued, {'date-parts': [[2024]]});
  assert.equal(result.items[1].author[0].family, 'Henkelman');
  assert.equal(result.items[2]['citation-label'], 'parent');
});

test('TY/ER and apparent entries inside BibTeX values and comments are inert', () => {
  const source = String.raw`@comment{
    @article{ghost,title={Not a record}}
    TY  - JOUR
    ER  -
    an unmatched quote " is harmless in a comment
  }
  @article{real,author={Doe, Jane},title={Notes:
TY  - JOUR
ER  -
@article{this is literal text}
},journal={Example Journal},year={2024},pages={1--2}}
` + RIS;
  const result = parseBibliography(source);
  noErrors(result);
  assert.equal(result.items.length, 2);
  assert.match(result.items[0].title, /TY/);
  assert.equal(result.items[0]['citation-label'], 'real');
});

test('BibTeX-looking text inside a closed RIS field remains RIS data', () => {
  const source = RIS.replace('TI  - A climbing image nudged elastic band method for finding saddle points and minimum energy paths',
    'TI  - An example @article{inline,title={literal}}\n@article{folded,title={literal}}');
  const result = parseBibliography(source);
  assert.equal(result.input_format, 'ris');
  assert.equal(result.items.length, 1);
  assert.match(result.items[0].title, /@article\{folded/);
  assert.deepEqual(result.items, parseRIS(source).items);
});

test('an external BibTeX comment cannot create fake RIS records', () => {
  const source = '@comment{\nTY  - JOUR\nTI  - Fake\nER  -\n}\n' + RIS;
  const result = parseBibliography(source);
  noErrors(result);
  assert.equal(result.input_format, 'ris');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].author[0].family, 'Henkelman');
});

test('forced format rejects opposite or mixed data and accepts matching data', () => {
  for (const [source, inputFormat] of [[BIB, 'ris'], [RIS, 'bibtex'], [RIS + BIB, 'ris'], [RIS + BIB, 'bibtex']]) {
    const result = parseBibliography(source, {inputFormat});
    assert.equal(result.items.length, 0);
    assert.ok(result.diagnostics.some(item => item.code === 'input_format_mismatch'));
  }
  noErrors(parseBibliography(RIS, {inputFormat: 'ris'}));
  noErrors(parseBibliography(BIB, {inputFormat: 'bibtex'}));
  assert.throws(() => parseBibliography(BIB, {inputFormat: 'guess'}), /入力形式/);
});

test('malformed BibTeX appended to valid RIS rejects the whole bibliography', () => {
  const result = convertRequest({source: RIS + '\n@article{broken,title={Unclosed}'});
  assert.equal(result.ok, false);
  assert.deepEqual(result.formats, {});
  assert.ok(result.diagnostics.some(item => item.severity === 'error' && item.line === 16));
});

test('a missing RIS ER cannot silently swallow the next BibTeX entry', () => {
  for (const indent of ['', '  ', '\t', '\uFEFF']) {
    const result = convertRequest({source: RIS.replace('ER  -\n', '') + '\n' + indent + BIB});
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some(item => item.code === 'ambiguous_mixed_boundary'));
  }
});

test('malformed RIS boundaries outside an active record are not masked away', () => {
  for (const boundary of ['TY- JOUR', 'TY  JOUR', 'ER:']) {
    const source = BIB + '\n\n' + boundary + '\nAU  - Smith, Ada\nTI  - Record\nPY  - 2024\nER  -\n';
    const result = convertRequest({source});
    assert.equal(result.ok, false);
    assert.deepEqual(result.formats, {});
    assert.ok(result.diagnostics.some(item => item.code === 'malformed_boundary'));
  }
});

test('mixed diagnostics retain source line numbers and global record order', () => {
  const badRIS = 'TY  - UNKNOWN\nTI  - Unhandled\nER  -\n';
  const result = parseBibliography(BIB + '\n' + badRIS);
  const diagnostic = result.diagnostics.find(item => item.code === 'unsupported_type');
  assert.equal(diagnostic.record, 2);
  assert.equal(result.records.length, 2);
});

test('all nine styles render mixed metadata and keep a leading-zero page', () => {
  for (const style of Object.keys(STYLE_REGISTRY)) {
    const result = convertRequest({source: RIS + '\n' + BIB, style});
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.input_format, 'mixed');
    assert.match(result.formats.text.text, /074111/);
    assert.match(result.formats.text.text, /Henkelman/);
    assert.match(result.formats.text.text, /Mardirossian/);
  }
});

test('the combined 500-record bound applies across both formats', () => {
  const result = convertRequest({source: RIS.repeat(500) + '\n' + BIB});
  assert.equal(result.ok, false);
  assert.match(result.diagnostics[0].message, /500/);
});

test('entry scanner protects nested braces, quoted delimiters and comments', () => {
  const source = String.raw`@article(a, title="literal ) {protected} text", note={nested {group}}, % ignored ) }
 year=2024)
@comment{a " quote and @article{fake}}
@preamble{"\\newcommand{\\cmd}{value}"}`;
  const scanned = scanBibTeXEntries(source);
  assert.equal(scanned.entries.length, 3);
  assert.deepEqual(scanned.entries.map(entry => entry.type), ['article', 'comment', 'preamble']);
  assert.deepEqual(scanned.diagnostics, []);
  assert.equal(source.slice(scanned.entries[0].start, scanned.entries[0].end).endsWith('year=2024)'), true);
  assert.equal(readBibTeXEntry('plain text', 0), null);
});

test('entry scanner diagnoses unclosed values and supports line @comment', () => {
  const valid = scanBibTeXEntries('@comment Ignore this @article{fake}\n' + BIB);
  assert.equal(valid.entries.length, 2);
  assert.deepEqual(valid.diagnostics, []);
  const broken = scanBibTeXEntries('@article{key,title="unclosed}');
  assert.equal(broken.diagnostics[0].severity, 'error');
  assert.equal(broken.diagnostics[0].line, 1);
});

test('duplicate DOI warnings retain mixed entries, original record order and accurate source lines', () => {
  const ris = RIS.replace('1.1329672', 'EXAMPLE');
  const bib = BIB.replace('10.1063/1.4907719', 'https://doi.org/10.1063/example?from=export');
  for (const separator of ['\n', '\r', '\r\n']) {
    const source = (ris + '\n' + bib + '\n\n' + ris).replaceAll('\n', separator);
    const result = convertRequest({source, style:'elsevier-harvard', options:{doi:'omit'}});
    assert.equal(result.ok, true);
    const warnings = result.diagnostics.filter(item => item.code === 'duplicate_doi');
    assert.deepEqual(warnings.map(({record,line}) => [record,line]), [[2,16],[3,16+bib.split('\n').length+1]]);
    for (const warning of warnings) assert.match(warning.message, /文献1とDOI/);
    assert.equal(JSON.parse(result.formats['csl-json'].text).length, 3);
    assert.equal(result.formats.html.entries.length, 3);
  }
});

test('warning positions identify the correct RIS record even if no DOI is present', () => {
  const source = '% metadata\n' + BIB + '\n\nTY  - JOUR\nTI  - Work\nER  -\n';
  const result = convertRequest({source});
  const warning = result.diagnostics.find(item => item.code === 'missing_author');
  assert.equal(warning.record, 2);
  assert.equal(source.split('\n')[warning.line - 1], 'TY  - JOUR');
  assert.ok(!result.diagnostics.some(item => item.code === 'duplicate_doi'));
});
