/* Browser/local CSL rendering. No fetch, storage, DOM, or server dependency. */
import CSL from './vendor/citeproc.mjs';
import { STYLE_REGISTRY, STYLES, LOCALES, HTML_ENTITIES } from './citation-data.mjs';

export { STYLE_REGISTRY };
export const CUSTOM_STYLE_MAX_BYTES = 256 * 1024;
const NS = 'http://purl.org/net/xbiblio/csl';
const ALLOWED_TAGS = new Set(['div', 'span', 'i', 'b', 'em', 'strong', 'sup', 'sub', 'a', 'br']);
const ALLOWED_CLASSES = new Set(['csl-entry', 'csl-bib-body', 'csl-left-margin', 'csl-right-inline', 'csl-indent', 'csl-block', 'nocase', 'nodecor']);
const ALLOWED_STYLES = {
  'font-style': new Set(['normal', 'italic', 'oblique']),
  'font-weight': new Set(['normal', 'bold', '400', '700']),
  'font-variant': new Set(['normal', 'small-caps']),
  'text-decoration': new Set(['none', 'underline']),
  'vertical-align': new Set(['baseline', 'super', 'sub']),
};

export function escapeHTML(value, attribute = false) {
  let text = String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (attribute) text = text.replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
  return text;
}

export function decodeEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#[0-9]+|[A-Za-z][A-Za-z0-9]+);/gi, (whole, code) => {
    if (code.startsWith('#')) {
      const cp = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
    }
    return Object.hasOwn(HTML_ENTITIES, code) ? HTML_ENTITIES[code] : whole;
  });
}

/* Read one complete markup token, respecting quoted > signs. This is not a
 * permissive browser HTML parser: malformed syntax is rendered as inert text.
 * All emitted markup is reconstructed from an explicit allowlist below. */
