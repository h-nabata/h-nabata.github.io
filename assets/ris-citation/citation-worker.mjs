/* All document processing stays in this worker. Imports are static application
 * assets; no input value is ever used in a URL, fetch, or persistent store. */
import { parseBibliography } from './bibliography-parser.mjs';
import { renderCSL, CUSTOM_STYLE_MAX_BYTES } from './citation-renderer.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 500;

export function convertRequest(request) {
  const id = request?.id ?? null;
  try {
    if (!request || typeof request !== 'object') throw new Error('変換リクエストが不正です。');
    if (typeof request.source !== 'string') throw new Error('RISまたはBibTeXのテキストを指定してください。');
    if (new TextEncoder().encode(request.source).length > MAX_BYTES) throw new Error('文献データは2 MiB以下にしてください。');
    if (request.customStyleXml != null && (typeof request.customStyleXml !== 'string' || new TextEncoder().encode(request.customStyleXml).length > CUSTOM_STYLE_MAX_BYTES)) {
      throw new Error('独自CSLは256 KiB以下のテキストにしてください。');
    }
    const options = request.options || {};
    const parsed = parseBibliography(request.source, {
      inputFormat: request.inputFormat ?? 'auto',
      journalMode: options.journalMode ?? 'auto',
      pages: options.pages ?? 'full',
      journalAbbreviations: options.journalAbbreviations ?? {},
    });
    const diagnostics = [...parsed.diagnostics];
    if (parsed.records.length > MAX_RECORDS) throw new Error('ブラウザ版は500文献までです。入力を分割してください。');
    if (!parsed.items.length) diagnostics.push({ severity: 'error', code: 'no_items', record: null, line: null, message: '変換できる文献がありません。' });
    if (diagnostics.some(d => d.severity === 'error')) return { id, ok: false, items: parsed.items, diagnostics, formats: {}, input_format: parsed.input_format, format_counts: parsed.format_counts };
    const rendered = renderCSL(parsed.items, {
      style: request.style ?? 'acs',
      doi: options.doi ?? 'style',
      title: options.title ?? 'style',
      customStyleXml: request.customStyleXml ?? null,
    });
    for (const message of rendered.warnings) diagnostics.push({ severity: 'warning', code: 'renderer', record: null, line: null, message });
    rendered.formats['csl-json'] = { text: JSON.stringify(parsed.items, null, 2) };
    return { id, ok: true, items: parsed.items, diagnostics, formats: rendered.formats, style_id: rendered.style_id, input_format: parsed.input_format, format_counts: parsed.format_counts };
  } catch (error) {
    return { id, ok: false, items: [], formats: {}, diagnostics: [{ severity: 'error', code: 'conversion_error', record: null, line: null, message: error instanceof Error ? error.message : String(error) }] };
  }
}

// The guard keeps the same worker pipeline importable by Node's test runner.
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof document === 'undefined') {
  self.onmessage = event => self.postMessage(convertRequest(event.data));
  self.postMessage({ type: 'ready' });
}
