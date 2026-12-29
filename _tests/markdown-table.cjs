// Run from a checkout with node _tests/markdown-table.cjs (Node 20+).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
let reply;
const ctx = vm.createContext({
  console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView,
  importScripts: (...files) => files.forEach(file => {
    const script = fs.readFileSync(path.join(__dirname, '../assets', file), 'utf8');
    vm.runInContext(script, ctx, {filename:file});
  }),
  postMessage: data => { reply = data; },
  onmessage: null
});
ctx.self = ctx;
ctx.importScripts('mt-workbook.js');
const options = {range:'',mode:'display',target:'md',trimRows:true,trimCols:true,
  repeat:true,header:true,pad:true,align:'normal'};
function run(action,args) {
  reply = null;
  ctx.onmessage({data:{action,index:0,options,...args}});
  assert.ok(reply && !reply.error, reply?.error);
  return reply;
}
const rows = [['名称','値','文字'],['水','42.000','=1+2'],['日本語','001','a|b']];
for (const kind of ['xlsx','xls','xlsm','xlsb','ods','numbers']) {
  const {buffer} = run('write',{rows,kind});
  run('open',{file:buffer});
  const data = run('extract');
  assert.deepEqual(structuredClone(data.rows),rows,kind);
  assert.ok(data.markdown.includes('a\\|b'));
}
const X = ctx.XLSX, U = X.utils;
const book = U.book_new();
const sheet = U.aoa_to_sheet([['名前','割合',null,'計算'],['水',0.12,null,{t:'n',v:0.24,f:'B2*2'}],[],[null,4]]);
sheet.B2.z = '0.00%';
sheet['!merges'] = [U.decode_range('A2:A3')];
U.book_append_sheet(book,sheet,'物性');
U.book_append_sheet(book,U.aoa_to_sheet([['日本語']]),'溶媒');
U.book_append_sheet(book,U.aoa_to_sheet([['非公開']]),'秘密');
U.book_set_sheet_visibility(book,2,1);
const file = X.write(book,{type:'array',bookType:'xlsx'});
assert.equal(run('open',{file}).sheets.length,2);
assert.deepEqual(structuredClone(run('extract').rows[1]),['水','12.00%','0.24']);
assert.equal(run('extract',{options:{...options,mode:'formula',range:'D2'}}).rows[0][0],'=B2*2');
assert.equal(run('extract',{options:{...options,mode:'raw',range:'B2'}}).rows[0][0],'0.12');
assert.equal(run('extract',{options:{...options,repeat:false}}).rows.length,3);
assert.equal(run('extract',{options:{...options,trimCols:false}}).rows[0].length,4);
assert.throws(()=>run('extract',{options:{...options,range:'A1:Z99999'}}),/10万/);
const all = new TextDecoder().decode(run('batch').buffer);
assert.match(all,/## 物性/);
assert.match(all,/## 溶媒/);
assert.doesNotMatch(all,/非公開|秘密/);
console.log('Workbook regression checks passed');
