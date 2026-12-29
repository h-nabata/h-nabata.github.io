'use strict';
importScripts('mt-sheetjs/xlsx.full.min.js', 'mt-format.js');

let book, sheets;
const U = XLSX.utils;
const fail = message => { throw new Error(message); };
const progress = message => postMessage({progress:message});

function openBook(file) {
  const bytes = new Uint8Array(file);
  if (![0x50,0xd0,0x09].includes(bytes[0])) fail('ファイル形式を確認してください。');
  // Check declared expanded sizes before decoding ZIP-based workbooks.
  if (bytes[0] === 0x50) {
    const view = new DataView(file);
    let end = bytes.length - 22;
    while (end >= 0 && view.getUint32(end,true) !== 0x06054b50) end--;
    if (end < 0) fail('ファイルが破損しているか、未対応の形式です。');
    let off = view.getUint32(end+16,true), total = 0;
    for (let i=0; i<view.getUint16(end+10,true); i++) {
      if (view.getUint32(off,true) !== 0x02014b50) fail('ZIPの構造を確認できません。');
      total += view.getUint32(off+24,true);
      if (total > 100000000) fail('展開後の容量が100 MBを超えます。シートを分けてください。');
      off += 46 + view.getUint16(off+28,true) + view.getUint16(off+30,true) + view.getUint16(off+32,true);
    }
  }
  try {
    book = XLSX.read(bytes,{type:'array',cellHTML:false,cellFormula:true,cellText:false,
      cellNF:true,bookVBA:false,sheetStubs:true,bookDeps:false});
  } catch {
    fail('読み込めません。パスワード保護を解除するか、Excelで.xlsxとして保存し直してください。');
  }
  sheets = book.SheetNames.filter((name,i) => !book.Workbook?.Sheets?.[i]?.Hidden &&
    book.Sheets[name] && !book.Sheets[name]['!type']);
  if (!sheets.length) fail('表示中のワークシートがありません。');
  return sheets.map(name => ({name, ref:book.Sheets[name]['!ref'] || ''}));
}

function bounds(text) {
  text = text.trim().toUpperCase().replaceAll('$','');
  if (!/^[A-Z]{1,3}[1-9]\d{0,6}(:[A-Z]{1,3}[1-9]\d{0,6})?$/.test(text))
    fail('セル範囲は B3:F25 の形式で指定してください。');
  const range = U.decode_range(text);
  const {s,e} = range;
  if (s.r>e.r || s.c>e.c || e.r>=1048576 || e.c>=16384) fail('セル範囲の始点と終点を確認してください。');
  if ((e.r-s.r+1)*(e.c-s.c+1)>100000) fail('セル範囲を10万セル以内に絞ってください。');
  return range;
}

function extract(index, options) {
  const sheet = book.Sheets[sheets[index]];
  if (!sheet['!ref']) return null;
  const {s,e} = bounds(options.range || sheet['!ref']);
  const height = e.r-s.r+1, width = e.c-s.c+1;
  const rows = Array.from({length:height}, () => Array(width).fill(''));
  let missing = 0, chars = 0;
  function value(cell) {
    if (!cell) return '';
    if (cell.f && (options.mode === 'formula' || cell.v == null || cell.t === 'z')) {
      if (options.mode !== 'formula') missing++;
      return '=' + cell.f;
    }
    if (cell.v == null) return '';
    if (options.mode === 'raw' && cell.t !== 'e') return String(cell.v);
    return U.format_cell(cell,undefined,{date1904:!!book.Workbook?.WBProps?.date1904});
  }
  function put(r,c,text) {
    text = text.replace(/\r\n?/g,'\n');
    chars += text.length;
    if (chars>2000000) fail('セルの文字数が多すぎます。範囲を絞ってください。');
    rows[r-s.r][c-s.c] = text;
  }
  for (let c=s.c;c<=e.c;c++) {
    const col = U.encode_col(c);
    for (let r=s.r;r<=e.r;r++) {
      const cell = sheet[col+(r+1)];
      if (cell) put(r,c,value(cell));
    }
  }
  if (options.repeat) {
    let count = 0;
    for (const merge of sheet['!merges'] || []) {
      const a = merge.s, b = merge.e;
      if (a.r>e.r || a.c>e.c || b.c<s.c || b.r<s.r) continue;
      const text = a.r>=s.r && a.c>=s.c ? rows[a.r-s.r][a.c-s.c] : value(sheet[U.encode_cell(a)]);
      for (let r=Math.max(a.r,s.r);r<=Math.min(b.r,e.r);r++)
        for (let c=Math.max(a.c,s.c);c<=Math.min(b.c,e.c);c++) {
          if (++count>100000) fail('結合範囲が重複しています。');
          if (r!==a.r || c!==a.c) put(r,c,text);
        }
    }
  }
  const keep = Array(width).fill(false);
  const body = rows.filter(row => {
    let any = false;
    row.forEach((x,j) => { if (x.trim()) keep[j] = any = true; });
    return any || !options.trimRows;
  });
  if (!body.length || !keep.some(Boolean)) return null;
  if (options.trimCols && keep.includes(false)) {
    for (let i=0;i<body.length;i++) body[i] = body[i].filter((_,j) => keep[j]);
  }
  return {rows:body,missing};
}

