/* Buried volume uses a local frame, independent of the document and camera. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer, B = MV.BuriedVolume;
  const $ = name => document.getElementById('buriedVolume' + name);
  const angleFields = ['RotateX', 'RotateY', 'RotateZ'];
  let ready = false, worker = null, sample = null, drag = null, orientation = null;

  const angles = () => angleFields.map(field => $(field).valueAsNumber);
  const xyz = atom => [atom.x, atom.y, atom.z];
  const selection = () => MV.App.getState().selectedAtomIds;
  function centerFor(state) {
    const ids = selection();
    if (ids.size !== 1) return null;
    const id = ids.values().next().value;
    const index = state.atoms.findIndex(atom => atom.id === id);
    return index < 0 ? null : {atom: state.atoms[index], index};
  }

  function options() {
    return {region: $('Region').value, radius: $('Radius').valueAsNumber, step: $('Step').valueAsNumber,
      scale: $('Scale').valueAsNumber, angles: angles(), orientation, hydrogen: $('Hydrogen').checked, contour: $('Map').checked};
  }

  function overlayFor(state) {
    if (!ready || !$('Tools').open || !$('Axes').checked) return null;
    const center = centerFor(state);
    const {radius, angles: rotation, region} = options();
    if (!center || !(radius >= .1 && radius <= 25) || !rotation.every(Number.isFinite)) return null;
    return {origin: xyz(center.atom), axes: orientation ? B.rotationAxes(orientation) : B.axes(rotation), radius, region};
  }

  function sameGeometry(state, center) {
    return center?.atom.id === sample.centerId && state.atoms.length === sample.atoms.length &&
      JSON.stringify(state.metadata.cell ?? null) === sample.cell && state.atoms.every((a, i) => {
        const row = sample.atoms[i];
        return a.id === row.id && a.element === row.element && a.x === row.x && a.y === row.y && a.z === row.z;
      });
  }

  function resetResult(message = '') {
    if (worker) worker.terminate();
    worker = null;
    sample = null;
    $('Message').textContent = message;
    $('Result').textContent = '';
    $('ResultScope').textContent = '';
    $('Result').removeAttribute('title');
    $('Sectors').hidden = true; $('Sectors').tBodies[0].replaceChildren();
    $('MapOutput').hidden = true;
  }

  function sync() {
    if (!ready) return;
    const state = MV.App.getDisplayedState(), center = centerFor(state);
    if (sample && !sameGeometry(state, center)) resetResult('構造または中心原子が変わりました。再計算してください。');
    $('Center').textContent = center ? `中心原子 ${center.index+1} ${center.atom.element}` : '中心にする原子を1個選んでください。';
    $('Run').disabled = !center || !!worker;
    $('Cancel').disabled = !worker;
  }

  function calculate() {
    if (worker) return;
    resetResult();
    try {
      const state = MV.App.getDisplayedState(), center = centerFor(state), opts = options();
      if (!center) throw Error('中心にする原子を1個選んでください。');
      B.settings(opts);
      const cell = state.metadata.cell ?? null, radii = MV.Measurements.RADII;
      sample = {centerId: center.atom.id, cell: JSON.stringify(cell),
        atoms: state.atoms.map(({id, element, x, y, z}) => ({id, element, x, y, z}))};
      const atoms = sample.atoms.filter((_, i) => i !== center.index)
        .map(a => ({element: a.element, position: xyz(a), radius: radii[a.element]}));
      const task = new Worker('./buried-volume-worker.js?v=frame-20261202');
      worker = task;
      const finish = (error, result) => {
        if (worker !== task) return;
        task.terminate();
        worker = null;
        sync();
        if (!sample) return;
        if (error) { resetResult(error); return; }
        $('Message').textContent = '';
        $('Result').textContent = `${(100 * result.fraction).toFixed(2)} %（${result.buriedVolume.toFixed(3)} / ${result.volume.toFixed(3)} Å³）`;
        $('ResultScope').textContent=opts.region==='sphere' ? '球全体：' : '先頭（正方向）の領域：';
        showSectors(opts.region,result.sectors);
        if (result.contour) showMap(result.contour);
        $('Result').title = `占有格子点 ${result.occupied.toLocaleString()} / ${result.total.toLocaleString()}`;
      };
      task.onmessage = event => finish(event.data.error, event.data.result);
      task.onerror = () => finish('体積の計算を続けられませんでした。', null);
      $('Message').textContent = '格子点の占有を計算しています…';
      task.postMessage({atoms, origin: xyz(center.atom), options: opts, cell});
      sync();
    } catch (error) { resetResult(error.message); sync(); }
  }

  function showSectors(region, sectors) {
    const names=B.regions[region];
    const tbody=$('Sectors').tBodies[0];
    for (const sector of sectors) {
      const row=tbody.insertRow();
      row.insertCell().textContent=names.length ? sector.signs.map((sign,i)=>
        (sign>0?'+':'−')+'XYZ'[names[i]]+'′').join(' ') : '球全体';
      row.insertCell().textContent=(100*sector.fraction).toFixed(2);
      row.insertCell().textContent=sector.buriedVolume.toFixed(3);
      row.insertCell().textContent=sector.volume.toFixed(3);
    }
    $('Sectors').hidden=false;
  }

  function showMap({size,radius,values}) {
    const canvas=$('MapCanvas'), ctx=canvas.getContext('2d'), w=canvas.width, h=canvas.height;
    const left=46, top=12, extent=Math.min(w-95,h-52), side=extent/(size-1);
    const color=value=>`hsl(${210-185*Math.max(0,Math.min(1,(value/radius+1)/2))} 75% 54%)`;
    ctx.clearRect(0,0,w,h);
    // Center the sample cells and flip Y′ so upward on screen is positive.
    const pos=(x,y)=>[left+x*side,top+(size-1-y)*side];
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const z=values[y*size+x];
      if(!Number.isFinite(z))continue;
      const [px,py]=pos(x,y);ctx.fillStyle=color(z);ctx.fillRect(px-side/2,py-side/2,side+0.4,side+0.4);
    }
    // Piecewise-linear contours of the sampled heights. Skip cells that
    // touch missing data so no lines are invented across empty columns.
    ctx.lineWidth=1;ctx.strokeStyle='rgba(25,36,54,.65)';
    for(let levelIndex=-3;levelIndex<=3;levelIndex++){
      const level=levelIndex*radius/4;
      ctx.beginPath();
      for(let y=0;y<size-1;y++)for(let x=0;x<size-1;x++){
        const p=[[x,y],[x+1,y],[x+1,y+1],[x,y+1]];
        const z=p.map(([a,b])=>values[b*size+a]);
        if(!z.every(Number.isFinite))continue;
        for(const tri of [[0,1,2],[0,2,3]]) {
          const hit=[];
          for(let j=0;j<3;j++){
            const a=tri[j],b=tri[(j+1)%3];
            if((z[a]<level)===(z[b]<level))continue;
            const t=(level-z[a])/(z[b]-z[a]);
            hit.push(pos(p[a][0]+t*(p[b][0]-p[a][0]),p[a][1]+t*(p[b][1]-p[a][1])));
          }
          if(hit.length===2){ctx.moveTo(...hit[0]);ctx.lineTo(...hit[1]);}
        }
      }
      ctx.stroke();
    }
    ctx.strokeStyle='#4f6272';ctx.strokeRect(left,top,extent,extent);
    for(let i=0;i<extent;i++){ctx.fillStyle=color(radius*(1-2*i/(extent-1)));ctx.fillRect(left+extent+15,top+i,9,1);}
    ctx.fillStyle='#1e3240';ctx.font='12px system-ui';ctx.textAlign='center';
    ctx.fillText("X′ (Å)",left+extent/2,top+extent+33);ctx.fillText("Y′ (Å)",22,top+extent/2);
    const label=n=> Number(n.toFixed(2)).toString();
    ctx.fillText(label(-radius),left,top+extent+15);ctx.fillText('0',left+extent/2,top+extent+15);ctx.fillText(label(radius),left+extent,top+extent+15);
    ctx.textAlign='left';
    ctx.fillText(label(radius),left+extent+29,top+8);ctx.fillText('0',left+extent+29,top+extent/2+4);
    ctx.fillText(label(-radius),left+extent+29,top+extent);ctx.fillText('Z′ (Å)',left+extent+12,top+extent+21);
    $('MapOutput').hidden=false;
  }

  const colors = ['#e75d52', '#238f62', '#4879dc'];
  function drawWidget() {
    const canvas = $('Orientation'), ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height, cx = w/2, cy = h/2 + 1, radius = Math.min(w,h)*.33;
    const project = ([x,y,z]) => [cx + radius*(.866*x - .5*y), cy - radius*(-.25*x - .433*y + .866*z)];
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();ctx.arc(cx,cy,radius,0,2*Math.PI);
    ctx.fillStyle = 'rgba(100,150,225,.12)';ctx.fill();
    ctx.strokeStyle = '#879ab5';ctx.lineWidth = 1.3;ctx.stroke();
    const rotation = angles();
    if (!rotation.every(Number.isFinite)) return;
    const basis = orientation ? B.rotationAxes(orientation) : B.axes(rotation), planes = B.regions[$('Region').value];
    for (const axis of planes) {
      const a = basis[(axis+1)%3], b = basis[(axis+2)%3];
      ctx.beginPath();
      for (let i=0; i<=48; i++) {
        const t = i * Math.PI/24;
        const [x,y] = project(a.map((value,j) => value*Math.cos(t) + b[j]*Math.sin(t)));
        if (i === 0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      }
      ctx.strokeStyle = colors[axis];ctx.lineWidth = .9;ctx.setLineDash([2,3]);ctx.stroke();ctx.setLineDash([]);
    }
    ctx.font = 'bold 13px system-ui';ctx.textAlign = 'center';ctx.textBaseline = 'middle';
    basis.forEach((axis,i) => {
      const end = project(axis), label = project(axis.map(x => x*1.23));
      ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(...end);ctx.strokeStyle = colors[i];ctx.lineWidth = 2;ctx.stroke();
      ctx.beginPath();ctx.arc(...end,2.6,0,2*Math.PI);ctx.fillStyle = colors[i];ctx.fill();
      ctx.fillText('XYZ'[i] + '′', ...label);
    });
  }

  function redraw() {
    drawWidget();
    MV.App.renderer()?.requestDraw();
  }

  function changed(affectsResult = true) {
    if (affectsResult && sample) resetResult('計算条件が変わりました。再計算してください。');
    sync();redraw();
  }

  function orientationAffectsResult() {
    return $('Region').value !== 'sphere' || $('Map').checked;
  }

  function rotateFrame(axis, angle) {
    if (!ready || Math.abs(angle)<1e-12) return;
    const q = orientation || B.quaternion(angles().map(value => Number.isFinite(value) ? value : 0));
    orientation = B.turn(q,axis,angle);
    B.euler(orientation).forEach((value,i)=>{ $(angleFields[i]).value=String(Math.round(value*100)/100); });
    changed(orientationAffectsResult());
  }

  function wireWidget() {
    const widget = $('Orientation');
    widget.style.touchAction = 'none';
    function point(event) {
      const bounds = widget.getBoundingClientRect();
      return [(event.clientX-bounds.left)*widget.width/bounds.width-widget.width/2,
        (event.clientY-bounds.top)*widget.height/bounds.height-widget.height/2];
    }
    widget.addEventListener('pointerdown', event => {
      if (drag || event.button !== 0) return;
      event.preventDefault();widget.focus({preventScroll:true});widget.setPointerCapture(event.pointerId);
      const p = point(event), rim = Math.hypot(...p) >= Math.min(widget.width,widget.height)*.255;
      drag = {id: event.pointerId, point: p, rim};
    });
    widget.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id) return;
      const p = point(event), dx = p[0]-drag.point[0], dy = p[1]-drag.point[1];
      if (drag.rim || event.shiftKey) {
        // Signed angle across the pointer's previous and current polar rays.
        const [ax,ay]=drag.point, [bx,by]=p;
        const delta=drag.rim ? Math.atan2(ax*by-ay*bx,ax*bx+ay*by) : dx*.01;
        rotateFrame([0,0,1],delta);
      } else {
        rotateFrame([dy,dx,0],Math.hypot(dx,dy)*.01);
      }
      drag.point = p;
    });
    const end = event => { if (event.pointerId === drag?.id) drag = null; };
    for (const event of ['pointerup','pointercancel','lostpointercapture']) widget.addEventListener(event,end);
    widget.addEventListener('keydown', event => {
      const direction = {ArrowUp:-5, ArrowDown:5, ArrowLeft:-5, ArrowRight:5}[event.key];
      if (!direction) return;
      event.preventDefault();
      const axis=event.shiftKey ? [0,0,1] : ['ArrowUp','ArrowDown'].includes(event.key) ? [1,0,0] : [0,1,0];
      rotateFrame(axis,direction*Math.PI/180);
    });
  }

  function init() {
    if (ready || !$('Tools')) return;
    ready = true;
    $('Tools').addEventListener('toggle', () => {sync();redraw();});
    for (const field of ['Region','Radius','Step','Scale','Hydrogen','Map']) $(field).addEventListener('input', () => changed());
    for (const field of angleFields) $(field).addEventListener('input', () => {orientation=null;changed(orientationAffectsResult());});
    $('Axes').addEventListener('change', redraw);
    $('Run').addEventListener('click', calculate);
    $('Cancel').addEventListener('click', () => {resetResult('計算を中止しました。');sync();});
    $('Reset').addEventListener('click', () => {orientation=null;for(const field of angleFields)$(field).value='0';changed(orientationAffectsResult());});
    wireWidget();sync();redraw();
  }

  MV.BuriedVolumeUI = {init, sync, overlayFor, rotateFrame};
})(window);
