/* Isolated, read-only 3D viewer for a validated structure from the results list. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer;

  function toFrame(record) {
    const {symbols, atomIds, positions, cell, charge, multiplicity, engine, method, mode, energyEV} = record;
    const atoms = symbols.map((element, i) => {
      const [x, y, z] = positions[i];
      return {id: atomIds[i], element, x, y, z, charge: record.formalCharges?.[i] ?? 0};
    });
    const lattice = cell ? MV.Periodic.cell(cell.vectors, cell.pbc) : null;
    // Fixed topology can be empty. Infer connectivity only when it wasn't supplied.
    const fixed = Array.isArray(record.bonds);
    const bonds = fixed ? record.bonds.map(([i, j, order], k) => ({
      id: 'b' + (k+1), atom1: atomIds[i], atom2: atomIds[j], order: order === 1.5 ? 4 : order,
      type: 'covalent', source: 'manual'
    })) : MV.Bonding.inferBonds(atoms, lattice);
    const metadata = {
      title: record.title || record.roleLabel || '', sourceFormat: 'xyz', cell: lattice,
      totalCharge: charge, multiplicity, bondsInferred: !fixed, manualBondIds: fixed ? bonds.map(b => b.id) : []
    };
    if (record.nodeId) metadata.pathNodeId = record.nodeId;
    if (Number.isFinite(energyEV)) {
      const info = {engine, method, converged: record.converged, reason: record.reason};
      if (mode === 'afir') {
        metadata.afirCalculation = {...info, physicalEnergyEV: energyEV, biasEnergyEV: record.biasEV,
          step: record.index, validation: 'biased-trajectory-not-ts', atomIds: atomIds.slice()};
      } else {
        metadata.externalCalculation = {...info, energyEV, mode, charge, multiplicity, steps: record.steps};
      }
    }
    return {atoms, bonds, metadata};
  }

  function create(canvas) {
    const renderer = new MV.Renderer3DMol(null, {isolated: true});
    renderer.canvas = renderer.container = canvas;
    renderer.ctx = canvas.getContext('2d');
    if (!renderer.ctx) throw Error('3Dプレビュー用の描画領域を作成できません。');
    const controls = new AbortController();
    const {signal} = controls;
    canvas.style.touchAction = 'none';
    canvas.tabIndex = 0;
    if (!canvas.hasAttribute('aria-label'))
      canvas.setAttribute('aria-label', '計算結果の立体構造。矢印キーで回転、＋と−で拡大縮小、Homeで視点をリセット');
    const reset = () => { if (renderer.state) renderer.resetCamera(); };
    renderer.onKeyDown = e => {
      if (!renderer.state || e.altKey || e.ctrlKey || e.metaKey) return;
      switch (e.key) {
        case 'ArrowLeft': renderer.rotateTrackball(0, 0, -24, 0); break;
        case 'ArrowRight': renderer.rotateTrackball(0, 0, 24, 0); break;
        case 'ArrowUp': renderer.rotateTrackball(0, 0, 0, -24); break;
        case 'ArrowDown': renderer.rotateTrackball(0, 0, 0, 24); break;
        case '+': case '=': renderer.zoom = Math.min(12, renderer.zoom * 1.2); break;
        case '-': renderer.zoom = Math.max(.1, renderer.zoom / 1.2); break;
        case 'Home': e.preventDefault(); reset(); return;
        default: return;
      }
      e.preventDefault();
      renderer.requestDraw();
    };
    renderer.installCanvasEvents(signal);
    canvas.addEventListener('dblclick', reset, {signal});
    const observer = global.ResizeObserver && new global.ResizeObserver(() => {
      if (!signal.aborted && renderer.state && canvas.clientWidth && canvas.clientHeight) {
        renderer.resize();
        renderer.requestDraw();
      }
    });
    observer?.observe(canvas);

    function clear() {
      if (renderer.drawRequest !== null) global.cancelAnimationFrame(renderer.drawRequest);
      renderer.drawRequest = renderer.state = renderer.geometryCache = null;
      renderer.projectedAtoms = [];
      renderer.projectedBonds = [];
      renderer.ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    function show(record) {
      if (signal.aborted) return;
      clear();
      if (!record) return;
      // Keep the chosen viewing direction when comparing adjacent structures.
      const state = MV.Model.createState({viewSettings: {cartoonMode: 'off'}});
      Object.assign(state, toFrame(record));
      // A dialog can close, replace its contents and reopen at the same size
      // within one frame. Start a fresh observation if it is still hidden.
      if (observer && (!canvas.clientWidth || !canvas.clientHeight)) {
        renderer.state = state;
        renderer.fit(false);
        observer.disconnect();
        observer.observe(canvas);
      } else renderer.renderState(state, false);
    }
    function destroy() {
      controls.abort();
      observer?.disconnect();
      clear();
      renderer.atomSprites?.clear();
    }
    return {show, reset, destroy};
  }

  MV.ResultPreview = {create, toFrame};
})(window);