function batch(options) {
  const tables = [];
  let count = 0, size = 0, missing = 0;
  sheets.forEach((name,i) => {
    progress('一括変換中 '+(i+1)+' / '+sheets.length);
    try {
      const data = extract(i,options);
      if (!data) return;
      const {rows} = data;
      count += rows.length * rows[0].length;
      missing += data.missing;
      if (count>500000) fail('一括変換は合計50万セルまでです。');
      const pos = MTFormat.positions(rows,rows[0].map(() => options.align),options.header);
      const title = name.replace(/[\\*_[\]<>#&]/g,'\\$&').replace(/[\r\n]/g,' ');
      const table = '## '+title+'\n\n'+MTFormat.markdown(rows,pos,options.header,options.pad);
      size += table.length;
      if (size>16000000) fail('出力が大きすぎます。範囲を絞ってください。');
      tables.push(table);
    } catch (err) { fail(name+'：'+err.message); }
  });
  if (!tables.length) fail('指定範囲にデータがありません。');
  return {buffer:new TextEncoder().encode(tables.join('\n\n')+'\n').buffer, count:tables.length, missing};
}

function write(rows, kind) {
  const legacy = kind === 'xls';
  if (rows.length>(legacy?65536:1048576) || rows[0].length>(legacy?256:16384))
    fail('保存先の行数または列数の上限を超えています。');
  if (rows.some(row => row.some(x => x.length>32767))) fail('32,767文字を超えるセルがあります。');
  const output = U.book_new();
  U.book_append_sheet(output,U.aoa_to_sheet(rows),'Table');
  const opts = {type:'array',bookType:kind,compression:true};
  if (kind === 'numbers') {
    if (!self.XLSX_ZAHL_PAYLOAD) importScripts('mt-sheetjs/xlsx.zahl.js');
    opts.numbers = self.XLSX_ZAHL_PAYLOAD;
  }
  const buffer = XLSX.write(output,opts);
  // Detect writer truncation, particularly for Numbers and legacy formats.
  if (kind === 'numbers' || legacy) {
    const check = XLSX.read(buffer,{type:'array',cellHTML:false});
    const sheet = check.Sheets[check.SheetNames[0]];
    rows.forEach((row,r) => row.forEach((x,c) => {
      if (x !== (sheet[U.encode_cell({r,c})]?.v ?? ''))
        fail('この形式では一部の値を保持できません。.xlsxを選んでください。');
    }));
  }
  return {buffer};
}

onmessage = ({data}) => {
  try {
    let result;
    switch (data.action) {
      case 'open': result = {sheets:openBook(data.file)}; break;
      case 'extract': result = extract(data.index,data.options);
        if (!result) fail('指定した範囲にデータがありません。');
        result.text = MTFormat.delimited(result.rows,'tsv');
        if (data.options.target === 'md') {
          const positions = Array(result.rows[0].length).fill('normal');
          try { result.markdown = MTFormat.markdown(result.rows,positions,data.options.header,data.options.pad); }
          catch { /* The UI still allows disabling padding on oversized output. */ }
        }
        break;
      case 'batch': result = batch(data.options); break;
      case 'write': result = write(data.rows,data.kind); break;
      default: fail('処理を選択してください。');
    }
    postMessage(result,result.buffer ? [result.buffer] : []);
  } catch (err) { postMessage({error:err.message || '表を処理できませんでした。'}); }
};
