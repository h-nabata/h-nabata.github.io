/** Browser-local BibTeX/BibLaTeX import. Original adapter: MIT.
 * Grammar, TeX/name parsing and CSL mapping: Citation.js 0.9.0 (MIT).
 * See vendor/bibtex-SOURCES.json for the reproducible, I/O-free bundle.
 */
import { parseFile, bibtexGrammar, parseValue, valueGrammar, biblatexMapping,
  crossref, config, constants, takeWarnings } from './vendor/bibtex-engine.mjs';
import { scanBibTeXEntries } from './bibtex-scan.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_VALUE = 256 * 1024;
const MAX_EXPANDED = 4 * 1024 * 1024;
const MAX_RECORDS = 500;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/iu;
const DOI_URL = /^https?:\/\/(?:dx\.)?doi\.org\//i;
const JOURNAL_TYPES = new Set(['article-journal', 'article-magazine', 'article-newspaper']);
const NAMES = { author: 'author', editor: 'editor', translator: 'translator', bookauthor: 'container-author' };
let session = null;

function diag(code, message, severity = 'warning', record = session?.record ?? null, line = session?.line ?? null) {
  session.diagnostics.push({ code, message, severity, record, line });
}
function fail(message) { const error = new Error(message); error.bibtexLine = session?.line; throw error; }
function lengthGuard(text) {
  if (typeof text === 'string' && text.length > MAX_VALUE) fail('BibTeXの1つの値または文字列マクロの展開が256 Ki文字を超えました。入力を分割してください。');
  return text;
}
function balancedSingleGroup(text) {
  if (!text.startsWith('{') || !text.endsWith('}')) return false;
  let depth = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\\') { index++; continue; }
    if (text[index] === '{') depth++;
    else if (text[index] === '}' && --depth === 0) return index === text.length - 1;
  }
  return false;
}

