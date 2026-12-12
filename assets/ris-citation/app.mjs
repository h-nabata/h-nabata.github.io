/* Local-only user interface. Bibliographies never leave the browser.
 * No fetch, analytics, storage, service worker or remote conversion service. */
import { STYLE_REGISTRY, DEMO_RIS } from './citation-data.mjs';
import { BIBTEX_SAMPLES, DEMO_BIBTEX } from './bibtex-samples.mjs';

const $ = id => document.getElementById(id);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 20;
const CUSTOM_MAX_BYTES = 256 * 1024;
const bytes = value => new TextEncoder().encode(value).length;
const tabs = [...document.querySelectorAll('[data-format]')];
const sampleRecords = DEMO_RIS.trim().split(/\n\s*\n(?=TY\s+-)/);
const samples = { neb: sampleRecords[0], b97: sampleRecords[1], nequip: sampleRecords[2], all: DEMO_RIS, bibtex: BIBTEX_SAMPLES[0], 'bibtex-all': DEMO_BIBTEX };
let worker = null;
let readyPromise = null;
let readyReject = null;
let readyTimer = null;
let ready = false;
let revision = 0;
let importRevision = 0;
let previousSource = null;
let requestId = 0;
let job = null;
let result = null;
let format = 'html';
let customStyleXml = null;
let customReadRevision = 0;

for (const [key, entry] of Object.entries(STYLE_REGISTRY)) {
  const option = new Option(entry.label, key);
  option.title = entry.description;
  if (key === 'acs') $('style').replaceChildren(option);
  else $('style').append(option);
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('is-error', error);
}

function setBusy(value) {
  $('cancel').hidden = !value;
  $('convert').textContent = value ? '変換中…' : '変換する';
  $('convert').disabled = !ready || value;
  $('output').setAttribute('aria-busy', String(value));
}

function exportState() {
  $('copy').disabled = !result;
  $('download').disabled = !result;
  $('copy').textContent = format === 'html' ? '書式付きコピー' : 'コピー';
}

function emptyOutput(message) {
  const paragraph = document.createElement('p');
  paragraph.className = 'empty-state';
  paragraph.textContent = message;
  $('output').replaceChildren(paragraph);
}

function showDiagnostics(diagnostics) {
  $('diagnostics').replaceChildren();
  if (!diagnostics?.length) return;
  const details = document.createElement('details');
  const errors = diagnostics.filter(item => item.severity === 'error').length;
  details.className = errors ? 'notice error' : 'notice warning';
  details.open = errors > 0;
  const summary = document.createElement('summary');
  summary.textContent = errors ? `入力を確認してください（${errors}件のエラー）` : `書誌情報の確認事項：${diagnostics.length}件`;
  const list = document.createElement('ul');
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'quiet';
  // Keep the blocking errors visible even in a long list of warnings.
  const ordered = errors ? diagnostics.filter(item => item.severity === 'error')
    .concat(diagnostics.filter(item => item.severity !== 'error')) : diagnostics;
  let shown = 0;
  function showBatch() {
    const next = Math.min(shown + 100, ordered.length);
    for (; shown < next; shown++) {
      const item = ordered[shown];
      const li = document.createElement('li');
      const location = [item.record != null ? `文献${item.record}` : '', item.line != null ? `${item.line}行目` : ''].filter(Boolean).join('・');
      if (item.line > 0) {
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'quiet';
        jump.textContent = location;
        jump.addEventListener('click', () => selectSourceLine(item.line));
        li.append(jump, ' ', item.message);
      } else li.textContent = (location ? location + '　' : '') + item.message;
      list.append(li);
    }
    more.hidden = shown >= ordered.length;
    more.textContent = `続きを表示（残り${ordered.length - shown}件）`;
  }
  more.addEventListener('click', () => {
    const top = list.scrollHeight;
    showBatch();
    list.scrollTop = top;
  });
  showBatch();
  details.append(summary, list, more);
  $('diagnostics').append(details);
}

function selectSourceLine(line) {
  const field = $('source');
  const text = field.value;
  let start = 0;
  for (let number = 1; number < line; number++) {
    const newline = text.indexOf('\n', start);
    if (newline < 0) return;
    start = newline + 1;
  }
  const end = text.indexOf('\n', start);
  field.focus();
  field.setSelectionRange(start, end === -1 ? text.length : end);
  field.scrollIntoView({block: 'center'});
}

function reportError(message) {
  status(message, true);
  showDiagnostics([{ severity: 'error', message }]);
  emptyOutput('入力を確認してから、もう一度変換してください。');
  result = null;
  exportState();
}

