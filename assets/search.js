(() => {
  'use strict';
  const root = document.querySelector('.site-search');
  if (!root) return;
  const el = part => document.getElementById('site-search-' + part);
  const form = el('form'), input = el('query'), scope = el('scope'), status = el('status');
  const results = el('results'), more = el('more'), retry = el('retry');
  const labels = {tool:'研究ツール', guide:'操作ガイド・検証記録', article:'記事・ノート', qiita:'Qiita記事'};
  const chunk = 25;
  let index, timer, revision = 0, matches = [], shown = 0, terms = [];

  function category(path) {
    if (['/molecule-visualizer/', '/grrm-input-check.html', '/reaction-network.html', '/ris-citation.html', '/markdown-table.html'].includes(path)) return 'tool';
    if (path.startsWith('/molecule-visualizer/')) return 'guide';
    if (path !== '/qiita/' && path.startsWith('/qiita/')) return 'qiita';
    return 'article';
  }

  function prepare(page) {
    const url = new URL(page.url, location.href);
    if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return null;
    const title = page.title || url.pathname;
    // Keep the original case for molecular formulae, commands and identifiers.
    const text = (page.content || '').replace(/{%[^%]*%}/g, ' ')
      .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) =>
        ({amp:'&', lt:'<', gt:'>', quot:'"', '#39':"'", nbsp:' '})[name])
      .replace(/\s+/g, ' ').trim();
    const normalized = text.normalize('NFKC');
    // Preserve typography (e.g. H₂O) whenever the offsets are still valid.
    return {title, url, text: normalized.length === text.length ? text : normalized,
      heading: title.normalize('NFKC').toLowerCase(), body: normalized.toLowerCase(), category: category(url.pathname)};
  }

  function loadIndex() {
    // One fetch and one normalization pass, even with input arriving during load.
    return index ??= fetch(root.dataset.searchIndex, {credentials:'same-origin'})
      .then(response => {
        if (!response.ok) throw Error('index unavailable');
        return response.json();
      })
      .then(data => data.map(prepare).filter(Boolean))
      .catch(error => { index = null; throw error; });
  }

  function rank(page, query) {
    let score = query && page.heading.includes(query) ? 100 : 0;
    for (const term of terms) {
      const inTitle = page.heading.includes(term);
      let offset = page.body.indexOf(term);
      if (offset === -1 && !inTitle) return -1;
      if (inTitle) score += 30;
      for (let n = 0; offset !== -1 && n < 10; n++) {
        score += 2;
        offset = page.body.indexOf(term, offset + term.length);
      }
    }
    return score;
  }

  function excerpt(page) {
    let offset = Infinity;
    for (const term of terms) {
      const found = page.body.indexOf(term);
      if (found >= 0) offset = Math.min(offset, found);
    }
    const text = page.text;
    let start = Number.isFinite(offset) ? Math.max(0, offset - 65) : 0;
    if (text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start--;
    let end = start + 200;
    if (text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end++;
    const snippet = document.createElement('p');
    const slice = text.slice(start, end);
    if (start) snippet.append('…');
    const normalized = slice.normalize('NFKC').toLowerCase();
    let cursor = 0;
    if (normalized.length === slice.length) {
      while (cursor < slice.length) {
        let next = -1, length = 0;
        for (const term of terms) {
          const at = normalized.indexOf(term, cursor);
          if (at !== -1 && (next < 0 || at < next)) { next = at; length = term.length; }
        }
        if (next < 0) break;
        const mark = document.createElement('mark');
        mark.textContent = slice.slice(next, next + length);
        snippet.append(slice.slice(cursor, next), mark);
        cursor = next + length;
      }
    }
    snippet.append(slice.slice(cursor), end < text.length ? '…' : '');
    return snippet;
  }

  function renderNext() {
    const block = document.createDocumentFragment();
    const end = Math.min(shown + chunk, matches.length);
    for (; shown < end; shown++) {
      const page = matches[shown].page;
      const item = document.createElement('li');
      const heading = document.createElement('h2');
      const link = document.createElement('a');
      link.textContent = page.title;
      const jump = terms.find(term => page.body.includes(term));
      link.href = page.url.href + (jump && !page.url.hash ? '#:~:text=' + encodeURIComponent(jump).replace(/-/g,'%2D') : '');
      heading.append(link);
      const category = document.createElement('small');
      category.textContent = labels[page.category];
      item.append(category, heading, excerpt(page));
      block.append(item);
    }
    const firstNew = block.querySelector('a');
    results.append(block);
    status.textContent = matches.length ? matches.length + '件中 ' + shown + '件を表示しています。' :
      '見つかりませんでした。検索語を減らすか、検索範囲を変更してください。';
    more.hidden = shown >= matches.length;
    more.textContent = '次の' + Math.min(chunk, matches.length - shown) + '件を表示';
    return firstNew;
  }

  async function search(token) {
    const raw = input.value.trim().replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
    const query = raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
    const url = new URL(location.href);
    if (raw) url.searchParams.set('q', raw);
    else url.searchParams.delete('q');
    if (scope.value !== 'all') url.searchParams.set('scope', scope.value);
    else url.searchParams.delete('scope');
    if (url.href !== location.href) history.replaceState(history.state, '', url);
    results.replaceChildren();
    more.hidden = retry.hidden = true;
    shown = 0;
    if (!query && scope.value === 'all') {
      status.textContent = '検索語を入力するか、検索範囲を選んで一覧を表示できます。';
      return;
    }
    status.textContent = '検索索引を読み込んでいます…';
    let pages;
    try { pages = await loadIndex(); }
    catch {
      if (token !== revision) return;
      status.textContent = '検索索引を読み込めませんでした。通信状態を確認して再度お試しください。';
      retry.hidden = false;
      return;
    }
    if (token !== revision) return;
    terms = [...new Set(query.split(' ').filter(Boolean))].sort((a,b) => b.length - a.length);
    matches = [];
    for (const page of pages) {
      if (scope.value !== 'all' && page.category !== scope.value) continue;
      const score = rank(page, query);
      if (score >= 0) matches.push({page, score});
    }
    matches.sort((a,b) => b.score - a.score || a.page.title.localeCompare(b.page.title,'ja'));
    renderNext();
  }

  function schedule(delay = 0) {
    clearTimeout(timer);
    const token = ++revision;
    if (delay) timer = setTimeout(() => search(token), delay);
    else search(token);
  }
  function restore() {
    const params = new URLSearchParams(location.search);
    input.value = (params.get('q') || '').slice(0, input.maxLength);
    const saved = params.get('scope');
    scope.value = Object.hasOwn(labels, saved) ? saved : 'all';
    schedule();
  }
  form.addEventListener('submit', event => { event.preventDefault(); schedule(); });
  input.addEventListener('compositionstart', () => { clearTimeout(timer); ++revision; });
  input.addEventListener('input', event => { if (!event.isComposing) schedule(140); });
  input.addEventListener('compositionend', () => schedule(140));
  scope.addEventListener('change', () => schedule());
  el('clear').addEventListener('click', () => {
    input.value = '';
    scope.value = 'all';
    schedule();
    input.focus();
  });
  more.addEventListener('click', () => renderNext()?.focus());
  retry.addEventListener('click', () => schedule());
  window.addEventListener('popstate', restore);
  restore();
})();
