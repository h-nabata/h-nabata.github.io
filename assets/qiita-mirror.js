document.addEventListener('DOMContentLoaded', async () => {
  const article = document.getElementById('mirror-article');
  if (article) {
    const toc = document.getElementById('mirror-toc-list');
    const ul = document.createElement('ul');
    article.querySelectorAll('h1,h2,h3').forEach((h,i) => {
      const id=h.querySelector('.fragment[id]')?.id || h.id || `mirror-heading-${i}`;
      if (!h.id && !h.querySelector('.fragment[id]')) h.id=id;
      const li=document.createElement('li');
      if (h.tagName==='H3') li.className='toc-sub';
      const a=document.createElement('a');a.href='#'+encodeURIComponent(id);a.textContent=h.textContent.trim();li.append(a);ul.append(li);
    });
    toc.append(ul);
    if (!ul.children.length) toc.parentElement.hidden=true;
    // Qiita keeps fenced math in code frames and inserts BR into display math.
    if (window.katex) article.querySelectorAll('.code-frame[data-lang="math"]').forEach(frame=>{
      const source=frame.querySelector('code')?.textContent;
      if(source){const output=document.createElement('div');output.className='mirror-display-math';window.katex.render(source,output,{displayMode:true,throwOnError:false});frame.replaceWith(output);}
    });
    article.querySelectorAll('p').forEach(p=>{
      if(p.textContent.trim().startsWith('$$') && p.textContent.trim().endsWith('$$') && [...p.children].every(el=>el.tagName==='BR')) p.querySelectorAll('br').forEach(br=>br.replaceWith(document.createTextNode('\n')));
    });
    if (typeof window.renderMathInElement==='function') window.renderMathInElement(article,{delimiters:[{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'\\(',right:'\\)',display:false},{left:'$',right:'$',display:false}],throwOnError:false});
    if (article.querySelector('.mermaid')) {
      try { const {default:mermaid}=await import('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs');mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'default'});await mermaid.run({nodes:article.querySelectorAll('.mermaid')}); } catch(e) { console.warn('Mermaid diagram source is preserved.',e); }
    }
  }
  const input = document.getElementById('mirror-query');
  if (!input) return;
  const normalize = s => s.normalize('NFKC').toLowerCase();
  const groups = [...document.querySelectorAll('.mirror-category-section')].map(section => ({
    section,
    link: document.querySelector(`.mirror-category-nav a[href="#${section.id}"]`),
    count: section.querySelector('h2 small'),
    cards: [...section.querySelectorAll('.mirror-card')].map(card => ({card, text: normalize(card.dataset.search)}))
  }));
  const total = groups.reduce((n, group) => n + group.cards.length, 0);
  const status = document.getElementById('mirror-filter-status');
  function filter() {
    const words = normalize(input.value).split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const group of groups) {
      let count = 0;
      for (const {card, text} of group.cards) {
        card.hidden = !words.every(word => text.includes(word));
        if (!card.hidden) count++;
      }
      visible += count;
      group.section.hidden = group.link.hidden = count === 0;
      group.count.textContent = `（${count}件）`;
    }
    status.textContent = visible ? `${total}記事中 ${visible}件を表示` :
      '一致する記事はありません。検索語を減らすか、別のタグを試してください。';
    const url = new URL(location.href);
    if (input.value.trim()) url.searchParams.set('q', input.value.trim());
    else url.searchParams.delete('q');
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }
  input.value = (new URLSearchParams(location.search).get('q') || '').slice(0, input.maxLength);
  input.addEventListener('input', event => { if (!event.isComposing) filter(); });
  input.addEventListener('compositionend', filter);
  filter();
});