function readMarkup(source, start) {
  if (source.startsWith('<!--', start)) {
    const end = source.indexOf('-->', start + 4);
    return { raw: source.slice(start, end < 0 ? source.length : end + 3), end: end < 0 ? source.length : end + 3, comment: true };
  }
  if (source.startsWith('<?', start)) {
    const end = source.indexOf('?>', start + 2);
    return { raw: source.slice(start, end < 0 ? source.length : end + 2), end: end < 0 ? source.length : end + 2, instruction: true };
  }
  let quote = null;
  let end = start + 1;
  for (; end < source.length; end++) {
    const ch = source[end];
    if (quote) { if (ch === quote) quote = null; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') break;
    else if (ch === '<') return { raw: '<', end: start + 1 };
  }
  if (end === source.length) return { raw: source.slice(start), end };
  const raw = source.slice(start, end + 1);
  const header = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:_-]*)/.exec(raw);
  if (!header) return { raw, end: end + 1 };
  const closing = !!header[1];
  let cursor = header[0].length;
  const attrs = [];
  let selfClosing = false;
  while (cursor < raw.length - 1) {
    const before = cursor;
    while (/\s/.test(raw[cursor] || '') && cursor < raw.length - 1) cursor++;
    if (raw[cursor] === '>') break;
    if (raw[cursor] === '/' && /^\/\s*>$/.test(raw.slice(cursor))) { selfClosing = true; break; }
    if (closing || cursor === before) return { raw, end: end + 1 };
    const key = /^[^\s"'<>/=]+/.exec(raw.slice(cursor));
    if (!key) return { raw, end: end + 1 };
    cursor += key[0].length;
    while (/\s/.test(raw[cursor] || '') && cursor < raw.length - 1) cursor++;
    let value = '';
    if (raw[cursor] === '=') {
      cursor++;
      while (/\s/.test(raw[cursor] || '') && cursor < raw.length - 1) cursor++;
      const q = raw[cursor];
      if (q === '"' || q === "'") {
        const finish = raw.indexOf(q, cursor + 1);
        if (finish < 0) return { raw, end: end + 1 };
        value = raw.slice(cursor + 1, finish);
        cursor = finish + 1;
      } else {
        const unquoted = /^[^\s"'`=<>]+/.exec(raw.slice(cursor, -1));
        if (!unquoted) return { raw, end: end + 1 };
        value = unquoted[0];
        cursor += value.length;
      }
    }
    attrs.push([key[0], decodeEntities(value)]);
  }
  return { raw, end: end + 1, name: header[2], closing, selfClosing, attrs };
}

function cleanAttributes(tag, input) {
  const result = [];
  const used = new Set();
  for (const [rawName, value] of input) {
    const name = rawName.toLowerCase();
    if (used.has(name)) continue;
    used.add(name);
    if (name === 'class') {
      const classes = value.split(/\s+/).filter(v => ALLOWED_CLASSES.has(v));
      if (classes.length) result.push(['class', classes.join(' ')]);
    } else if (name === 'style') {
      const declarations = [];
      for (const entry of value.split(';')) {
        const colon = entry.indexOf(':');
        if (colon < 0) continue;
        const property = entry.slice(0, colon).trim().toLowerCase();
        const v = entry.slice(colon + 1).trim().toLowerCase();
        if (ALLOWED_STYLES[property]?.has(v)) declarations.push(`${property}: ${v}`);
      }
      if (declarations.length) result.push(['style', declarations.join('; ') + ';']);
    } else if (tag === 'a' && name === 'href') {
      // No relative, data, javascript, protocol-relative, or control-byte URLs.
      if (/^https?:\/\//i.test(value) && !/[\u0000-\u0020\u007f]/.test(value)) {
        try {
          const url = new URL(value);
          if (['https:', 'http:'].includes(url.protocol) && url.hostname) {
            result.push(['href', value], ['rel', 'noopener noreferrer']);
          }
        } catch { /* Drop invalid links, retaining their visible text. */ }
      }
    }
  }
  return result;
}

function safeTokens(source) {
  const tokens = [];
  const stack = [];
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('<', cursor);
    const stop = start < 0 ? source.length : start;
    if (stop > cursor) tokens.push({ type: 'text', value: decodeEntities(source.slice(cursor, stop)) });
    if (start < 0) break;
    const token = readMarkup(source, start);
    cursor = token.end;
    const name = token.name?.toLowerCase();
    if (!name || !ALLOWED_TAGS.has(name)) {
      tokens.push({ type: 'text', value: token.raw });
      continue;
    }
    if (token.closing) {
      const index = stack.lastIndexOf(name);
      if (index >= 0) while (stack.length > index) tokens.push({ type: 'end', name: stack.pop() });
      continue;
    }
    tokens.push({ type: 'start', name, attrs: cleanAttributes(name, token.attrs) });
    if (name !== 'br') {
      if (token.selfClosing) tokens.push({ type: 'end', name });
      else stack.push(name);
    }
  }
  while (stack.length) tokens.push({ type: 'end', name: stack.pop() });
  return tokens;
}

function tokensToHTML(tokens) {
  return tokens.map(token => {
    if (token.type === 'text') return escapeHTML(token.value);
    if (token.type === 'end') return `</${token.name}>`;
    const attributes = token.attrs.map(([key, value]) => ` ${key}="${escapeHTML(value, true)}"`).join('');
    return `<${token.name}${attributes}>`;
  }).join('').trim();
}

export function sanitizeHTML(source) {
  return tokensToHTML(safeTokens(String(source)));
}

const TEX_ESCAPES = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&',
  '%': '\\%', '#': '\\#', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}',
  '\u00a0': '~', '–': '--', '—': '---',
};
export function escapeLatex(value) {
  return Array.from(String(value), c => TEX_ESCAPES[c] ?? c).join('');
}

