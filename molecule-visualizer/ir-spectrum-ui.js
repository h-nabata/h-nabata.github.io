/* Render the IR bands associated with the currently loaded vibration result. */
(function (global) {
  'use strict';

  const MV = global.MoleculeVisualizer, $ = id => document.getElementById(id);
  const svgNS = 'http://www.w3.org/2000/svg';
  const intensityScales = {
    relative:{ choice:'相対強度（0–1）', label:'相対強度' },
    percent:{ choice:'相対強度（%）', label:'相対強度（%）' },
    density:{ choice:'IR強度密度', label:'IR強度密度（km/mol / cm⁻¹）' }
  };
  let bands = null, displayedUnit = 'cm-1';

  function element(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function svg(tag, attrs = {}, text) {
    const node = document.createElementNS(svgNS,tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function select(id, options) {
    const control = element('select',{id});
    for (const [value,label] of options) control.append(element('option',{value},label));
    return control;
  }

  function label(text, control) {
    const node = element('label',{for:control.id},text);
    node.append(control);
    return node;
  }

  const format = value => String(Number(value.toPrecision(5)));
  const inputNumber = id => $(id).value === '' ? null : $(id).valueAsNumber;

  function changeUnit() {
    const previous = displayedUnit, next = $('irAxisUnit').value;
    const { units, toAxis, fromAxis } = MV.IRSpectrum;
    try {
      const limits = ['irAxisMin','irAxisMax'].map(id => {
        const v = inputNumber(id);
        return v === null ? '' : String(Number(toAxis(fromAxis(v,previous),next).toPrecision(10)));
      });
      if (Boolean(units[previous].reciprocal) !== Boolean(units[next].reciprocal)) limits.reverse();
      [$('irAxisMin').value,$('irAxisMax').value] = limits;
    } catch (error) {
      $('irAxisUnit').value = previous;
      $('irSpectrumStatus').textContent = '横軸の単位を変える前に範囲を見直してください。' + error.message;
      return;
    }
    displayedUnit = next;
    render();
  }

  function axisTicks(low, high) {
    const span = high - low;
    const step = span / 5;
    if (!(step > 0)) return [low,high];
    const power = 10 ** Math.floor(Math.log10(step));
    const scale = [1,2,2.5,5,10].find(value => value >= step / power);
    const increment = scale * power;
    if (!Number.isFinite(increment) || !(increment > 0)) return [low,high];
    const first = Math.ceil(low / increment);
    const ticks = [];
    for (let i=0; i<6; i++) {
      const value = (first + i) * increment;
      if (value > high) break;
      ticks.push(value);
    }
    return ticks.length >= 2 ? ticks : [low,high];
  }

  function draw(data, low, high, scale) {
    const { units, toAxis } = MV.IRSpectrum;
    const graph = $('irSpectrumGraph'), descending = $('irAxisDirection').value === 'descending';
    const top = $('irHorizontalAxis').value === 'top', right = $('irVerticalAxis').value === 'right';
    const down = $('irVerticalDirection').value === 'down';
    const leftEdge = 64, rightEdge = 576, topEdge = 48, bottomEdge = 206;
    const horizontal = top ? topEdge : bottomEdge, vertical = right ? rightEdge : leftEdge;
    const x = value => leftEdge + (rightEdge - leftEdge) * ((descending ? high - value : value - low) / (high - low));
    const y = relative => down ? topEdge + relative * (bottomEdge - topEdge) : bottomEdge - relative * (bottomEdge - topEdge);
    const unit = units[displayedUnit];
    const ordinate = intensityScales[scale];
    const density = data.maximum * data.densityScale;
    if (scale === 'density' && data.maximum && (!Number.isFinite(density) || !(density > 0))) {
      throw Error('半値全幅またはIR強度が、強度密度を表示できる範囲を超えています。');
    }
    const upper = scale === 'percent' ? 100 : scale === 'density' && data.maximum ? density : 1;
    graph.dataset.unit = displayedUnit;
    graph.dataset.direction = descending ? 'descending' : 'ascending';
    graph.dataset.horizontalAxis = top ? 'top' : 'bottom';
    graph.dataset.verticalAxis = right ? 'right' : 'left';
    graph.dataset.verticalDirection = down ? 'down' : 'up';
    graph.dataset.intensityScale = scale;
    graph.replaceChildren(svg('title',{id:'irSpectrumGraphTitle'},'仮想IRスペクトル'),
      svg('desc',{id:'irSpectrumGraphDescription'},`${unit.label}（${unit.symbol}）、${descending?'降順':'昇順'}。縦軸は${ordinate.label}で、${down?'上から下':'下から上'}へ増加します。`));

    for (const fraction of [0,.25,.5,.75,1]) {
      const at = y(fraction);
      graph.append(svg('line',{x1:leftEdge,x2:rightEdge,y1:at,y2:at,class:'mv-ir-grid'}),
        svg('line',{x1:vertical,x2:vertical+(right?5:-5),y1:at,y2:at,class:'mv-ir-axis'}),
        svg('text',{x:vertical+(right?9:-9),y:at+4,'text-anchor':right?'start':'end',class:'mv-ir-ordinate-tick'},format(fraction * upper)));
    }
    const unitTicks = axisTicks(low,high);
    const decimals = Math.max(5, Math.ceil(Math.log10(high)-Math.log10(high-low))+3);
    for (const value of unitTicks) {
      const at = x(value);
      graph.append(svg('line',{x1:at,x2:at,y1:horizontal,y2:horizontal+(top?-5:5),class:'mv-ir-axis'}),
        svg('text',{x:at,y:horizontal+(top?-10:18),'text-anchor':'middle'},String(Number(value.toPrecision(Math.min(16,decimals))))));
    }
    graph.append(svg('line',{x1:leftEdge,x2:rightEdge,y1:horizontal,y2:horizontal,class:'mv-ir-axis'}),
      svg('line',{x1:vertical,x2:vertical,y1:topEdge,y2:bottomEdge,class:'mv-ir-axis'}),
      svg('text',{x:320,y:top?17:242,'text-anchor':'middle'},`${unit.label}（${unit.symbol}）`),
      svg('text',{transform:`translate(${right?629:12} 127) rotate(-90)`,'text-anchor':'middle'},ordinate.label));

    const path = data.values.map((point,i) => {
      const at = toAxis(point.wavenumber,displayedUnit);
      return `${i?'L':'M'}${x(at).toFixed(3)} ${y(data.maximum ? point.absorption / data.maximum : 0).toFixed(3)}`;
    }).join(' ');
    graph.append(svg('path',{id:'irSpectrumCurve', d:path, class:'mv-ir-curve'}));
  }

  function render() {
    const plot = $('irSpectrumPlot'), status = $('irSpectrumStatus');
    if (!bands?.peaks.length) return;
    plot.hidden = true;
    try {
      const { sample, defaultRange, toAxis, fromAxis } = MV.IRSpectrum;
      const width = inputNumber('irFwhm');
      if (!Number.isFinite(width) || width <= 0) throw Error('半値全幅は0より大きい数値を指定してください。');
      const fallback = defaultRange(bands.peaks,width).map(value => toAxis(value,displayedUnit)).sort((a,b) => a-b);
      for (const [i,id] of ['irAxisMin','irAxisMax'].entries()) $(id).placeholder = format(fallback[i]);
      const low = inputNumber('irAxisMin') ?? fallback[0], high = inputNumber('irAxisMax') ?? fallback[1];
      if (low >= high) throw Error('横軸の最小値は最大値より小さくしてください。');
      const range = [fromAxis(low,displayedUnit),fromAxis(high,displayedUnit)].sort((a,b) => a-b);
      const data = sample(bands.peaks,range[0],range[1],width);
      const scale = $('irIntensityScale').value;
      draw(data,low,high,scale);
      const normalization = scale === 'density' ? 'IR強度を波数あたりの密度で表示します。' :
        `表示範囲内の最大強度を${scale === 'percent'?'100%':'1'}とします。`;
      status.textContent = (data.maximum ? `${bands.peaks.length}本の実振動を使用。${normalization}` : 'この範囲に吸収帯がありません。') +
        (bands.missing ? ` IR強度が記録されていない実振動 ${bands.missing}本は含みません。` : '');
      plot.hidden = false;
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function init(section) {
    const { units } = MV.IRSpectrum;
    const fwhm = element('input',{id:'irFwhm',type:'number',min:'0',step:'any',value:'20'});
    const axisUnit = select('irAxisUnit',Object.entries(units).map(([id,unit]) => [id,`${unit.label}（${unit.symbol}）`]));
    const direction = select('irAxisDirection',[['descending','降順'],['ascending','昇順']]);
    const horizontal = select('irHorizontalAxis',[['bottom','下'],['top','上']]);
    const vertical = select('irVerticalAxis',[['left','左'],['right','右']]);
    const verticalDirection = select('irVerticalDirection',[['up','下から上'],['down','上から下']]);
    const intensity = select('irIntensityScale',Object.entries(intensityScales).map(([id,scale]) => [id,scale.choice]));
    const min = element('input',{id:'irAxisMin',type:'number',step:'any',min:'0'});
    const max = element('input',{id:'irAxisMax',type:'number',step:'any',min:'0'});
    const controls = element('div',{id:'irSpectrumControls',class:'mv-ir-controls'});
    controls.append(label('半値全幅（cm⁻¹）',fwhm),label('横軸の単位',axisUnit),label('横軸の向き',direction),
      label('横軸の位置',horizontal),label('横軸の最小値',min),label('横軸の最大値',max),
      label('縦軸の表示',intensity),label('縦軸の向き',verticalDirection),label('縦軸の位置',vertical),
      element('p',{class:'mv-small mv-ir-explanation'},'各吸収帯を、波数で同じ半値全幅のガウス関数として表示します。範囲は空欄で自動設定します。'));
    const plot = element('div',{id:'irSpectrumPlot',class:'mv-ir-plot',hidden:''});
    plot.append(svg('svg',{id:'irSpectrumGraph',viewBox:'0 0 640 250',role:'img',
      'aria-labelledby':'irSpectrumGraphTitle irSpectrumGraphDescription'}));
    section.append(element('strong',{},'仮想IRスペクトル'),controls,plot,
      element('p',{id:'irSpectrumStatus',class:'mv-small',role:'status'}));
    for (const node of [direction,horizontal,vertical,verticalDirection,intensity]) node.addEventListener('change',render);
    for (const node of [fwhm,min,max]) node.addEventListener('input',render);
    axisUnit.addEventListener('change',changeUnit);
  }

  function set(vibrations) {
    const section = $('irSpectrum');
    if (!section) return;
    if (!$('irSpectrumControls')) init(section);
    section.hidden = !vibrations;
    bands = null;
    $('irSpectrumPlot').hidden = true;
    $('irSpectrumControls').hidden = true;
    if (!vibrations) return;
    try { bands = MV.IRSpectrum.bands(vibrations); }
    catch (error) { $('irSpectrumStatus').textContent = error.message; return; }
    if (!bands.peaks.length) {
      $('irSpectrumStatus').textContent = bands.known ? 'IR強度が記録された実振動の強度はすべて0です。' : 'この振動解析には実振動のIR強度（km/mol）が含まれていません。';
      return;
    }
    $('irAxisMin').value = '';
    $('irAxisMax').value = '';
    $('irSpectrumControls').hidden = false;
    render();
  }

  MV.IRSpectrumUI = { set, clear:() => set(null) };
})(window);
