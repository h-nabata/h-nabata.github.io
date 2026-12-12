/** Route RIS and BibTeX text without I/O or extension-based guesses.
 * Mixed documents retain entry order. Blank masks retain exact line/offset
 * positions and let all BibTeX entries share @string/crossref declarations.
 */
import { parseRIS } from './ris-parser.mjs';
import { parseBibTeX } from './bibtex-parser.mjs';
import { readBibTeXEntry } from './bibtex-scan.mjs';

const FIELD = /^[ \t\uFEFF]*([A-Za-z0-9]{2})[ \t]+-[ \t]?(.*)$/;
const BOUNDARY = /^[ \t]*(?:TY|ER)(?![\p{L}\p{N}_])/iu;
const BIB_START = /^[ \t\uFEFF]*@[A-Za-z][A-Za-z0-9_:-]*\s*[({]/;
const blank = text => text.replace(/[^\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/g, ' ');
const error = (code, message, line = null) => ({severity: 'error', code, message, record: null, line});

// Partition offsets arrive in input order. Count each newline once, even
// when hundreds of diagnostics point to different records near the end.
function lineCounter(source) {
  let next = source.indexOf('\n'), line = 1;
  return offset => {
    while (next !== -1 && next < offset) {
      line++;
      next = source.indexOf('\n', next + 1);
    }
    return line;
  };
}

function maskToRanges(source, ranges) {
  const parts = [];
  let previous = 0;
  for (const {start, end} of ranges) {
    parts.push(blank(source.slice(previous, start)), source.slice(start, end));
    previous = end;
  }
  parts.push(blank(source.slice(previous)));
  return parts.join('');
}

/** Only partition entries; leave field/value parsing to the format parsers. */
function partition(source) {
  const bib = [], ris = [], risRecords = [], diagnostics = [];
  const lineAt = lineCounter(source);
  let index = 0, currentRIS = null, candidate = null;
  const closeRIS = end => {
    if (currentRIS !== null) ris.push({start: currentRIS, end});
    currentRIS = null;
    if (candidate !== null) {
      diagnostics.push(error('ambiguous_mixed_boundary', 'ERで閉じていないRIS内にBibTeXの開始と思われる行があります。RISの末尾にER  -を追加してから読み込んでください。', lineAt(candidate)));
      candidate = null;
    }
  };
  while (index < source.length) {
    const atLineStart = index === 0 || source[index - 1] === '\n';
    if (currentRIS !== null || atLineStart) {
      const newline = source.indexOf('\n', index);
      const end = newline < 0 ? source.length : newline + 1;
      const line = source.slice(index, newline < 0 ? source.length : newline).replace(/\r$/, '');
      const field = line.match(FIELD);
      if (!field && currentRIS === null && BOUNDARY.test(line)) {
        ris.push({start: index, end});
        diagnostics.push(error('malformed_boundary', 'TY/ERと思われる行のRIS区切りが不正です。「TY  - JOUR」「ER  -」の形式を確認してください。', lineAt(index)));
        index = end;
        continue;
      }
      if (field || currentRIS !== null) {
        if (field) {
          const tag = field[1].toUpperCase();
          if (tag === 'ER') {
            if (currentRIS === null) ris.push({start: index, end});
            else {
              // An explicit ER proves any @-prefixed folded text belonged to RIS.
              candidate = null;
              closeRIS(end);
            }
          } else {
            if (currentRIS === null) { currentRIS = index; risRecords.push(index); }
            else if (tag === 'TY') {
              if (candidate !== null) {
                diagnostics.push(error('ambiguous_mixed_boundary', 'ERで閉じていないRIS内にBibTeXの開始と思われる行があります。各RISレコードをER  -で閉じてください。', lineAt(candidate)));
                candidate = null;
              }
              risRecords.push(index);
            }
          }
        } else if (BOUNDARY.test(line)) {
          closeRIS(end); // The RIS parser reports the malformed boundary.
        } else if (BIB_START.test(line) && candidate === null) candidate = index;
        index = end;
        continue;
      }
    }
    if (source[index] === '%') {
      const newline = source.indexOf('\n', index);
      index = newline < 0 ? source.length : newline + 1;
      continue;
    }
    const entry = source[index] === '@' ? readBibTeXEntry(source, index) : null;
    if (entry) {
      bib.push(entry);
      if (!entry.closed) diagnostics.push(error('bibtex_boundary', entry.error, lineAt(index)));
      index = Math.max(index + 1, entry.end);
      continue;
    }
    index++;
  }
  closeRIS(source.length);
  return {bib, ris, risRecords, diagnostics};
}

function resultInfo(parsed, input_format, recordLines = parsed.records.map(record => record.startLine)) {
  return {...parsed, input_format, recordLines, format_counts: {
    ris: input_format === 'ris' ? parsed.records.length : 0,
    bibtex: input_format === 'bibtex' ? parsed.records.length : 0,
  }};
}

export function parseBibliography(source, {
  inputFormat = 'auto', journalMode = 'auto', pages = 'full', journalAbbreviations = {},
} = {}) {
  if (typeof source !== 'string') throw new TypeError('文献データはテキストとして指定してください。');
  if (!['auto', 'ris', 'bibtex'].includes(inputFormat)) throw new RangeError('入力形式はauto、ris、bibtexのいずれかを指定してください。');
  const options = {journalMode, pages, journalAbbreviations};
  // Preserve offsets and existing CRLF pairs, including sets pasted from
  // older tools that use only carriage returns between records.
  source = source.replace(/\r(?!\n)/g, '\n');
  const split = partition(source);
  const hasRIS = split.ris.length > 0;
  const hasBib = split.bib.some(entry => entry.type !== 'comment');
  const detected = hasRIS && hasBib ? 'mixed' : hasBib || (!hasRIS && split.bib.length) ? 'bibtex' : 'ris';
  if ((inputFormat === 'ris' && hasBib) || (inputFormat === 'bibtex' && hasRIS)) {
    return {items: [], records: [], input_format: detected, format_counts: {ris: 0, bibtex: 0},
      diagnostics: [error('input_format_mismatch', '指定した入力形式と内容が一致しません。RISとBibTeXが混在する場合は「自動判定」を選んでください。')]};
  }
  if (split.diagnostics.some(item => item.severity === 'error')) {
    return {items: [], records: [], diagnostics: split.diagnostics, input_format: detected, format_counts: {ris: 0, bibtex: 0}};
  }
  if (detected !== 'mixed') {
    if (inputFormat === 'bibtex' || detected === 'bibtex') return resultInfo(parseBibTeX(source, options), 'bibtex');
    // Keep pure RIS byte-for-byte compatible; outside BibTeX comments are inert.
    let risSource = source;
    if (split.bib.length) {
      const pieces = [];
      let previous = 0;
      for (const span of split.bib) { pieces.push(source.slice(previous, span.start), blank(source.slice(span.start, span.end))); previous = span.end; }
      pieces.push(source.slice(previous));
      risSource = pieces.join('');
    }
    return resultInfo(parseRIS(risSource, options), 'ris', split.risRecords.map(lineCounter(source)));
  }

  const risResult = parseRIS(maskToRanges(source, split.ris), options);
  const bibResult = parseBibTeX(maskToRanges(source, split.bib), options);
  const entries = [
    ...risResult.records.map((record, index) => ({format: 'ris', record, local: index + 1, startOffset: split.risRecords[index]})),
    ...bibResult.records.map((record, index) => ({format: 'bibtex', record, local: index + 1, startOffset: record.startOffset})),
  ];
  if (entries.some(entry => !Number.isInteger(entry.startOffset))) {
    return {items: [], records: entries, input_format: 'mixed',
      format_counts: {ris: risResult.records.length, bibtex: bibResult.records.length},
      diagnostics: [error('mixed_record_positions', '文献の並び順を特定できません。RISとBibTeXを分けて読み込んでください。')]};
  }
  entries.sort((a, b) => a.startOffset - b.startOffset);
  const positions = {ris: new Map(), bibtex: new Map()};
  entries.forEach((entry, index) => positions[entry.format].set(entry.local, index + 1));
  const diagnostics = [
    ...risResult.diagnostics.map(item => ({...item, record: item.record == null ? null : positions.ris.get(item.record) ?? null})),
    ...bibResult.diagnostics.map(item => ({...item, record: item.record == null ? null : positions.bibtex.get(item.record) ?? null})),
  ];
  const risByIndex = new Map(risResult.items.map(item => [Number(item.id.replace(/^ris-/, '')), item]));
  const bibByKey = new Map(bibResult.items.map(item => [item['citation-label'], item]));
  const items = [];
  for (const [index, entry] of entries.entries()) {
    const item = entry.format === 'ris' ? risByIndex.get(entry.local) : bibByKey.get(entry.record.label);
    if (item) items.push({...item, id: `reference-${index + 1}`});
  }
  if (items.length !== entries.length && !diagnostics.some(item => item.severity === 'error')) {
    diagnostics.push(error('mixed_item_mapping', '一部の文献を引用データへ対応付けできませんでした。入力を確認してください。'));
  }
  const lineAt = lineCounter(source);
  return {items, diagnostics, records: entries, recordLines: entries.map(entry => lineAt(entry.startOffset)), input_format: 'mixed',
    format_counts: {ris: risResult.records.length, bibtex: bibResult.records.length}};
}
