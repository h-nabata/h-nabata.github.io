(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const formats = {md:'Markdown', tsv:'Excel（TSV）', csv:'CSV', html:'HTML', json:'JSON', sql:'SQL実行結果', tex:'LaTeX'};
  const aligns = {normal:'標準', left:'左揃え', center:'中央揃え', right:'右揃え', numeric:'数値を右揃え'};
  const {raw, result, src, dest, header, align, grid} = Object.fromEntries(
    ['raw','result','src','dest','header','align','grid'].map(id => [id, $(id)]));
  for (const [key, name] of Object.entries(formats)) {
    if (key !== 'tex') src.add(new Option(name, key));
    if (key !== 'sql') dest.add(new Option(name, key));
  }
  for (const [key, name] of Object.entries(aligns)) align.add(new Option(name, key));
  align.add(new Option('列ごと', 'mixed'));
  align.lastElementChild.disabled = true;

  const limit = 100000;
  function check(count) {
    if (count > limit) throw Error('表が大きすぎます。10万セル以内に分けてください。');
  }

  // Parse quoted spreadsheet fields, including embedded line breaks and doubled quotes.
  function delimited(s, sep) {
    const rows = [];
    let row = [], value = '', quoted = false, count = 0;
    for (let i = 0; i <= s.length; i++) {
      const ch = s[i];
      if (quoted) {
        if (ch === undefined) throw Error('引用符が閉じていません。');
        if (ch !== '"') value += ch;
        else if (s[i+1] === '"') { value += '"'; i++; }
        else quoted = false;
      } else if (ch === '"' && !value) quoted = true;
      else if (ch === sep || ch === '\n' || ch === undefined) {
        check(++count);
        row.push(value);
        value = '';
        if (ch !== sep) { rows.push(row); row = []; }
      } else value += ch;
    }
    return rows;
  }

  function pipes(s) {
    let line = s.trim().replace(/^\|/, '');
    const cells = [];
    let field = '';
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\' && ['|','\\'].includes(line[i+1])) field += line[++i];
      else if (line[i] === '|') { cells.push(field); field = ''; }
      else field += line[i];
    }
    if (field || !cells.length) cells.push(field);
    return cells.map(x => x.trim().replace(/<br\s*\/?>/gi, '\n')
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
  }
  const separator = line => line?.includes('-') && pipes(line).every(x => /^:?-+:?$/.test(x));

  function htmlRows(s) {
    // Keep all input in inert template content. Never mount user markup.
    const template = document.createElement('template');
    template.innerHTML = s;
    const table = template.content.querySelector('table');
    if (!table) throw Error('table要素が見つかりません。');
    table.querySelectorAll('style,script,table').forEach(el => el.remove());
    table.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
    const rows = Array.from(table.rows, () => []);
    let count = 0;
    Array.from(table.rows).forEach((tr, i) => {
      let j = 0;
      for (const cell of tr.cells) {
        while (rows[i][j] !== undefined) j++;
        const end = Math.min(rows.length, i + (cell.rowSpan || rows.length));
        count += (end-i)*cell.colSpan;
        check(count);
        const value = cell.textContent.trim();
        for (let r = i; r < end; r++)
          for (let c = j; c < j + cell.colSpan; c++) rows[r][c] = value;
        j += cell.colSpan;
      }
    });
    return rows;
  }

  function jsonRows(s) {
    let data;
    try { data = JSON.parse(s); } catch { throw Error('JSONの構文を確認してください。'); }
    if (!Array.isArray(data)) data = [data];
    if (!data.every(Array.isArray)) {
      if (!data.every(x => x && typeof x === 'object' && !Array.isArray(x)))
        throw Error('JSONにはオブジェクトの配列か二次元配列を指定してください。');
      const keys = [...new Set(data.flatMap(Object.keys))];
      check(keys.length * (data.length + 1));
      data = [keys, ...data.map(obj => keys.map(k => Object.hasOwn(obj,k) ? obj[k] : ''))];
    }
    return data.map(row => row.map(x => typeof x === 'string' ? x : JSON.stringify(x)));
  }

  const rule = /^\s*\+?[-=]+(?:\+[-=]+)*\+?\s*$/;
  function detect(s, lines) {
    if (/^\s*</.test(s) && /<table\b/i.test(s)) return 'html';
    if (/^\s*[\[{]/.test(s) && !lines[0].includes('\t') && !separator(lines[1])) return 'json';
    if (lines[0].includes('\t')) return 'tsv';
    if (lines.slice(0,3).some(x => x.includes('+') && rule.test(x))) return 'sql';
    if (lines[0].includes('|') && (separator(lines[1]) || /^\s*\|/.test(s))) return 'md';
    return 'csv';
  }
  function parse(s) {
    const lines = s.split('\n');
    const type = src.value === 'auto' ? detect(s,lines) : src.value;
    let rows, alignment = [];
    if (type === 'html') rows = htmlRows(s);
    else if (type === 'json') rows = jsonRows(s);
    else if (type === 'sql') {
      rows = lines.filter(x => x.includes('|') && !rule.test(x)).map(x => {
        const line = x.trim();
        return (line.startsWith('|') && line.endsWith('|') ? line.slice(1,-1) : line).split('|').map(v => v.trim());
      });
    } else if (type === 'md') {
      rows = lines.filter(x => x.trim()).map(pipes);
      if (separator(lines[1])) alignment = rows.splice(1,1)[0].map(x =>
        x.endsWith(':') ? (x.startsWith(':') ? 'center' : 'right') : x.startsWith(':') ? 'left' : 'normal');
    } else rows = delimited(s, type === 'csv' ? ',' : '\t');
    const width = rows.reduce((n,row) => Math.max(n,row.length),0);
    if (!width) throw Error('表のデータが見つかりません。');
    check(width * rows.length);
    for (const row of rows) {
      for (let j=0; j<width; j++) row[j] ??= '';
    }
    return {rows, type, alignment};
  }

  const {escape} = MTFormat;
  function latex(rows, positions) {
    const special = {'\\':'\\textbackslash{}','~':'\\textasciitilde{}','^':'\\textasciicircum{}','\n':' '};
    const cell = x => x.replace(/[\\~^\n&%$#_{}]/g, c => special[c] || '\\'+c);
    const spec = positions.map(p => p === 'normal' ? 'l' : p[0]).join('');
    return ['\\begin{tabular}{'+spec+'}', '\\hline',
      ...rows.map((row,i) => row.map(cell).join(' & ') + ' \\\\' + (!i && header.checked ? '\n\\hline' : '')),
      '\\hline','\\end{tabular}'].join('\n');
  }
  function serialize(rows, type, positions) {
    if (type === 'md') return MTFormat.markdown(rows,positions,header.checked,$('pad').checked);
    if (type === 'tex') return latex(rows,positions);
    if (type === 'json') return JSON.stringify(rows,null,2);
    if (type === 'html') return '<table>\n' + rows.map((row,i) => {
      const tag = !i && header.checked ? 'th' : 'td';
      return '  <tr>' + row.map((x,j) => {
        const attr = positions[j] === 'normal' ? '' : ' align="'+positions[j]+'"';
        return '<'+tag+attr+'>'+escape(x).replaceAll('\n','<br>')+'</'+tag+'>';
      }).join('')+'</tr>';
    }).join('\n') + '\n</table>';
    return MTFormat.delimited(rows,type);
  }

  let rows = [], type = '', choices = [], history = [], version = 0;
  const positions = () => MTFormat.positions(rows,choices,header.checked);
  // Keep the complete data for downloads and clipboard operations, while avoiding
  // layout of very large textareas until the user requests the full document.
  const full = new Map();
  function showText(area,text) {
    const button = $(area.id+'More');
    button.hidden = text.length <= 100000;
    if (button.hidden) full.delete(area);
    else full.set(area,text);
    area.readOnly = area === result || !button.hidden;
    area.value = button.hidden ? text : text.slice(0,12000)+'\n…';
  }
  const whole = area => full.get(area) ?? area.value;
  function expand(area) {
    if (!full.has(area)) return;
    area.value = full.get(area);
    full.delete(area);
    area.readOnly = area === result;
    $(area.id+'More').hidden = true;
  }
  for (const area of [raw,result]) $(area.id+'More').onclick = () => expand(area);
  function output(prepared) {
    $('notice').textContent = '';
    $('msg').textContent = '';
    $('padLabel').hidden = dest.value !== 'md';
    try { showText(result,prepared ?? (rows.length ? serialize(rows,dest.value,positions()) : '')); }
    catch (err) { showText(result,''); $('msg').textContent = err.message; }
    $('copy').disabled = $('save').disabled = !result.value;
    $('swap').disabled = !result.value || dest.value === 'tex';
    $('exportBook').disabled = $('transpose').disabled = !rows.length;
    $('undo').disabled = !history.length;
  }
  function remember() {
    history.push({text:whole(raw), source:src.value, target:dest.value, choices:[...choices], head:header.checked});
    while (history.length > 10 || history.reduce((n,x) => n+x.text.length,0)>6000000) history.shift();
  }
  function sync(prepared) {
    version++;
    showText(raw,prepared?.text ?? serialize(rows,'tsv'));
    src.value = type = 'tsv';
    $('size').textContent = formats[type]+' · '+rows.length+'行 × '+choices.length+'列';
    output(prepared?.markdown);
  }
  function preview() {
    grid.replaceChildren();
    $('size').textContent = '';
    $('hint').textContent = '表を入力すると、ここでセルの内容や列ごとの配置を変更できます。';
    if (!rows.length) return;
    $('size').textContent = formats[type]+' · '+rows.length+'行 × '+choices.length+'列';
    const n = Math.min(choices.length, 50), m = Math.min(rows.length, 100, Math.floor(1200/n));
    $('hint').textContent = (n < choices.length || m < rows.length ?
      '先頭'+m+'行 × '+n+'列を表示中。出力には表全体が含まれます。' : '') +
      'セルをクリックして編集できます。Enterで確定、Escで取り消し。';
    const table = document.createElement('table');
    table.style.minWidth = n*146+'px';
    const controls = table.insertRow();
    const pos = positions();
    for (let j=0; j<n; j++) {
      const select = document.createElement('select');
      select.setAttribute('aria-label','列'+(j+1)+'の配置');
      for (const [key,name] of Object.entries(aligns)) select.add(new Option(name,key));
      select.value = choices[j];
      select.onchange = () => {
        choices[j] = select.value;
        align.value = choices.every(x => x === choices[0]) ? choices[0] : 'mixed';
        const p = positions()[j];
        for (const row of Array.from(table.rows).slice(1)) row.cells[j].style.textAlign = p === 'normal' ? 'left' : p;
        output();
      };
      controls.appendChild(document.createElement('th')).append(select);
    }
    for (let i=0; i<m; i++) {
      const tr = table.insertRow();
      for (let j=0; j<n; j++) {
        const cell = document.createElement(i === 0 && header.checked ? 'th' : 'td');
        cell.contentEditable = 'plaintext-only';
        cell.spellcheck = false;
        cell.textContent = rows[i][j];
        cell.style.textAlign = pos[j] === 'normal' ? 'left' : pos[j];
        cell.onkeydown = e => {
          if (e.isComposing) return;
          if (e.key === 'Escape') { cell.textContent = rows[i][j]; cell.blur(); }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); cell.blur(); }
        };
        cell.onblur = () => {
          const value = cell.innerText;
          if (value === rows[i][j]) return;
          remember();
          rows[i][j] = value;
          sync();
          const p = positions()[j];
          for (const row of Array.from(table.rows).slice(1)) row.cells[j].style.textAlign = p === 'normal' ? 'left' : p;
        };
        tr.append(cell);
      }
    }
    grid.append(table);
  }
  function refresh(saved) {
    version++;
    rows = [];
    let error;
    const text = whole(raw).replace(/\r\n?/g,'\n').replace(/^\uFEFF/,'').replace(/\n$/,'');
    if (text) try {
      if (text.length > 2000000) throw Error('入力を200万文字以内に分けてください。');
      const data = parse(text);
      rows = data.rows;
      type = data.type;
      choices = saved || rows[0].map((_,j) => data.alignment[j] || (align.value === 'mixed' ? 'normal' : align.value));
      align.value = choices.every(x => x === choices[0]) ? choices[0] : 'mixed';
    } catch (e) { error = e.message; }
    preview();
    output();
    if (error) $('msg').textContent = error;
  }
  raw.oninput = () => { history = []; refresh(); };
  let exitTab = false;
  raw.onkeydown = e => {
    if (!raw.readOnly && e.key === 'Tab' && !e.shiftKey && !exitTab && !e.ctrlKey) {
      e.preventDefault();
      raw.setRangeText('\t',raw.selectionStart,raw.selectionEnd,'end');
      raw.oninput();
    }
    exitTab = e.key === 'Escape';
  };
  src.onchange = () => refresh();
  dest.onchange = $('pad').onchange = () => rows.length ? output() : refresh();
  header.onchange = () => { if (rows.length) { preview(); output(); } };
  align.onchange = () => { if (rows.length) { choices.fill(align.value); preview(); output(); } };
  $('transpose').onclick = () => {
    remember();
    rows = rows[0].map((_,j) => rows.map(row => row[j]));
    choices = rows[0].map(() => 'normal');
    align.value = 'normal';
    sync();
    preview();
  };
  $('undo').onclick = () => {
    const prev = history.pop();
    showText(raw,prev.text);
    src.value = prev.source;
    dest.value = prev.target;
    header.checked = prev.head;
    refresh(prev.choices);
  };
  $('swap').onclick = () => {
    remember();
    showText(raw,whole(result));
    src.value = dest.value;
    dest.value = type === 'sql' || type === src.value ? (src.value === 'md' ? 'tsv' : 'md') : type;
    if (src.value === 'md') header.checked = true;
    refresh();
  };
  function replace(text,format = 'auto') {
    remember();
    showText(raw,text);
    src.value = format;
    align.value = 'normal';
    header.checked = true;
    refresh();
  }
  $('demo').onclick = () => {
    replace('分子\t化学式\tモル質量 (g/mol)\n水\tH₂O\t18.015\nエタノール\tC₂H₆O\t46.069\nアセトン\tC₃H₆O\t58.080');
    align.value = 'numeric';
    align.onchange();
  };
  raw.addEventListener('paste',e => {
    if (pending || !full.has(raw)) return;
    e.preventDefault();
    replace(e.clipboardData.getData('text/plain'));
  });
  $('clear').onclick = () => { replace(''); raw.focus(); };
  let worker, pending, timeout;
  const pair = document.querySelector('.mt .pair');
  function busy(active) {
    $('progressBox').hidden = !active;
    for (const node of [pair,$('book'),grid.closest('section')]) node.inert = active;
    pair.classList.toggle('busy',active);
  }
  function finish(data) {
    clearTimeout(timeout);
    const current = pending;
    pending = null;
    busy(false);
    if (data.error) current?.reject(new Error(data.error));
    else current?.resolve(data);
  }
  function closeBook(reason) {
    worker?.terminate();
    worker = null;
    $('book').hidden = true;
    $('sheet').replaceChildren();
    $('filename').textContent = $('report').textContent = '';
    if (pending) finish({error:reason || '処理を中止し、ブックを閉じました。'});
  }
  function run(message,label) {
    return new Promise((resolve,reject) => {
      if (pending) return reject(new Error('処理中です。'));
      if (!worker) {
        worker = new Worker('/assets/mt-workbook.js');
        worker.onmessage = ({data}) => {
          if (data.progress) $('progress').textContent = data.progress;
          else finish(data);
        };
        worker.onerror = () => closeBook('表計算機能を読み込めません。再読み込みしてください。');
      }
      $('progress').textContent = label;
      $('msg').textContent = $('notice').textContent = '';
      busy(true);
      pending = {resolve,reject};
      timeout = setTimeout(() => closeBook('処理が60秒を超えたため中止しました。'),60000);
      try { worker.postMessage(message,message.file ? [message.file] : []); }
      catch (err) { finish({error:err.message}); }
    });
  }
  function settings() {
    return {range:$('range').value.trim(),target:dest.value,mode:$('mode').value,repeat:$('merge').value === 'repeat',
      trimRows:$('trimRows').checked,trimCols:$('trimCols').checked,header:header.checked,
      pad:$('pad').checked,align:align.value === 'mixed' ? 'normal' : align.value};
  }
  function warnings(data) {
    return data.missing ? '（保存済みの値がないため数式を表示したセル：'+data.missing+'）' : '';
  }
  async function applySheet() {
    const index = $('sheet').selectedIndex;
    const info = $('sheet').selectedOptions[0].textContent;
    const data = await run({action:'extract',index,options:settings()},'表を取り込んでいます…');
    const text = data.text;
    if (text.length>2000000) throw Error('取り込み範囲を小さくしてください。');
    remember();
    rows = data.rows;
    align.value = 'normal';
    choices = Array(rows[0].length).fill('normal');
    sync(data);
    preview();
    $('report').textContent = '取込済み：'+info+warnings(data);
  }
  async function openBook(file,request) {
    if (file.size > 20000000) throw Error('表計算ファイルは20 MBまでです。');
    const bytes = await file.arrayBuffer();
    if (request !== version) return;
    closeBook();
    const {sheets} = await run({action:'open',file:bytes},'ブックを読み込んでいます…');
    $('filename').textContent = file.name;
    $('range').value = '';
    sheets.forEach(({name,ref},i) => $('sheet').add(new Option(name+' · '+(ref || '空'),i)));
    $('book').hidden = false;
    await applySheet();
  }
  function download(blob,filename) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),30000);
  }
  const reportError = err => { $('msg').textContent = err.message; };
  $('cancel').onclick = $('closeBook').onclick = () => closeBook();
  $('apply').onclick = () => applySheet().catch(reportError);
  $('range').onkeydown = e => { if (e.key === 'Enter') $('apply').click(); };
  $('batch').onclick = async () => {
    try {
      const data = await run({action:'batch',options:settings()},'一括変換中…');
      download(new Blob([data.buffer],{type:'text/markdown;charset=utf-8'}),'sheets.md');
      $('report').textContent = data.count+'シートを保存しました'+warnings(data);
    } catch (e) { reportError(e); }
  };
  $('exportBook').onclick = async () => {
    const kind = $('kind').value;
    try {
      const data = await run({action:'write',kind,rows},'表を保存しています…');
      download(new Blob([data.buffer],{type:'application/octet-stream'}),'table.'+kind);
      $('notice').textContent = '表を保存しました';
    } catch (e) { reportError(e); }
  };
  document.querySelector('.mt').addEventListener('dragover', e => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  document.querySelector('.mt').addEventListener('drop', e => {
    if (!e.dataTransfer.files.length || e.defaultPrevented) return;
    e.preventDefault();
    if (!pending) read(e.dataTransfer.files[0]);
  });

  async function read(file) {
    if (!file || pending) return;
    const request = ++version;
    try {
      if (/\.(xlsx?|xlsm|xlsb|ods|numbers)$/i.test(file.name)) {
        await openBook(file,request);
        return;
      }
      if (file.size > 5000000)
        throw Error('5 MB以内のテキストファイルを選んでください。');
      const bytes = await file.arrayBuffer();
      if (request !== version) return;
      let text;
      try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
      catch { text = new TextDecoder('shift_jis').decode(bytes); }
      if (text.includes('\0')) throw Error('テキストファイルを選んでください。');
      const ext = file.name.split('.').pop().toLowerCase();
      closeBook();
      replace(text, ['csv','tsv','md','json','html'].includes(ext) ? ext : 'auto');
    } catch (e) { $('msg').textContent = e.message; }
  }
  $('open').onclick = () => $('file').click();
  $('file').onchange = e => { read(e.target.files[0]); e.target.value = ''; };
  raw.ondragover = e => { e.preventDefault(); raw.classList.add('over'); };
  raw.ondragleave = () => raw.classList.remove('over');
  raw.ondrop = e => {
    e.preventDefault();
    raw.ondragleave();
    if (pending) return;
    if (e.dataTransfer.files.length) read(e.dataTransfer.files[0]);
    else replace(e.dataTransfer.getData('text/plain'));
  };
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(whole(result)); $('notice').textContent = 'コピーしました'; }
    catch { expand(result); result.select(); $('notice').textContent = 'Ctrl/Cmd+Cでコピー'; }
  };
  $('save').onclick = () => {
    const bom = ['csv','tsv'].includes(dest.value) ? '\uFEFF' : '';
    download(new Blob([bom,whole(result)],{type:'text/plain;charset=utf-8'}),'table.'+dest.value);
  };
  refresh();
})();
