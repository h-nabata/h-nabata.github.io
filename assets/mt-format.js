const MTFormat = (() => {
  'use strict';
  const escape = x => x.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const mdCell = x => escape(x).replace(/[\\|]/g, '\\$&').replaceAll('\n','<br>');
  function displayWidth(x) {
    let n = 0;
    for (const c of x) n += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff01-\uff60\u{1f300}-\u{1faff}\u{20000}-\u{3ffff}]/u.test(c) ? 2 : 1;
    return n;
  }
  function markdown(rows, positions, first, pad) {
    const cells = rows.map(row => row.map(mdCell));
    if (!first) cells.unshift(positions.map((_,j) => '列' + (j+1)));
    const markers = positions.map(p => ({left:':---', right:'---:', center:':---:', normal:'---'})[p]);
    cells.splice(1,0,markers);
    if (pad) {
      const widths = markers.map(displayWidth);
      const sizes = new Uint32Array(cells.length * widths.length);
      let k = 0;
      for (const row of cells) row.forEach((x,j) => {
        const w = sizes[k++] = displayWidth(x);
        if (w > widths[j]) widths[j] = w;
      });
      k = 0;
      if (widths.reduce((a,b) => a+b,0)*cells.length > 8000000) throw Error("桁揃え後の表が大きすぎます。桁揃えを解除してください。");
      for (const row of cells) row.forEach((x,j) => {
        const n = widths[j]-sizes[k++];
        row[j] = row === markers ? x.replace('-', '-'.repeat(n+1)) : x + ' '.repeat(n);
      });
    }
    return cells.map(row => '| ' + row.join(' | ') + ' |').join('\n');
  }
  const positions = (rows, choices, first) => choices.map((choice,j) => {
    if (choice !== 'numeric') return choice;
    let found = false;
    for (let i=Number(first);i<rows.length;i++) {
      const x = rows[i][j].trim();
      if (!x) continue;
      found = true;
      if (!/^[+-]?(?:\d+(?:,\d{3})*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(x)) return 'normal';
    }
    return found ? 'right' : 'normal';
  });
  function delimited(rows,type) {
    const sep = type === 'csv' ? ',' : '\t';
    return rows.map(row => row.map(x => x.includes(sep) || /["\r\n]/.test(x)
      ? '"' + x.replaceAll('"','""') + '"' : x).join(sep)).join('\r\n');
  }

  return {markdown, positions, escape, delimited};
})();
