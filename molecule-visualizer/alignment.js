/* Align an entire structure to an ordered selection, using a proper rigid transform. */
(function (global) {
  'use strict';

  const MV = global.MoleculeVisualizer;
  const G = MV.Geometry;
  const axes = ['x', 'y', 'z'];
  const zero = {x: 0, y: 0, z: 0};
  const basis = axes.map(axis => ({...zero, [axis]: 1}));
  const length = point => Math.hypot(point.x, point.y, point.z);
  const finitePoint = point => axes.every(axis => Number.isFinite(point[axis]));
  const cartesianExtras = new Set(['force', 'forces', 'vel', 'velocity', 'velocities', 'velo', 'momenta']);
  const get = id => document.getElementById(id);

  function direction(from, to) {
    const displacement = G.vsub(to, from);
    const distance = length(displacement);
    if (!Number.isFinite(distance) || distance <= 1e-9) {
      throw Error('基準にする原子が同じ位置にあります。別々の位置にある原子を選んでください。');
    }
    return G.vscale(displacement, 1 / distance);
  }

  function alignAxis(first, target) {
    const second = basis[target];
    const normal = G.cross(first, second);
    const sine = length(normal);
    const cosine = G.dot(first, second);
    if (sine <= 1e-15 && cosine > 0) return basis;
    // For an antiparallel vector, the next Cartesian axis fixes the otherwise
    // ambiguous roll. Otherwise use the shortest rotation from A → B.
    const turnAxis = sine <= 1e-15 ? basis[(target + 1) % 3] : G.vscale(normal, 1 / sine);
    const degrees = Math.atan2(sine, cosine) * 180 / Math.PI;
    return basis.map(axis => G.rotateAroundAxis(axis, zero, turnAxis, -degrees));
  }

  function alignPlane(first, third, firstAxis, secondAxis) {
    const normal = G.cross(first, third);
    const separation = length(normal);
    if (separation <= 1e-8) {
      throw Error('3原子が一直線上、またはほぼ一直線上にあるため平面を決められません。');
    }
    const unitNormal = G.vscale(normal, 1 / separation);
    const rotation = [];
    rotation[firstAxis] = first;
    rotation[secondAxis] = G.cross(unitNormal, first);
    const parity = (firstAxis + 1) % 3 === secondAxis ? 1 : -1;
    rotation[3 - firstAxis - secondAxis] = G.vscale(unitNormal, parity);
    return rotation;
  }

  function fromSelection(state, target = '') {
    const byId = new Map(state.atoms.map(atom => [atom.id, atom]));
    const anchors = [...state.selectedAtomIds].map(id => byId.get(id));
    if (anchors.length !== target.length + 1 || !/^(?:[xyz]{1,2})?$/.test(target) ||
        (target.length === 2 && target[0] === target[1])) {
      throw Error('原点合わせは1原子、軸合わせは2原子、平面合わせは3原子を順に選んでください。');
    }
    if (anchors.some(atom => !atom || !finitePoint(atom))) throw Error('選択した原子の座標を確認してください。');

    const [a, b, c] = anchors;
    let rotation = basis;
    if (b) {
      const first = direction(a, b);
      const firstAxis = axes.indexOf(target[0]);
      rotation = c
        ? alignPlane(first, direction(a, c), firstAxis, axes.indexOf(target[1]))
        : alignAxis(first, firstAxis);
    }
    return {origin: {x: a.x, y: a.y, z: a.z}, rotation};
  }

  function rotate(vector, rotation) {
    return {x: G.dot(rotation[0], vector), y: G.dot(rotation[1], vector), z: G.dot(rotation[2], vector)};
  }

  function rotateComponents(locked, rotation) {
    if (!Array.isArray(locked) || locked.length !== 3 || !locked.every(flag => typeof flag === 'boolean')) {
      throw Error('方向固定の設定が不正です。拘束一覧で指定を確認してください。');
    }
    return rotation.map(row => {
      const mapped = axes.map((axis, i) => Math.abs(row[axis]) > 1e-10 ? locked[i] : null)
        .filter(flag => flag !== null);
      if (mapped.some(flag => flag !== mapped[0])) {
        throw Error('回転後のCartesian方向固定をX・Y・Zの組合せで表せません。該当する方向固定を解除してから座標を合わせてください。');
      }
      return mapped[0];
    });
  }

  function rotateExtras(extras, rotation) {
    if (!extras) return extras;
    let updated = extras;
    for (const [name, column] of Object.entries(extras)) {
      if (!cartesianExtras.has(name.toLowerCase()) || column.type !== 'R' || column.values.length !== 3) continue;
      const [x, y, z] = column.values.map(value => Number(String(value).replace(/[dD]/g, 'e')));
      const vector = {x, y, z};
      if (!finitePoint(vector)) throw Error('拡張XYZのベクトル列に有限でない値があります。');
      if (updated === extras) updated = {...extras};
      const transformed = rotate(vector, rotation);
      if (!finitePoint(transformed)) throw Error('変換後の拡張XYZのベクトル列が有限でありません。');
      updated[name] = {...column, values: axes.map(axis => String(transformed[axis]))};
    }
    return updated;
  }

  function transformFrame(frame, transform, rotationChanges) {
    const {rotation, origin, destination = zero} = transform;
    const metadata = {...frame.metadata};
    const atoms = frame.atoms.map(atom => {
      const position = G.vadd(rotate(G.vsub(atom, origin), rotation), destination);
      if (!finitePoint(position)) throw Error('変換後の原子座標が有限であることを確認してください。');
      if (!rotationChanges) return {...atom, ...position};
      return {...atom, ...position, xyzExtras: rotateExtras(atom.xyzExtras, rotation)};
    });
    const cell = metadata.cell;
    if (cell && rotationChanges) {
      const vectors = cell.vectors.map(([x, y, z]) => {
        const v = rotate({x, y, z}, rotation);
        return [v.x, v.y, v.z];
      });
      metadata.cell = MV.Periodic.cell(vectors, cell.pbc);
    }
    const fixed = metadata.optimization?.fixedComponents;
    if (rotationChanges && fixed?.length) {
      const fixedComponents = fixed.map(row => row.enabled === false || row.basis === 'fractional'
        ? row
        : {...row, axes: rotateComponents(row.axes, rotation)});
      metadata.optimization = {...metadata.optimization, fixedComponents};
    }
    if (rotationChanges && !metadata.selectiveImported && metadata.sourceFormat === 'espresso') {
      for (const atom of atoms) {
        if (!atom.selective) continue;
        atom.selective = rotateComponents(atom.selective.map(flag => flag.toUpperCase() === 'F'), rotation)
          .map(locked => locked ? 'F' : 'T');
      }
    }
    // A saved result still belongs to the geometry and coordinate frame of
    // its original calculation, even where a scalar energy is invariant.
    delete metadata.externalCalculation;
    delete metadata.afirCalculation;
    return {...frame, atoms, metadata};
  }

  function applyTransform(state, transform) {
    const rotationChanges = transform.rotation.some((row, i) =>
      axes.some((axis, j) => Math.abs(row[axis] - Number(i === j)) > 1e-15));
    const frames = state.metadata.trajectory;
    const current = state.metadata.frameIndex || 0;
    if (frames?.length) MV.Model.checkPathOrder([state, ...frames.filter((_, i) => i !== current)]);
    const next = transformFrame(state, transform, rotationChanges);
    if (frames?.length) {
      next.metadata.trajectory = frames.map((frame, i) => i === current
        ? MV.Periodic.snapshot(next)
        : transformFrame(frame, transform, rotationChanges));
    }
    return next;
  }

  function init() {
    const open = get('btnAlignStructure');
    if (!open) return;
    const dialog = get('alignmentDialog');
    const selections = get('alignmentSelection');
    const status = get('alignmentStatus');
    const axis = get('alignAxis');
    const plane = get('alignPlane');
    const buttons = [
      [get('alignOrigin'), () => ''],
      [get('alignOnAxis'), () => axis.value],
      [get('alignOnPlane'), () => plane.value]
    ];
    const app = MV.App;
    function ensureEditable() {
      if (app.hasCoordinateDraft()) throw Error('座標欄の編集を適用してから座標を合わせてください。');
      if (app.renderer().previewOnly) throw Error('プレビューを終了し、編集する構造の原子を選んでください。');
      if (MV.EngineUI?.isBusy() || MV.AFIRUI?.isBusy() || MV.WorkflowUI?.isBusy() || get('cancelAdvanced')?.disabled === false) {
        throw Error('処理中の計算が終わってから座標を合わせてください。');
      }
    }

    open.addEventListener('click', () => {
      MV.Studio?.stop();
      const state = app.getState();
      const labels = [...state.selectedAtomIds].map(id => {
        const index = state.atoms.findIndex(atom => atom.id === id);
        return index < 0 ? '' : `${index + 1}:${state.atoms[index].element}`;
      }).filter(Boolean);
      selections.textContent = labels.length && labels.length <= 3
        ? '選択順　' + labels.map((label, i) => `${'ABC'[i]} = ${label}`).join('、')
        : '基準にする原子を1〜3個選択してください。';
      for (const [i, [button]] of buttons.entries()) button.disabled = labels.length !== i + 1;
      axis.disabled = labels.length !== 2;
      plane.disabled = labels.length !== 3;
      status.textContent = '';
      dialog.showModal();
    });

    for (const [button, target] of buttons) button.addEventListener('click', () => {
      try {
        ensureEditable();
        const destination = target();
        const transform = fromSelection(app.getState(), destination);
        app.change('align to selected atoms', state => applyTransform(state, transform), true);
        MV.EnergyProfile?.reset();
        dialog.close();
        const label = destination.toUpperCase();
        app.setStatus(label.length === 2 ? `${label}の平面に座標を合わせました。`
          : label ? `${label}軸の正方向に座標を合わせました。` : '選択した原子が原点に来るよう全体を移動しました。');
      } catch (error) {
        status.textContent = error.message;
      }
    });
  }

  MV.Alignment = {fromSelection, applyTransform};
  if (global.document) document.addEventListener('DOMContentLoaded', init);
})(window);
