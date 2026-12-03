import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseRIS} from '../../assets/ris-citation/ris-parser.mjs';

// Saved from the original Python parser's regression tests. These compare
// complete metadata, original fields, messages, severities and line numbers.
const fixtures = JSON.parse(readFileSync(new URL('./parser-fixtures.json', import.meta.url), 'utf8'));
for (const fixture of fixtures) {
  test('Python parity: ' + fixture.name, () => {
    assert.deepEqual(parseRIS(fixture.source, fixture.options), fixture.expected);
  });
}

const journal = (...fields) => ['TY  - JOUR', 'AU  - Curie, Marie', 'TI  - A verified title', 'JF  - Example Journal', 'JA  - Ex. J.', 'PY  - 2020', ...fields, 'ER  -'].join('\n');
test('input and options are validated', () => {
  for (const input of [null, 1, {}, ['TY  - JOUR']]) assert.throws(() => parseRIS(input), TypeError);
  assert.throws(() => parseRIS('', {pages: 'last'}), RangeError);
  assert.throws(() => parseRIS('', {journalMode: 'guess'}), RangeError);
  for (const dictionary of [1, 'x', []]) assert.throws(() => parseRIS('', {journalAbbreviations: dictionary}), TypeError);
  assert.throws(() => parseRIS('', {journalAbbreviations: {Journal: null}}), TypeError);
  assert.throws(() => parseRIS('', {journalAbbreviations: {Journal: ''}}), TypeError);
  assert.throws(() => parseRIS('', {journalAbbreviations: {'': 'J.'}}), TypeError);
});

test('prototype-like journal names do not access object prototypes', () => {
  const result = parseRIS(journal('SP  - 1').replace('Example Journal', '__proto__').replace('JA  - Ex. J.\n', ''), {
    journalAbbreviations: JSON.parse('{"__proto__":"Prototype Journal"}'),
  });
  assert.equal(result.items[0]['container-title-short'], 'Prototype Journal');
  assert.equal({}.polluted, undefined);
});

test('malicious markup remains inert source text', () => {
  const result = parseRIS(journal('SP  - 1').replace('A verified title', '<img src=x onerror=alert(1)>'));
  assert.equal(result.items[0].title, '<img src=x onerror=alert(1)>');
  assert.equal(result.records[0].TI[0], result.items[0].title);
});

test('large numeric pages retain exact digits without Number rounding', () => {
  const result = parseRIS(journal('SP  - 999999999999999999999999999998', 'EP  - 999999999999999999999999999997'));
  assert.equal(result.items[0].page, '999999999999999999999999999998-999999999999999999999999999997');
  assert.ok(result.diagnostics.some(d => d.code === 'reversed_page_range'));
});

test('Unicode full case folding preserves name alias comparisons', () => {
  const source = journal('A1  - STRASSE, Marie', 'SP  - 1').replace('AU  - Curie, Marie', 'AU  - Straße, Marie');
  const result = parseRIS(source);
  assert.equal(result.items[0].author[0].family, 'Straße');
  assert.ok(!result.diagnostics.some(d => d.code === 'conflicting_author_aliases'));
});

test('Unicode digit input is kept in pages and normalized in dates', () => {
  const result = parseRIS(journal('SP  - １２３', 'EP  - １２９').replace('PY  - 2020', 'PY  - ２０２０/０２/２９'));
  assert.equal(result.items[0].page, '１２３-１２９');
  assert.deepEqual(result.items[0].issued, {'date-parts': [[2020, 2, 29]]});
});

test('invalid UTF-8 percent bytes do not crash or discard original fields', () => {
  const result = parseRIS(journal('DO  - https://doi.org/10.1234/example%FF%2G'));
  assert.equal(result.items[0].DOI, '10.1234/example�%2G');
  assert.equal(result.records[0].DO[0], 'https://doi.org/10.1234/example%FF%2G');
});

test('source and mapping objects are not mutated', () => {
  const options = Object.freeze({journalMode: 'auto', pages: 'full', journalAbbreviations: Object.freeze({'Example Journal': 'E. J.'})});
  const source = journal('SP  - 1').replace('JA  - Ex. J.\n', '');
  const result = parseRIS(source, options);
  assert.equal(result.items[0]['container-title-short'], 'E. J.');
  assert.equal(options.journalAbbreviations['Example Journal'], 'E. J.');
});

test('Unicode word boundaries do not mistake a name for et al', () => {
  const result = parseRIS(journal('SP  - 1').replace('Curie, Marie', 'Suffixéet al'));
  assert.ok(!result.diagnostics.some(d => d.code === 'truncated_author_list'));
  assert.equal(result.items[0].author[0].literal, 'Suffixéet al');
});

test('Unicode continuation is not mistaken for a malformed record boundary', () => {
  const result = parseRIS(journal('SP  - 1').replace('A verified title', 'Title\nTY日本語'));
  assert.ok(!result.diagnostics.some(d => d.code === 'malformed_boundary'));
  assert.equal(result.items[0].title, 'Title TY日本語');
});
