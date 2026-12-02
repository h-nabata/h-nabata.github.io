/* Voxel-center quadrature for the union of scaled van der Waals spheres. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.MoleculeVisualizer ??= {}).BuriedVolume = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const regions = Object.freeze({sphere: [], hemisphere: [2], quarter: [0, 2], octant: [0, 1, 2]});
  // Mantina et al., J. Phys. Chem. A 113, 5806 (2009), Table 12, DOI 10.1021/jp8111556.
  // Complements the existing Bondi radii used by the cone-angle measurement.
  const extendedRadii = Object.freeze({Be: 1.53, B: 1.92, Al: 1.84, Ca: 2.31, Ge: 2.11, Rb: 3.03,
    Sr: 2.49, Sb: 2.06, Cs: 3.43, Ba: 2.68, Bi: 2.07, Po: 1.97, At: 2.02, Rn: 2.20, Fr: 3.48, Ra: 2.83});
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const vector = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

  function axes(angles) {
    if (!vector(angles)) throw Error('X、Y、Zの回転角を数値で入力してください。');
    const [a, b, c] = angles.map(v => (v % 360) * Math.PI / 180);
    const [sx, sy, sz] = [Math.sin(a), Math.sin(b), Math.sin(c)];
    const [cx, cy, cz] = [Math.cos(a), Math.cos(b), Math.cos(c)];
    // Columns of Rz Ry Rx are the rotated local axes in world coordinates.
    return [[cz*cy, sz*cy, -sy], [cz*sy*sx-sz*cx, sz*sy*sx+cz*cx, cy*sx],
      [cz*sy*cx+sz*sx, sz*sy*cx-cz*sx, cy*cx]];
  }

  function settings(opts) {
    const {radius, step, scale, angles, region} = opts;
    if (!Number.isFinite(radius) || radius < .1 || radius > 25) throw Error('球半径は0.1〜25 Åで指定してください。');
    if (!Number.isFinite(step) || step < .02 || step > 1) throw Error('格子間隔は0.02〜1 Åで指定してください。');
    if (!Number.isFinite(scale) || scale < .1 || scale > 3) throw Error('vdW半径の倍率は0.1〜3で指定してください。');
    if (!Object.hasOwn(regions, region)) throw Error('計測する球の範囲を指定してください。');
    if (step > radius / 2) throw Error('格子間隔は球半径の半分以下にしてください。');
    if (radius / step > 220) throw Error('格子点が多すぎます。格子間隔を広げてください。');
    const basis = axes(angles);
    return {...opts, radius, step, scale, angles, region, basis};
  }

  function translatedCenters(delta, cutoff, cell, budget, visit) {
    if (!cell) { if (dot(delta, delta) < cutoff**2) visit(delta); return; }
    const {vectors, periodic, reciprocal, widths} = cell;
    const bounds = reciprocal.map((row, i) => {
      const f = dot(row, delta), h = widths[i] * cutoff;
      return periodic[i] ? [Math.ceil(-f-h-1e-10), Math.floor(-f+h+1e-10)] : [0, 0];
    });
    const count = bounds.reduce((n, [lo, hi]) => n * Math.max(0, hi-lo+1), 1);
    budget.visits += count;
    if (bounds.some(row => !row.every(Number.isSafeInteger)) || !Number.isSafeInteger(count) || budget.visits > 2e6)
      throw Error('重なる周期像が多すぎます。セルと球半径を確認してください。');
    const [[ax, bx], [ay, by], [az, bz]] = bounds;
    for (let a = ax; a <= bx; a++) for (let b = ay; b <= by; b++) for (let c = az; c <= bz; c++) {
      const p = delta.map((x, i) => x + a*vectors[0][i] + b*vectors[1][i] + c*vectors[2][i]);
      if (dot(p, p) < cutoff**2) visit(p);
    }
  }

  function prepareCell(cell) {
    if (!cell?.pbc?.some(Boolean)) return null;
    const {vectors, pbc: periodic} = cell;
    if (!Array.isArray(vectors) || vectors.length !== 3 || !vectors.every(vector) || periodic.length !== 3 ||
        periodic.some(x => typeof x !== 'boolean')) throw Error('周期セルの座標が不正です。');
    const reciprocal = vectors.map((_, i) => cross(vectors[(i+1)%3], vectors[(i+2)%3]));
    const volume = dot(vectors[0], reciprocal[0]);
    if (Math.abs(volume) < 1e-6) throw Error('周期セルから格子像を求められません。');
    reciprocal.forEach(row => row.forEach((x, i) => { row[i] = x / volume; }));
    return {vectors, periodic, reciprocal, widths: reciprocal.map(row => Math.hypot(...row))};
  }

  function prepareSpheres(atoms, origin, opts, cell) {
    if (!vector(origin) || !Array.isArray(atoms)) throw Error('中心原子と周囲の座標を確認してください。');
    const result = [], missing = new Set(), budget = {visits: 0};
    cell = prepareCell(cell);
    for (const atom of atoms) {
      if (atom.element === 'H' && !opts.hydrogen) continue;
      const radius = (atom.radius ?? extendedRadii[atom.element]) * opts.scale;
      if (!(radius > 0 && Number.isFinite(radius))) { missing.add(atom.element); continue; }
      if (!vector(atom.position)) throw Error('原子座標が有限値ではありません。');
      const delta = atom.position.map((x, i) => x - origin[i]);
      translatedCenters(delta, opts.radius + radius, cell, budget, p => {
        const [x, y, z] = opts.region === 'sphere' ? p : opts.basis.map(axis => dot(axis, p));
        result.push({x, y, z, r2: radius*radius});
      });
    }
    if (missing.size) throw Error(`vdW半径が未登録の元素があります（${[...missing].sort().join('、')}）。`);
    return result;
  }

  function integrate({atoms, origin, options, cell} = {}) {
    const opts = settings(options ?? {});
    const {radius, step, region} = opts;
    const spheres = prepareSpheres(atoms, origin, opts, cell);
    const mask = regions[region], limit = Math.ceil(radius/step), R2 = radius**2;
    const start = axis => mask.includes(axis) ? 0 : -limit;
    const gridLow = x => Math.ceil(x/step - .5 - 1e-10);
    const gridHigh = x => Math.floor(x/step - .5 + 1e-10);
    let total = 0, occupied = 0;
    for (let ix = start(0); ix < limit; ix++) {
      const x = (ix+.5)*step, xCutoff = R2-x*x;
      if (xCutoff < 0) continue;
      const active = [];
      for (const s of spheres) {
        const slice = s.r2-(x-s.x)**2;
        if (slice >= 0) active.push({y: s.y, z: s.z, slice});
      }
      for (let iy = start(1); iy < limit; iy++) {
        const y = (iy+.5)*step, yCutoff = xCutoff-y*y;
        if (yCutoff < 0) continue;
        const zLimit = Math.sqrt(yCutoff), lo = Math.max(start(2), gridLow(-zLimit)), hi = gridHigh(zLimit);
        if (lo > hi) continue;
        total += hi-lo+1;
        // Merge occupied integer z intervals so overlapping atomic spheres count once.
        const intervals = [];
        for (const s of active) {
          const depth2 = s.slice-(y-s.y)**2;
          if (depth2 < 0) continue;
          const depth = Math.sqrt(depth2), a = Math.max(lo, gridLow(s.z-depth)), b = Math.min(hi, gridHigh(s.z+depth));
          if (a <= b) intervals.push([a, b]);
        }
        intervals.sort((a,b) => a[0]-b[0]);
        let end = lo-1;
        for (const [a,b] of intervals) {
          occupied += Math.max(0, b-Math.max(a-1,end));
          end = Math.max(end,b);
        }
      }
    }
    const fraction = occupied / total;
    const volume = 4*Math.PI*radius**3 / (3*2**mask.length);
    return {fraction, buriedVolume: fraction*volume, volume, occupied, total, contributors: spheres.length};
  }

  return {regions, axes, settings, integrate};
});