export function htmlToLatex(source) {
  const output = [];
  const stack = [];
  for (const token of safeTokens(String(source))) {
    if (token.type === 'text') { output.push(escapeLatex(token.value)); continue; }
    if (token.type === 'end') {
      const last = stack.pop();
      if (last) output.push('}'.repeat(last.count));
      if (token.name === 'div') output.push(' ');
      continue;
    }
    const commands = [];
    if (['i', 'em'].includes(token.name)) commands.push('textit');
    else if (['b', 'strong'].includes(token.name)) commands.push('textbf');
    else if (token.name === 'sup') commands.push('textsuperscript');
    else if (token.name === 'sub') commands.push('textsubscript');
    else if (token.name === 'br') { output.push(' '); continue; }
    const style = Object.fromEntries(token.attrs).style || '';
    if (style.includes('small-caps')) commands.push('textsc');
    if (/font-style\s*:\s*italic/.test(style)) commands.push('textit');
    if (/font-weight\s*:\s*(bold|700)/.test(style)) commands.push('textbf');
    if (/font-style\s*:\s*normal/.test(style)) commands.push('textup');
    if (/vertical-align\s*:\s*super/.test(style)) commands.push('textsuperscript');
    if (/vertical-align\s*:\s*sub/.test(style)) commands.push('textsubscript');
    output.push(...commands.map(c => `\\${c}{`));
    stack.push({ name: token.name, count: commands.length });
  }
  return output.join('').replace(/[\t\r\n ]+/g, ' ').trim();
}

export function validateStyleXML(xml) {
  if (typeof xml !== 'string' || !xml.trim()) throw new Error('CSLファイルが空です。');
  if (new TextEncoder().encode(xml).length > CUSTOM_STYLE_MAX_BYTES) throw new Error('独自CSLは256 KiB以下にしてください。');
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('DOCTYPEやENTITYを含むCSLは読み込めません。');
  const stack = [];
  let rootSeen = false;
  let bibliography = false;
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    const before = xml.slice(cursor, start < 0 ? xml.length : start);
    if (!stack.length && before.trim().replace(/^\ufeff/, '')) throw new Error('CSLのルート要素の外に文字列があります。');
    if (start < 0) break;
    const token = readMarkup(xml, start);
    cursor = token.end;
    if (token.comment || token.instruction) continue;
    if (!token.name) throw new Error('CSLのXML構文を解釈できません。');
    const attrs = Object.fromEntries(token.attrs);
    if (token.attrs.length !== Object.keys(attrs).length) throw new Error('CSLに重複したXML属性があります。');
    if (token.closing) {
      if (stack.pop() !== token.name) throw new Error('CSLの開始タグと終了タグが一致しません。');
      continue;
    }
    if (!stack.length) {
      if (rootSeen || token.name !== 'style' || attrs.xmlns !== NS) throw new Error('CSL標準の名前空間を持つstyle要素が必要です。');
      rootSeen = true;
    }
    if (stack.length === 1 && token.name === 'bibliography') bibliography = true;
    if (token.name === 'link' && attrs.rel === 'independent-parent') {
      throw new Error('依存型CSLです。親となる独立型CSLを指定してください: ' + (attrs.href || '親スタイル未指定'));
    }
    if (!token.selfClosing) stack.push(token.name);
  }
  if (!rootSeen || stack.length) throw new Error('CSLのXML構文が完結していません。');
  if (!bibliography) throw new Error('文献一覧（bibliography）を定義したCSLを指定してください。');
  return xml;
}

function doiURL(doi) {
  const encoded = encodeURIComponent(String(doi)).replace(/%(?:2F|3A|21|24|26|2A|2C|3B|3D|2B)/g, part => decodeURIComponent(part));
  return 'https://doi.org/' + encoded;
}