function stopWorker() {
  if (job) clearTimeout(job.timer);
  job = null;
  clearTimeout(readyTimer);
  if (worker) worker.terminate();
  worker = null;
  ready = false;
  document.documentElement.dataset.citationReady = 'false';
  if (readyReject) readyReject(new Error('初期化を中断しました。'));
  readyReject = null;
  readyPromise = null;
}

function ensureWorker() {
  if (readyPromise) return readyPromise;
  $('engine-status').textContent = '準備中…';
  $('style').disabled = false;
  setBusy(false);
  readyPromise = new Promise((resolve, reject) => {
    readyReject = reject;
    const activeWorker = new Worker(new URL('./citation-worker.mjs?v=review-20261212', import.meta.url), { type: 'module' });
    worker = activeWorker;
    readyTimer = setTimeout(() => {
      if (worker !== activeWorker) return;
      reject(new Error('引用エンジンを読み込めませんでした。ページを再読み込みしてください。'));
      stopWorker();
      $('engine-status').textContent = '読み込み失敗';
    }, 20000);
    activeWorker.onerror = () => {
      if (worker !== activeWorker) return;
      reject(new Error('引用エンジンでエラーが発生しました。ページを再読み込みしてください。'));
      stopWorker();
      setBusy(false);
      $('engine-status').textContent = '読み込み失敗';
      reportError('引用エンジンでエラーが発生しました。ページを再読み込みしてください。');
    };
    activeWorker.onmessage = event => {
      if (worker !== activeWorker) return;
      const message = event.data;
      if (message.type === 'ready') {
        clearTimeout(readyTimer);
        readyReject = null;
        ready = true;
        document.documentElement.dataset.citationReady = 'true';
        $('engine-status').textContent = '準備完了';
        $('style').disabled = false;
        setBusy(false);
        resolve();
        return;
      }
      if (!job || message.id !== job.id || job.revision !== revision) return;
      clearTimeout(job.timer);
      job = null;
      setBusy(false);
      showDiagnostics(message.diagnostics);
      if (!message.ok) {
        result = null;
        $('count').textContent = '';
        status('変換できませんでした。確認事項をご覧ください。', true);
        emptyOutput('入力を確認してから、もう一度変換してください。');
      } else {
        result = message;
        $('count').textContent = `${message.items.length}件`;
        const inputLabels = { ris: 'RIS', bibtex: 'BibTeX', mixed: 'RIS + BibTeX' };
        $('detected-format').textContent = `読み取り形式：${inputLabels[message.input_format] || 'RIS'}`;
        status(`${message.items.length}件の引用文献を作成しました。`);
        showOutput();
      }
      exportState();
    };
  });
  return readyPromise;
}

function invalidate(message = '入力を変更しました。「変換する」を押してください。') {
  revision++;
  if (job) {
    stopWorker();
    ensureWorker().catch(error => reportError(error.message));
  }
  result = null;
  $('count').textContent = '';
  $('detected-format').textContent = '';
  $('diagnostics').replaceChildren();
  emptyOutput('変換後の引用文献がここに表示されます。');
  setBusy(false);
  exportState();
  status(message);
}

async function convert() {
  invalidate('変換しています…');
  const currentRevision = revision;
  const source = $('source').value;
  if (!source.trim()) {
    status('RIS / BibTeXファイルを読み込むか、テキストを貼り付けてください。');
    $('source').focus();
    return;
  }
  if (bytes(source) > MAX_BYTES) {
    reportError('入力はUTF-8換算で2 MiBまでです。文献データを分割してください。');
    return;
  }
  try {
    await ensureWorker();
    if (revision !== currentRevision) return;
    const id = ++requestId;
    job = { id, revision: currentRevision, timer: setTimeout(() => {
      if (!job || job.id !== id) return;
      stopWorker();
      setBusy(false);
      reportError('変換に時間がかかるため中止しました。文献数を減らすか、標準スタイルで試してください。');
      ensureWorker().catch(error => reportError(error.message));
    }, 45000) };
    setBusy(true);
    worker.postMessage({
      id, source, inputFormat: $('input-format').value, style: $('style').value,
      options: { journalMode: $('journal').value, pages: $('pages').value, doi: $('doi').value, title: $('title-mode').value },
      customStyleXml,
    });
  } catch (error) {
    if (revision === currentRevision) reportError(error.message);
  }
}

function showOutput() {
  exportState();
  if (!result) return;
  $('output').classList.toggle('plain-output', format !== 'html');
  if (format === 'html') {
    // Only citation-renderer.mjs's allowlisted, reconstructed HTML reaches here.
    $('output').innerHTML = result.formats.html.text;
    for (const link of $('output').querySelectorAll('a')) {
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
    }
  } else {
    const pre = document.createElement('pre');
    pre.textContent = result.formats[format].text;
    $('output').replaceChildren(pre);
  }
}