// Extend documented grammar objects, keeping the bundled upstream sources intact.
// Synchronous calls are isolated by a fresh session and upstream Grammar.parse state.
for (const grammar of [bibtexGrammar, valueGrammar]) {
  const consume = grammar.consumeRule;
  grammar.consumeRule = function (rule) {
    if (this.log.length > 128) fail('BibTeXまたはTeX記法の入れ子が深すぎます。入れ子を減らしてください。');
    if (++session.operations > 600000) fail('BibTeXの構文が複雑すぎます。ファイルを分割してください。');
    return lengthGuard(consume.call(this, rule));
  };
}
const fileEntry = bibtexGrammar.rules.Entry;
bibtexGrammar.rules.Entry = function () {
  const token = this.token;
  const span = session.spans.get(token.offset);
  session.line = token.line;
  session.record = span && !['string', 'comment', 'preamble'].includes(span.type) ? session.entries + 1 : null;
  session.fields = new Set();
  const result = fileEntry.call(this);
  if (result) {
    if (++session.entries > MAX_RECORDS) fail('ブラウザ版は500文献までです。ファイルを分割してください。');
    Object.assign(result, { startLine: token.line, startOffset: token.offset,
      endOffset: span?.end ?? this.token?.offset ?? session.sourceLength });
  }
  return result;
};
const fileField = bibtexGrammar.rules.Field;
bibtexGrammar.rules.Field = function () {
  const token = this.token;
  if (FORBIDDEN.has(token.value.toLowerCase())) fail(`フィールド名またはマクロ名「${token.value}」は使用できません。`);
  const [field, value] = fileField.call(this);
  if (session.fields.has(field)) diag('duplicate_field', `フィールド「${field}」が重複しています。最後の値を使用しました。`, 'warning', session.record, token.line);
  session.fields.add(field);
  session.expanded += String(value).length;
  if (session.expanded > MAX_EXPANDED) fail('BibTeXのマクロ展開後のデータが4 Mi文字を超えました。入力を分割してください。');
  return [field, value];
};
const filePart = bibtexGrammar.rules.ExpressionPart;
bibtexGrammar.rules.ExpressionPart = function () {
  if (this.matchToken('identifier')) {
    const token = this.consumeToken('identifier');
    const name = token.value.toLowerCase();
    if (!Object.hasOwn(this.state.strings, name)) {
      session.line = token.line;
      fail(`未定義の文字列マクロ「${token.value}」があります。@stringを使用箇所より前に定義するか、値を引用符または波括弧で囲んでください。`);
    }
    return this.state.strings[name];
  }
  // Bibliographic identifiers are text: never parseInt a leading-zero locator.
  if (this.matchToken('number')) return this.consumeToken('number').value;
  return filePart.call(this);
};
bibtexGrammar.rules.Expression = function () {
  let output = String(this.consumeRule('ExpressionPart'));
  this.consumeRule('_');
  while (this.matchToken('hash')) {
    this.consumeToken('hash');
    this.consumeRule('_');
    const next = String(this.consumeRule('ExpressionPart'));
    if (output.length + next.length > MAX_VALUE) lengthGuard('x'.repeat(MAX_VALUE + 1));
    output += next;
    this.consumeRule('_');
  }
  return output;
};
const consumeFileToken = bibtexGrammar.consumeToken;
bibtexGrammar.consumeToken = function (type, optional) {
  // A final comma is legal in @string and @preamble as well as data entries.
  if (type === 'rbrace' && this.matchToken('comma')) {
    consumeFileToken.call(this, 'comma');
    this.consumeRule('_');
  }
  return consumeFileToken.call(this, type, optional);
};
const valueBracket = valueGrammar.rules.BracketString;
valueGrammar.rules.BracketString = function () {
  const value = valueBracket.call(this);
  return this.state.protectCase && value ? `<span class="nocase">${value}</span>` : value;
};
const valueName = valueGrammar.rules.Name;
valueGrammar.rules.Name = function () {
  const start = this.token?.offset ?? 0;
  const name = valueName.call(this);
  const end = this.token?.offset ?? this.lexer.buffer.length;
  if (balancedSingleGroup(this.lexer.buffer.slice(start, end).trim())) name.__literal = name.family || '';
  return name;
};
const valueCommand = valueGrammar.rules.Command;
valueGrammar.rules.Command = function () {
  const command = this.token.value;
  const known = ['formattingEnvs', 'formattingCommands', 'commands', 'mathCommands', 'diacritics', 'argumentCommands']
    .some(key => Object.hasOwn(constants[key], command)) || /^[&%$#_{}]$/.test(command);
  if (!known) {
    diag('unsupported_tex_command', `TeXコマンド「\\${command}」を解釈できないため、文字列として保持しました。出力を確認してください。`);
    let output = this.consumeToken('command').text;
    while (this.matchToken('lbrace')) output += '{' + this.consumeRule('BracketString') + '}';
    return output;
  }
  return valueCommand.call(this);
};
// A hyperlink in a title contributes its visible label; no link is resolved.
constants.argumentCommands.href = (url, text) => text;

function maskComments(source, spans) {
  let start = 0, result = '';
  for (const span of spans) {
    result += source.slice(start, span.start).replace(/[^\r\n]/g, ' ');
    const value = source.slice(span.start, span.end);
    result += span.type === 'comment' ? value.replace(/[^\r\n]/g, ' ') : value;
    start = span.end;
  }
  return result + source.slice(start).replace(/[^\r\n]/g, ' ');
}

function parseProperties(record) {
  session.record = record.index;
  session.line = record.startLine;
  const output = Object.create(null);
  for (const [field, raw] of Object.entries(record.properties)) {
    if (!raw && raw !== 0) continue;
    const fieldType = constants.fieldTypes[field];
    valueGrammar.defaultState.protectCase = fieldType?.[1] === 'title';
    output[field] = parseValue(String(raw), field);
    if (['xdata', 'xref', 'entryset', 'execute', 'options'].includes(field)) {
      diag('unsupported_biblatex_field', `BibLaTeXの「${field}」による継承・実行・設定は適用していません。必要な書誌情報を各文献に明記してください。`);
    }
    if (/\\begin\s*\{/.test(String(raw))) diag('tex_environment', 'TeX環境を含む値があります。複雑な数式・環境の組版には対応していないため、出力を確認してください。');
  }
  if (record.annotations) diag('biblatex_annotations', 'BibLaTeXのデータ注釈は引用生成に使用していません。');
  return output;
}

function normalizeDOI(value) {
  let doi = String(value).trim();
  for (let count = 0; count < 3; count++) {
    if (/^doi\s*:/i.test(doi)) doi = doi.replace(/^doi\s*:\s*/i, '');
    else if (DOI_URL.test(doi)) {
      doi = doi.replace(DOI_URL, '').split(/[?#]/, 1)[0].replace(/(?:%[0-9a-f]{2})+/ig, run =>
        new TextDecoder().decode(Uint8Array.from(run.match(/%[0-9a-f]{2}/ig), hex => parseInt(hex.slice(1), 16))));
    } else break;
  }
  return DOI_PATTERN.test(doi) ? doi : null;
}
const comparable = text => String(text).replace(/\s+/g, ' ').trim().toLowerCase();
function normalizeJournal(item, fields, options) {
  if (!JOURNAL_TYPES.has(item.type)) return;
  const full = item['container-title'] || '';
  let short = fields.shortjournal || fields.journalshort || fields.journalabbr || fields['journaltitle-short'] || '';
  const entries = options.journalAbbreviations instanceof Map ? [...options.journalAbbreviations] : Object.entries(options.journalAbbreviations);
  const mapped = entries.find(([key]) => comparable(key) === comparable(full))?.[1] || '';
  if (short && mapped && comparable(short) !== comparable(mapped)) diag('conflicting_journal_abbreviation', 'BibTeX内の雑誌略称と指定辞書が一致しないため、BibTeX内の略称を優先しました。');
  short ||= mapped;
  if (!full && !short) { diag('missing_journal', '雑誌名（journal / journaltitle）がありません。'); return; }
  if (options.journalMode === 'full') {
    if (!full) diag('journal_full_title_missing', '雑誌の正式名称がないため、明記された略称を使用しました。');
    item['container-title'] = item['container-title-short'] = full || short;
  } else {
    if (!short) diag('journal_abbreviation_missing', '雑誌略称（shortjournal等または指定辞書）がないため、入力された誌名を使用しました。略称を推測していません。');
    item['container-title'] = options.journalMode === 'short' ? short || full : full || short;
    if (short) item['container-title-short'] = short;
  }
}
function normalizeItem(item, fields, record, options) {
  session.record = record.index;
  session.line = record.startLine;
  item.id = `bibtex-${record.index}`;
  item['citation-key'] = record.label;
  item['citation-label'] = record.label;
  for (const [field, key] of Object.entries(NAMES)) {
    if (!Array.isArray(fields[field]) || !Array.isArray(item[key])) continue;
    item[key] = item[key].map((name, index) => {
      if (fields[field][index]?.__literal) return { literal: fields[field][index].__literal };
      if (name.family === 'others' && !name.given) { diag('truncated_author_list', '「and others」を含む省略済みの著者一覧です。完全な一覧を取得してください。'); return { literal: 'et al.' }; }
      return name;
    });
  }
  normalizeJournal(item, fields, options);
  const article = fields.eid || fields['article-number'] || fields.articleno;
  if (article) {
    item['article-number'] = String(article);
    if (!item.page) item.page = String(article);
    else if (String(item.page) !== String(article)) diag('page_article_number_conflict', 'pagesと記事番号（eid等）が異なるため、ページ欄にはpagesを使用しました。');
  }
  if (item.page) {
    item.page = String(item.page).replace(/--+|[–—]/g, '-');
    if (options.pages === 'first' && (!article || item.page !== String(article))) item.page = item.page.match(/^([A-Za-z]*\d+)(?:\s*[,;–—-]|$)/)?.[1] || item.page;
  }
  const doi = fields.doi ? normalizeDOI(fields.doi) : null;
  const urlDoi = fields.url && DOI_URL.test(fields.url) ? normalizeDOI(fields.url) : null;
  if (fields.doi && !doi) diag('invalid_doi', `doiの値「${fields.doi}」をDOIとして解釈できないため、DOI欄には出力していません。`);
  if (doi || urlDoi) item.DOI = doi || urlDoi;
  else delete item.DOI;
  if (doi && urlDoi && comparable(doi) !== comparable(urlDoi)) diag('conflicting_dois', 'doiとurlのDOIが異なるため、doiの値を優先しました。');
  if (item.URL && !/^https?:\/\/[^\s/?#]+(?:[/?#]|$)/i.test(item.URL)) { delete item.URL; diag('invalid_url', 'HTTP(S)以外、または不正なurlをURL欄から除外しました。'); }
  for (const key of ['issued', 'accessed', 'original-date', 'event-date']) {
    const date = item[key];
    if (!date?.['date-parts']) continue;
    for (const parts of date['date-parts']) {
      if (!parts?.length) continue;
      const [year, month, day] = parts;
      if (!Number.isFinite(year) || !Number.isInteger(year) || year === 0) { delete item[key]; diag('invalid_date', `${key}の年を解釈できないため、日付を補完していません。`); break; }
      if (parts.length > 1 && (!Number.isInteger(month) || month < 1 || month > 12)) { parts.splice(1); diag('invalid_date_component', `${key}の月が不正なため、有効な年のみ使用しました。`); }
      else if (parts.length > 2) {
        const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
        const maximum = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
        if (!Number.isInteger(day) || day < 1 || day > maximum) { parts.splice(2); diag('invalid_date_component', `${key}の日が不正なため、有効な年月のみ使用しました。`); }
      }
    }
  }
  for (const [key, label] of [['title', 'タイトル'], ['author', '著者'], ['issued', '出版年']]) {
    if (!item[key] && !(key === 'author' && item.type === 'book' && item.editor?.length)) diag(`missing_${key}`, `${label}がありません。値を補完していません。`);
  }
  if (item.type === 'article-journal' && !item.page && !item.DOI) diag('missing_locator', 'ページ範囲・記事番号・DOIがなく、文献の所在を特定する情報が不足しています。');
  return item;
}

/** Return normalized CSL items, source records and one-based diagnostics. */
export function parseBibTeX(source, { journalMode = 'auto', pages = 'full', journalAbbreviations = {} } = {}) {
  if (typeof source !== 'string') throw new TypeError('BibTeX input must be decoded text.');
  if (!['auto', 'full', 'short'].includes(journalMode)) throw new RangeError('journalMode must be auto, full or short.');
  if (!['full', 'first'].includes(pages)) throw new RangeError('pages must be full or first.');
  if (!journalAbbreviations || typeof journalAbbreviations !== 'object') throw new TypeError('journalAbbreviations must be an object or Map.');
  const result = { items: [], diagnostics: [], records: [] };
  session = { diagnostics: result.diagnostics, operations: 0, expanded: 0, entries: 0, line: 1, record: null, sourceLength: source.length };
  takeWarnings();
  try {
    if (new TextEncoder().encode(source).length > MAX_BYTES) fail('BibTeXは2 MiB以下にしてください。');
    if (source.includes('\0')) fail('BibTeXにNUL文字があります。テキストの文字コードを確認してください。');
    const scanned = scanBibTeXEntries(source);
    result.diagnostics.push(...scanned.diagnostics);
    if (scanned.diagnostics.some(entry => entry.severity === 'error')) return result;
    const dataEntries = scanned.entries.filter(entry => !['string', 'preamble', 'comment'].includes(entry.type));
    if (dataEntries.length > MAX_RECORDS) fail('ブラウザ版は500文献までです。ファイルを分割してください。');
    if (!dataEntries.length) fail('BibTeXの文献エントリーがありません。@article等を含むデータを入力してください。');
    session.spans = new Map(scanned.entries.map(entry => [entry.start, entry]));
    for (const span of scanned.entries) if (span.type === 'preamble') diag('ignored_preamble', '@preambleは実行しません。TeXの独自マクロ定義が必要な値は、展開した文字列を入力してください。', 'warning', null, source.slice(0, span.start).split('\n').length);
    const rawRecords = parseFile(maskComments(source, scanned.entries));
    for (const warning of takeWarnings()) diag('bibtex_syntax_warning', warning);
    result.records = rawRecords.map((record, index) => ({ ...record, index: index + 1 }));
    const keys = new Map();
    for (const record of result.records) {
      session.record = record.index; session.line = record.startLine;
      if (keys.has(record.label)) diag('duplicate_citation_key', `引用キー「${record.label}」が重複しています。キーを一意にしてください。`, 'error');
      keys.set(record.label, record);
      if (!Object.hasOwn(config.types.biblatex.source, record.type)) diag('unsupported_type', `BibTeXの資料種別「${record.type}」には未対応です。この入力の引用生成を停止しました。`, 'error');
      if (!Object.keys(record.properties).length) diag('empty_record', `引用キー「${record.label}」に書誌情報がありません。`, 'error');
    }
    // Check the reference graph before entering the upstream recursive resolver.
    for (const record of result.records) {
      session.record = record.index; session.line = record.startLine;
      let current = record;
      const seen = new Set();
      while (current?.properties.crossref) {
        if (seen.has(current.label)) { diag('cyclic_crossref', `crossrefの参照が循環しています（${record.label}）。`, 'error'); break; }
        seen.add(current.label);
        const parentKey = String(current.properties.crossref).trim();
        if (!keys.has(parentKey)) { diag('missing_crossref', `crossrefの参照先「${parentKey}」がありません。親の情報を継承せず、明記された値を使用します。`); break; }
        current = keys.get(parentKey);
      }
    }
    if (result.diagnostics.some(entry => entry.severity === 'error')) return result;
    const entries = result.records.map(record => ({ type: record.type, label: `entry-${record.index}`, properties: parseProperties(record) }));
    const registry = Object.create(null);
    let normalizedSize = 0;
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index], raw = result.records[index];
      const target = raw.properties.crossref && keys.get(String(raw.properties.crossref).trim());
      if (target) entry.properties.crossref = `entry-${target.index}`;
      else delete entry.properties.crossref;
      registry[entry.label] = entry;
    }
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index], record = result.records[index];
      session.record = record.index; session.line = record.startLine;
      const fields = crossref(entry.type, entry.properties, registry);
      // Traditional BibTeX also commonly references @book from @incollection.
      const parent = entry.properties.crossref && registry[entry.properties.crossref];
      if (parent && ['incollection', 'inbook', 'inproceedings', 'conference'].includes(entry.type) && !fields.booktitle && ['book', 'collection', 'proceedings'].includes(parent.type)) {
        const inherited = crossref(parent.type, parent.properties, registry);
        fields.booktitle = inherited.title;
        if (!entry.properties.title) delete fields.title;
      }
      for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key];
      const item = biblatexMapping.convertToTarget({ 'BibTeX type': entry.type, 'BibTeX label': entry.label, ...fields });
      normalizeItem(item, fields, record, { journalMode, pages, journalAbbreviations });
      normalizedSize += JSON.stringify(item).length;
      if (normalizedSize > MAX_EXPANDED) fail('BibTeXの継承・正規化後のデータが4 Mi文字を超えました。文献数を減らしてください。');
      result.items.push(item);
    }
    return result;
  } catch (error) {
    result.items = [];
    const message = error instanceof Error ? error.message : String(error);
    const line = error?.bibtexLine ?? (Number(message.match(/(?:at line|line)\s+(\d+)/i)?.[1]) || session.line);
    diag('bibtex_parse_error', `BibTeXを読み取れません。${message}`, 'error', session.record, line);
    return result;
  } finally {
    // No entry data or user macros are retained between conversions.
    bibtexGrammar.lexer?.reset('');
    valueGrammar.lexer?.reset('');
    bibtexGrammar.state = null; bibtexGrammar.token = null; bibtexGrammar.lexer = null;
    valueGrammar.state = null; valueGrammar.token = null; valueGrammar.lexer = null;
    valueGrammar.defaultState.protectCase = false;
    takeWarnings();
    session = null;
  }
}