export function renderCSL(items, { style = 'acs', doi = 'style', title = 'style', customStyleXml = null } = {}) {
  if (!['style', 'omit', 'always'].includes(doi)) throw new Error('DOIの設定が不正です。');
  if (!['style', 'omit'].includes(title)) throw new Error('タイトルの設定が不正です。');
  if (!Array.isArray(items)) throw new Error('書誌データは配列にしてください。');
  const xml = customStyleXml !== null ? validateStyleXML(customStyleXml) : STYLES[style];
  if (!xml) throw new Error('引用スタイルを選択してください。');
  const prepared = structuredClone(items);
  const ids = [];
  for (const [index, item] of prepared.entries()) {
    if (!item || !['string', 'number'].includes(typeof item.id)) throw new Error(`文献${index + 1}にIDがありません。`);
    item.id = String(item.id);
    ids.push(item.id);
    if (doi === 'omit') {
      const removed = item.DOI;
      delete item.DOI;
      if (removed && String(item.URL || '').toLowerCase().includes('doi.org/')) delete item.URL;
    }
    if (title === 'omit' && ['article-journal', 'article-magazine', 'article-newspaper', 'review'].includes(item.type)) {
      delete item.title;
      delete item['title-short'];
    }
  }
  if (new Set(ids).size !== ids.length) throw new Error('文献IDが重複しています。');
  const warnings = [];
  if (doi !== 'style') warnings.push(`DOIの出力をCSLの指定から変更しています（${doi === 'always' ? '常に付記' : '省略'}）。`);
  if (title !== 'style') warnings.push('雑誌論文のタイトルを省略しています。書籍・章・ウェブ資料のタイトルは保持します。');
  if (!customStyleXml && ['rsc', 'rsc-titles'].includes(style)) {
    for (const item of prepared) if (item.type === 'article-journal' && !item.page) {
      warnings.push(`${item.id}: 同梱のRSC書式はページ・論文番号がない場合に年を省略することがあります。早期公開論文の投稿規定を確認してください。`);
    }
  }
  const formats = {};
  const byId = new Map(prepared.map(item => [item.id, item]));
  const oldDebug = CSL.debug;
  try {
    CSL.debug = warning => warnings.push(String(warning));
    if (prepared.length) {
      const sys = {
        retrieveItem(id) {
          const item = byId.get(String(id));
          if (!item) throw new Error('不明な文献IDです。');
          return item;
        },
        retrieveLocale(language) {
          const key = language === 'en' ? 'en-US' : language;
          if (!Object.hasOwn(LOCALES, key)) throw new Error(`${key}のロケールは同梱されていません。en-US/en-GBのCSLを指定してください。`);
          return LOCALES[key];
        },
      };
      const processor = new CSL.Engine(sys, xml);
      processor.updateItems(ids);
      for (const format of ['text', 'html']) {
        processor.setOutputFormat(format);
        const bibliography = processor.makeBibliography();
        if (!bibliography) throw new Error('CSLに文献一覧の定義がありません。');
        const groups = bibliography[0].entry_ids;
        if (groups.some(group => group.length !== 1)) throw new Error('複数文献を一つの項目へ統合するCSLは未対応です。');
        formats[format] = {
          entry_ids: groups.map(group => String(group[0])),
          entries: bibliography[1].map(entry => format === 'html' ? sanitizeHTML(entry) : entry.trim()),
        };
      }
      if (JSON.stringify(formats.text.entry_ids) !== JSON.stringify(formats.html.entry_ids)) throw new Error('出力形式間で文献順が一致しません。');
      for (const [index, id] of formats.text.entry_ids.entries()) {
        const value = String(byId.get(id).DOI || '');
        if (!value) continue;
        const rawURL = 'https://doi.org/' + value;
        const url = doiURL(value);
        formats.text.entries[index] = formats.text.entries[index].split(rawURL).join(url);
        formats.html.entries[index] = formats.html.entries[index].split(escapeHTML(rawURL)).join(escapeHTML(url));
        const present = decodeEntities(formats.text.entries[index]).toLowerCase();
        if (doi === 'always' && !present.includes(value.toLowerCase()) && !present.includes(url.toLowerCase())) {
          formats.text.entries[index] += ' ' + url;
          const link = ` <a href="${escapeHTML(url, true)}">${escapeHTML(url)}</a>`;
          let html = formats.html.entries[index];
          let position = html.lastIndexOf('</div>');
          const inner = html.lastIndexOf('</div>', position - 1);
          if (html.includes('class="csl-right-inline"') && inner >= 0) position = inner;
          html = position >= 0 ? html.slice(0, position) + link + html.slice(position) : html + link;
          formats.html.entries[index] = sanitizeHTML(html);
        }
      }
    } else {
      for (const format of ['text', 'html']) formats[format] = { entries: [], entry_ids: [] };
    }
  } finally {
    CSL.debug = oldDebug;
  }
  formats.latex = { entries: formats.html.entries.map(htmlToLatex), entry_ids: [...formats.html.entry_ids] };
  for (const value of Object.values(formats)) value.text = value.entries.join('\n');
  return { formats, warnings: [...new Set(warnings)], style_id: customStyleXml !== null ? 'custom' : style };
}