function switchFormat(next, focus = false) {
  format = next;
  for (const tab of tabs) {
    const active = tab.dataset.format === next;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (focus && active) tab.focus();
  }
  $('output').setAttribute('aria-labelledby', `tab-${next}`);
  showOutput();
  exportState();
}

async function readFile(file, encoding) {
  const buffer = new Uint8Array(await file.arrayBuffer());
  let selected = encoding;
  if (encoding === 'utf-8') {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) selected = 'utf-16le';
    else if (buffer[0] === 0xfe && buffer[1] === 0xff) selected = 'utf-16be';
  }
  let text;
  try { text = new TextDecoder(selected, { fatal: true }).decode(buffer); }
  catch { throw new Error(`「${file.name}」の文字コードを読み取れません。「ファイルの文字コード」を選び直して、再度読み込んでください。`); }
  if (text.includes('\0')) throw new Error(`「${file.name}」にテキスト以外のデータがあります。RIS / BibTeX形式のファイルを選んでください。`);
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

// Keep a single in-memory undo point. Editing or clearing the current
// source discards it, so restoring can never overwrite a newer manual edit.
function rememberSource() {
  const source = $('source').value;
  previousSource = source.trim() ? {source, format: $('input-format').value, files: $('file-list').textContent} : null;
  $('restore-source').hidden = !previousSource;
}
function forgetSource() {
  previousSource = null;
  $('restore-source').hidden = true;
}
$('restore-source').addEventListener('click', () => {
  if (!previousSource) return;
  importRevision++;
  $('source').value = previousSource.source;
  $('input-format').value = previousSource.format;
  $('file-list').textContent = previousSource.files;
  forgetSource();
  void convert();
});

async function importFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const token = ++importRevision;
  invalidate('ファイルを読み込んでいます…');
  const append = $('load-mode').value === 'append';
  const previous = append ? $('source').value : '';
  const encoding = $('encoding').value;
  try {
    if (files.length > MAX_FILES) throw new Error('一度に読み込めるファイルは20件までです。');
    if (files.some(file => !/\.(ris|bib|bibtex|txt)$/i.test(file.name))) throw new Error('.ris / .bib / .bibtex / .txt ファイルを選んでください。');
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) throw new Error('ファイルの合計は2 MiBまでです。文献データを分割してください。');
    const texts = await Promise.all(files.map(file => readFile(file, encoding)));
    if (token !== importRevision) return;
    for (const [index, text] of texts.entries()) {
      if (!text.trim()) throw new Error(`「${files[index].name}」が空です。入力は変更していません。`);
      // A file with no records could silently disappear after concatenation.
      // Allow a separate @string library and leave grammar checks to the Worker.
      if ((texts.length > 1 || previous.trim()) &&
          !/^[ \t]*[a-z0-9]{2}[ \t]+-/im.test(text) &&
          !/@[a-z][a-z0-9_:-]*\s*[({]/i.test(text)) {
        throw new Error(`「${files[index].name}」にRISまたはBibTeXの記述が見つかりません。入力は変更していません。`);
      }
    }
    const source = [previous, ...texts].filter(text => text.trim()).join('\n\n');
    if (bytes(source) > MAX_BYTES) throw new Error('追加後の入力はUTF-8換算で2 MiBまでです。文献データを分割してください。');
    rememberSource();
    $('source').value = source;
    if (!append) { $('source').scrollTop = 0; $('source').scrollLeft = 0; }
    $('file-list').textContent = `${append ? '追加' : '読み込み'}：${files.map(file => file.name).join('、')}`;
    await convert();
  } catch (error) {
    if (token === importRevision) reportError(error.message);
  }
}

$('ris-files').addEventListener('change', event => {
  const files = [...event.target.files];
  event.target.value = '';
  void importFiles(files);
});
const chooseFiles = () => $('ris-files').click();
$('choose-files').addEventListener('click', chooseFiles);
$('drop-zone').addEventListener('click', chooseFiles);
$('drop-zone').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseFiles(); }
});
let dragDepth = 0;
for (const type of ['dragover', 'drop']) document.addEventListener(type, event => {
  if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
});
$('drop-zone').addEventListener('dragenter', event => {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  $('drop-zone').classList.add('is-dragging');
});
$('drop-zone').addEventListener('dragover', event => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});
$('drop-zone').addEventListener('dragleave', () => {
  if (--dragDepth <= 0) { dragDepth = 0; $('drop-zone').classList.remove('is-dragging'); }
});
$('drop-zone').addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  $('drop-zone').classList.remove('is-dragging');
  void importFiles(event.dataTransfer.files);
});

