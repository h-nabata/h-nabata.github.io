/* Buried volume uses a local frame, independent of the document and camera. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer, B = MV.BuriedVolume;
  const $ = name => document.getElementById('buriedVolume' + name);
  const angleFields = ['RotateX', 'RotateY', 'RotateZ'];
  let ready = false, worker = null, sample = null, drag = null;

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
      scale: $('Scale').valueAsNumber, angles: angles(), hydrogen: $('Hydrogen').checked};
  }

  function overlayFor(state) {
    if (!ready || !$('Tools').open || !$('Axes').checked) return null;
    const center = centerFor(state);
    const {radius, angles: rotation, region} = options();
    if (!center || !(radius >= .1 && radius <= 25) || !rotation.every(Number.isFinite)) return null;
    return {origin: xyz(center.atom), axes: B.axes(rotation), radius, region};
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
    $('Result').removeAttribute('title');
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
      const task = new Worker('./buried-volume-worker.js?v=20261202');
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
        $('Result').title = `占有格子点 ${result.occupied.toLocaleString()} / ${result.total.toLocaleString()}`;
      };
      task.onmessage = event => finish(event.data.error, event.data.result);
      task.onerror = () => finish('体積の計算を続けられませんでした。', null);
      $('Message').textContent = '格子点の占有を計算しています…';
      task.postMessage({atoms, origin: xyz(center.atom), options: opts, cell});
      sync();
    } catch (error) { resetResult(error.message); sync(); }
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
    const basis = B.axes(rotation), planes = B.regions[$('Region').value];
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

  function setAngles(rotation) {
    rotation.forEach((value,i) => { $(angleFields[i]).value = Math.round((((value % 360)+540)%360-180)*10)/10; });
    changed($('Region').value !== 'sphere');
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
      drag = {id: event.pointerId, point: p, rim, rotation: angles().map(value => Number.isFinite(value) ? value : 0)};
    });
    widget.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id) return;
      const p = point(event), dx = p[0]-drag.point[0], dy = p[1]-drag.point[1];
      if (drag.rim || event.shiftKey) {
        const delta = drag.rim ? (Math.atan2(p[1],p[0]) - Math.atan2(drag.point[1],drag.point[0]))*180/Math.PI : dx;
        drag.rotation[2] += delta;
      } else {
        drag.rotation[0] += dy;
        drag.rotation[1] += dx;
      }
      drag.point = p;
      setAngles(drag.rotation);
    });
    const end = event => { if (event.pointerId === drag?.id) drag = null; };
    for (const event of ['pointerup','pointercancel','lostpointercapture']) widget.addEventListener(event,end);
    widget.addEventListener('keydown', event => {
      const direction = {ArrowUp:-5, ArrowDown:5, ArrowLeft:-5, ArrowRight:5}[event.key];
      if (!direction) return;
      event.preventDefault();
      const rotation = angles().map(value => Number.isFinite(value) ? value : 0);
      rotation[event.shiftKey ? 2 : ['ArrowUp','ArrowDown'].includes(event.key) ? 0 : 1] += direction;
      setAngles(rotation);
    });
  }

  function init() {
    if (ready || !$('Tools')) return;
    ready = true;
    $('Tools').addEventListener('toggle', () => {sync();redraw();});
    for (const field of ['Region','Radius','Step','Scale','Hydrogen']) $(field).addEventListener('input', () => changed());
    for (const field of angleFields) $(field).addEventListener('input', () => changed($('Region').value !== 'sphere'));
    $('Axes').addEventListener('change', redraw);
    $('Run').addEventListener('click', calculate);
    $('Cancel').addEventListener('click', () => {resetResult('計算を中止しました。');sync();});
    $('Reset').addEventListener('click', () => setAngles([0,0,0]));
    wireWidget();sync();redraw();
  }

  MV.BuriedVolumeUI = {init, sync, overlayFor};
})(window);
