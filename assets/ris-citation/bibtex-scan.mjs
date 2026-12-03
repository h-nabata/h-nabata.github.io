/** BibTeX entry boundaries only; field grammar belongs to Citation.js.
 * Pure, linear scanning with no I/O. Offsets are JavaScript string offsets.
 */
const ENTRY = /^@([A-Za-z][A-Za-z0-9_:-]*)\s*([({])?/;
const lineEnd = (source, start) => {
  const end = source.indexOf('\n', start);
  return end < 0 ? source.length : end;
};

export function readBibTeXEntry(source, start) {
  if (source[start] !== '@') return null;
  const match = source.slice(start).match(ENTRY);
  if (!match) return null;
  const type = match[1].toLowerCase();
  if (!match[2]) {
    if (type === 'comment') return { start, end: lineEnd(source, start), type, closed: true };
    return { start, end: lineEnd(source, start), type, closed: false,
      error: 'BibTeXのエントリーに開始括弧（{ または (）がありません。' };
  }
  const open = match[2], close = open === '{' ? '}' : ')';
  let index = start + match[0].length;
  if (type === 'comment') {
    let depth = 1;
    for (; index < source.length; index++) {
      const char = source[index];
      if (char === '\\') { index++; continue; }
      if (char === open) depth++;
      else if (char === close && --depth === 0) return { start, end: index + 1, type, closed: true };
    }
  } else {
    const base = open === '{' ? 1 : 0;
    let braces = base, quoted = false;
    for (; index < source.length; index++) {
      const char = source[index];
      if (char === '\\') { index++; continue; }
      if (char === '%' && braces === base && !quoted) { index = lineEnd(source, index) - 1; if (index < 0) break; continue; }
      if (char === '"' && braces === base) { quoted = !quoted; continue; }
      if (char === '{') { braces++; continue; }
      if (char === '}') {
        if (braces > base) { braces--; continue; }
        if (open === '{' && !quoted) return { start, end: index + 1, type, closed: true };
        continue;
      }
      if (char === ')' && open === '(' && braces === 0 && !quoted) return { start, end: index + 1, type, closed: true };
    }
  }
  return { start, end: source.length, type, closed: false,
    error: `BibTeXの@${type}を閉じる括弧または引用符が見つかりません。` };
}

export function scanBibTeXEntries(source) {
  if (typeof source !== 'string') throw new TypeError('BibTeX input must be decoded text.');
  const entries = [], diagnostics = [];
  for (let index = 0; index < source.length;) {
    if (source[index] === '%') { index = lineEnd(source, index); if (index < source.length) index++; continue; }
    const entry = source[index] === '@' ? readBibTeXEntry(source, index) : null;
    if (!entry) { index++; continue; }
    entries.push(entry);
    if (!entry.closed) diagnostics.push({ severity: 'error', code: 'bibtex_boundary', record: null,
      line: source.slice(0, index).split('\n').length, message: entry.error });
    index = Math.max(index + 1, entry.end);
  }
  return { entries, diagnostics };
}