$('source').addEventListener('input', () => { importRevision++; forgetSource(); $('file-list').textContent = ''; invalidate(); });
$('source').addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void convert(); }
});
$('convert').addEventListener('click', () => void convert());
$('cancel').addEventListener('click', () => invalidate('変換を中止しました。入力内容は保持しています。'));
$('clear').addEventListener('click', () => {
  importRevision++;
  forgetSource();
  $('source').value = '';
  $('ris-files').value = '';
  $('file-list').textContent = '';
  invalidate('入力をクリアしました。');
});
$('load-sample').addEventListener('click', () => {
  importRevision++;
  rememberSource();
  $('input-format').value = 'auto';
  $('source').value = samples[$('sample').value] || DEMO_RIS;
  $('source').scrollTop = 0;
  $('source').scrollLeft = 0;
  $('file-list').textContent = 'サンプルの書誌情報を読み込みました。';
  void convert();
});
for (const id of ['style', 'journal', 'pages', 'doi', 'title-mode', 'input-format']) $(id).addEventListener('change', () => {
  if (id === 'style') clearCustom(false);
  if ($('source').value.trim()) void convert();
  else invalidate('RIS / BibTeXを読み込んでください。');
});
for (const tab of tabs) {
  tab.addEventListener('click', () => switchFormat(tab.dataset.format));
  tab.addEventListener('keydown', event => {
    const index = tabs.indexOf(tab);
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (next !== null) { event.preventDefault(); switchFormat(tabs[next].dataset.format, true); }
  });
}

function clearCustom(reconvert = true) {
  customReadRevision++;
  customStyleXml = null;
  $('custom-style').value = '';
  $('custom-state').hidden = true;
  $('custom-name').textContent = '';
  if (reconvert && $('source').value.trim()) void convert();
}
$('clear-custom').addEventListener('click', () => clearCustom());
$('custom-style').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const token = ++customReadRevision;
  invalidate('CSLファイルを読み込んでいます…');
  try {
    if (file.size > CUSTOM_MAX_BYTES) throw new Error('独自CSLは256 KiBまでです。');
    const xml = await readFile(file, 'utf-8');
    if (token !== customReadRevision) return;
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('DOCTYPE / ENTITYを含むCSLは読み込めません。');
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror') || document.documentElement.localName !== 'style') throw new Error('有効なCSL形式のXMLを選んでください。');
    if (document.querySelector('link[rel="independent-parent"]')) throw new Error('依存型CSLです。参照先の独立型CSLファイルを読み込んでください。');
    if (!document.getElementsByTagNameNS('*', 'bibliography').length) throw new Error('文献リスト（bibliography）の定義があるCSLを選んでください。');
    customStyleXml = xml;
    $('custom-name').textContent = `適用中：${file.name}`;
    $('custom-state').hidden = false;
    if ($('source').value.trim()) await convert();
    else status('独自CSLを読み込みました。RIS / BibTeXを読み込んでください。');
  } catch (error) {
    if (token === customReadRevision) reportError(error.message);
  }
});

$('copy').addEventListener('click', async () => {
  if (!result) return;
  const copiedRevision = revision;
  const selected = format;
  const value = result.formats[selected].text;
  try {
    if (selected === 'html' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([value], { type: 'text/html' }),
        'text/plain': new Blob([result.formats.text.text], { type: 'text/plain' }),
      })]);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(selected === 'html' ? result.formats.text.text : value);
    } else {
      const helper = document.createElement('textarea');
      helper.value = selected === 'html' ? result.formats.text.text : value;
      helper.className = 'clipboard-helper';
      $('main').append(helper);
      helper.select();
      const copied = document.execCommand('copy');
      helper.remove();
      if (!copied) throw new Error('clipboard');
    }
    if (revision === copiedRevision) status(selected === 'html' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write ? '書式付きの引用文献をコピーしました。' : 'テキストをコピーしました。');
  } catch {
    if (revision === copiedRevision) status('コピーできませんでした。ブラウザの許可を確認するか、「保存」を使ってください。', true);
  }
});

$('download').addEventListener('click', () => {
  if (!result) return;
  const types = { html: ['html', 'text/html'], text: ['txt', 'text/plain'], latex: ['tex', 'application/x-tex'], 'csl-json': ['json', 'application/json'] };
  const [extension, type] = types[format];
  let text = result.formats[format].text;
  if (format === 'html') text = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>References</title></head><body>\n' + text + '\n</body></html>\n';
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `references-${customStyleXml ? 'custom' : $('style').value}.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  status('引用文献の保存を開始しました。');
});

ensureWorker().catch(error => reportError(error.message));
