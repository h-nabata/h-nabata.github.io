/* Principal axes of the electric dipole polarizability tensor. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer;
  const Polar = MV.Polarizability;
  const $ = id => document.getElementById(id);
  const colors = ['#c02751','#007e7b','#3760c8'];
  const axisLabels = ['I','II','III'];
  const cartesian = ['X','Y','Z'];
  const svgNS = 'http://www.w3.org/2000/svg';
  const format = x => Number(x.toPrecision(8)).toString();
  const orientationLabel = kind => ({standard:'Standard orientation',input:'Input orientation',dipole:'Dipole orientation'})[kind] || kind;
  let records = [], fileName = '', selected = 0, fileRequest = 0, ready = false;

  function message(text, error = false) {
    const status = $('polarizabilityStatus');
    if (status) {
      status.textContent = text;
      status.classList.toggle('error',error);
    }
  }

  function createRows(table, rows) {
    const elements = rows.map(([label,...values]) => {
      const row = document.createElement('tr'), heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = label;
      row.append(heading);
      for (const value of values) {
        const cell = document.createElement('td');
        cell.textContent = format(value);
        row.append(cell);
      }
      return row;
    });
    table.replaceChildren(...elements);
  }

  function axesFor(entry, radius) {
    const magnitude = Math.max(...entry.eigen.map(({value}) => Math.abs(value)));
    return entry.eigen.map(({value,direction},i) => ({color:colors[i],label:axisLabels[i],negative:value<0,
      end:direction.map(x => x * radius * (magnitude ? Math.abs(value) / magnitude : 0))}));
  }

  function ringPoints(a, b, radius) {
    // Draw three great ellipses only for a positive definite tensor. Their
    // semiaxes are proportional to the eigenvalues, not a spatial extent.
    return Array.from({length:49},(_,i)=>{
      const theta=2*Math.PI*i/48, c=Math.cos(theta)*radius, s=Math.sin(theta)*radius;
      return a.map((value,j)=>value*c + b[j]*s);
    });
  }

  function positiveDefinite(entry) { return entry.eigen.every(({value}) => value > 0); }

  function preview(entry) {
    const figure = $('polarizabilityFigure');
    if (!figure) return;
    figure.replaceChildren();
    if (!entry) return;
    const project = ([x,y,z]) => [Math.sqrt(.5)*(x-y),(-x-y+2*z)/Math.sqrt(6)];
    const create = (kind, props={}, text) => {
      const node = document.createElementNS(svgNS,kind);
      for (const [key,value] of Object.entries(props)) node.setAttribute(key,String(value));
      if (text) node.textContent = text;
      figure.append(node);
    };
    const axes = axesFor(entry,50);
    if (positiveDefinite(entry)) for (const [i,j] of [[0,1],[1,2],[2,0]]) {
      const points = ringPoints(axes[i].end, axes[j].end, 1).map(project);
      create('polyline',{points:points.map(p => p.join(',')).join(' '),fill:'none',stroke:'currentColor','stroke-opacity':.38});
    }
    for (const {end,color,label,negative} of axes) {
      const [x,y] = project(end);
      if (Math.hypot(x,y) < .01) continue;
      create('line',{x1:-x,y1:-y,x2:x,y2:y,stroke:color,'stroke-width':2.5,...(negative?{'stroke-dasharray':'4 3'}:{})});
      create('text',{x:x+4,y:y-4,fill:color,'font-size':12},label);
    }
  }

  function sync() {
    if (!ready) return;
    const entry = records[selected];
    $('polarizabilityUseGeometry').disabled = !entry?.geometry;
    $('polarizabilityVisible').disabled = !entry?.geometry;
    if (!entry) {
      message('分極率を計算したGaussianのログを開いてください。');
    } else if (!entry.geometry) {
      message('テンソルの座標系に対応する構造をログから特定できません。表とテンソル図を表示します。');
    } else if (!Polar.geometryMatch(MV.App.getDisplayedState(),entry.geometry)) {
      message('表示中の原子順、座標、または荷電・スピン状態がログと異なります。「対応する構造を表示」で読み込めます。');
    } else {
      message('原子順とCartesian座標が一致しました。主軸を分子ビューに重ねられます。');
    }
  }

  function redraw() { MV.App.renderer()?.requestDraw(); }

  function render() {
    const entry = records[selected];
    createRows($('polarizabilityTable'),entry ? entry.matrix.map((row,i) => [cartesian[i],...row]) : []);
    createRows($('polarizabilityAxes'),entry ? entry.eigen.map(({value,direction},i) => [axisLabels[i],value,...direction]) : []);
    const source = $('polarizabilitySource');
    if (source) {
      const frequency = entry?.frequencyAU === null ? '周波数の記載なし' : entry?.frequencyAU === 0 ? '静的' : `ω = ${format(entry?.frequencyAU ?? 0)} a.u.`;
      source.textContent = entry ? `${fileName} · ${entry.source} · ${orientationLabel(entry.orientation)} · ${entry.line}行 · ${frequency} · 等方成分 ${format(entry.isotropic)} a.u. · 異方性 ${format(entry.anisotropy)} a.u.` +
        (entry.degenerate ? ' · 固有値が等しい部分空間内の軸は一意に定まりません。' : '') : '';
    }
    preview(entry);
    sync();
    redraw();
  }

  function setRecords(input, name = 'Gaussianログ', {show = false} = {}) {
    if (!input.length) throw Error('Gaussianログに読み取れる分極率テンソルがありません。');
    const next = input.map(record => ({...record,...Polar.principal(record.matrix)}));
    if (next.some(entry => !Number.isFinite(entry.isotropic) || !Number.isFinite(entry.anisotropy) ||
        entry.eigen.some(axis => !Number.isFinite(axis.value)))) throw Error('分極率の主成分を有限の値として計算できません。');
    fileRequest++;
    records = next;
    fileName = name;
    selected = next.findLastIndex(record => record.job === next.at(-1).job && record.frequencyAU === 0);
    if (selected < 0) selected = next.length - 1;
    const select = $('polarizabilityEntry');
    select.replaceChildren(...next.map((record,i) => {
      const option = document.createElement('option');
      option.value = String(i);
      option.textContent = `${record.job}番目のジョブ · ${record.source} · ${orientationLabel(record.orientation)} · ${record.line}行`;
      return option;
    }));
    select.value = String(selected);
    select.disabled = false;
    if (show && !$('polarizabilityDialog').open) $('polarizabilityDialog').showModal();
    render();
  }

  function openText(text, name, options = {show:true}) {
    setRecords(Polar.parseGaussianLog(text),name,options);
  }

  async function openFile(file) {
    if (!file?.size || file.size > 50 * 1024 * 1024) throw Error('空でない50 MiB以下のGaussianログを指定してください。');
    const request = ++fileRequest;
    const text = await file.text();
    if (request === fileRequest) openText(text,file.name);
  }

  function useGeometry() {
    const entry = records[selected], geometry = entry?.geometry, app = MV.App;
    if (!geometry) return;
    if (app.hasCoordinateDraft?.()) throw Error('座標欄の編集を適用するか取り消してから、構造を読み込んでください。');
    if (MV.EngineUI?.isBusy() || MV.AFIRUI?.isBusy() || MV.WorkflowUI?.isBusy()) throw Error('実行中の計算を終えてから構造を読み込んでください。');
    MV.Studio?.stop();
    const atoms = geometry.positions.map(([x,y,z],i) => ({x,y,z,element:geometry.symbols[i]}));
    const metadata = {title:fileName,sourceFormat:'gaussian-log',
      ...(Number.isInteger(geometry.charge) ? {totalCharge:geometry.charge} : {}),
      ...(Number.isInteger(geometry.multiplicity) ? {multiplicity:geometry.multiplicity} : {})};
    const next = MV.Model.createState({atoms,metadata,viewSettings:{...app.getState().viewSettings}});
    MV.Bonding.refreshInferredBonds(next);
    app.change('Gaussian polarizability geometry',()=>next,true);
    $('polarizabilityVisible').checked = true;
    $('polarizabilityDialog').close();
    app.setStatus('分極率に対応するGaussianの構造を表示しました。');
    redraw();
  }

  function draw(renderer, center, scale, width, height) {
    renderer.projectedPolarizabilityAxes = [];
    const entry = records[selected];
    if (!entry || !$('polarizabilityVisible')?.checked || renderer.previewOnly) return;
    const anchor = Polar.geometryMatch(renderer.state,entry.geometry);
    if (!anchor) return;
    let extent = 0;
    for (const atom of renderer.state.atoms) extent = Math.max(extent,Math.hypot(atom.x-anchor[0],atom.y-anchor[1],atom.z-anchor[2]));
    const project = (p,sign=1) => renderer.project({x:anchor[0]+sign*p[0],y:anchor[1]+sign*p[1],z:anchor[2]+sign*p[2]},center,scale,width,height);
    const axes = axesFor(entry,Math.max(.55,extent*.85));
    const ctx = renderer.ctx;
    ctx.save();
    if (positiveDefinite(entry)) {
      ctx.strokeStyle = '#557490';
      ctx.lineWidth = 1;
      ctx.globalAlpha = .47;
      for (const [i,j] of [[0,1],[1,2],[2,0]]) {
        const points = ringPoints(axes[i].end,axes[j].end,1).map(p => project(p));
        if (points.some(point => !point.visible)) continue;
        ctx.beginPath();
        points.forEach((point,k) => k ? ctx.lineTo(point.x,point.y) : ctx.moveTo(point.x,point.y));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.4;
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'left';
    for (const axis of axes) {
      const a = project(axis.end,-1), b = project(axis.end);
      if (!a.visible || !b.visible) continue;
      renderer.projectedPolarizabilityAxes.push({...axis,a,b});
      if (Math.hypot(a.x-b.x,a.y-b.y)<.5) continue;
      ctx.strokeStyle = ctx.fillStyle = axis.color;
      ctx.setLineDash(axis.negative?[4,3]:[]);
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
      ctx.fillText(axis.label,b.x+4,b.y-3);
    }
    ctx.restore();
  }

  function init() {
    const dialog = $('polarizabilityDialog');
    if (ready || !dialog) return;
    ready = true;
    $('btnPolarizability').addEventListener('click',()=>{if (!dialog.open) dialog.showModal();sync();});
    $('polarizabilityEntry').addEventListener('change',event=>{selected=Number(event.target.value);render();});
    $('polarizabilityVisible').addEventListener('change',redraw);
    $('polarizabilityUseGeometry').addEventListener('click',()=>{try {useGeometry();} catch (error) {message(error.message,true);}});
    $('polarizabilityFile').addEventListener('change',async event=>{
      const input = event.target;
      try {if (input.files[0]) await openFile(input.files[0]);}
      catch (error) {message(error.message,true);}
      finally {input.value='';}
    });
    sync();
  }

  MV.PolarizabilityUI = {init, sync, setRecords, openText, openFile, draw};
})(globalThis);
