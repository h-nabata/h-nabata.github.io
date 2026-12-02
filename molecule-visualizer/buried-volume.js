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

  // [w,x,y,z] rotates the reference frame into world coordinates. Euler
  // angles are only used for numeric entry and presentation, never for drags.
  function multiply(a,b) {
    return [a[0]*b[0]-a[1]*b[1]-a[2]*b[2]-a[3]*b[3],
      a[0]*b[1]+a[1]*b[0]+a[2]*b[3]-a[3]*b[2],
      a[0]*b[2]-a[1]*b[3]+a[2]*b[0]+a[3]*b[1],
      a[0]*b[3]+a[1]*b[2]-a[2]*b[1]+a[3]*b[0]];
  }

  function quaternion(angles) {
    if (!vector(angles)) throw Error('X、Y、Zの回転角を数値で入力してください。');
    const [a,b,c]=angles.map(n => (n%360)*Math.PI/360);
    return multiply(multiply([Math.cos(c),0,0,Math.sin(c)],[Math.cos(b),0,Math.sin(b),0]),[Math.cos(a),Math.sin(a),0,0]);
  }

  function rotationAxes(q) {
    const norm=Array.isArray(q) && q.length===4 && q.every(Number.isFinite) ? Math.hypot(...q) : 0;
    if (!(norm>1e-12 && Number.isFinite(norm)))
      throw Error('分割球の向きが不正です。');
    const [w,x,y,z]=q.map(n=>n/norm);
    return [[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)],
      [2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x)],
      [2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y)]];
  }

  function euler(q) {
    const [a,b,c]=rotationAxes(q), cosY=Math.hypot(a[0],a[1]);
    // At the Euler-coordinate singularity, present an equivalent solution;
    // the actual orientation is still represented by the quaternion.
    return (cosY>1e-8 ? [Math.atan2(b[2],c[2]),Math.atan2(-a[2],cosY),Math.atan2(a[1],a[0])] :
      [Math.atan2(-c[1],b[1]),Math.atan2(-a[2],cosY),0]).map(n=>n*180/Math.PI);
  }

  function turn(orientation,axis,angle) {
    const n=Math.hypot(...axis);
    if (!Number.isFinite(angle) || !(n>0) || Math.abs(angle)<1e-12) return orientation;
    const q=multiply([Math.cos(angle/2), ...axis.map(x=>x*Math.sin(angle/2)/n)], orientation);
    const length=Math.hypot(...q);
    return q.map(x=>x/length);
  }

  function settings(opts) {
    const {radius, step, scale, angles, region} = opts;
    if (!Number.isFinite(radius) || radius < .1 || radius > 25) throw Error('球半径は0.1〜25 Åで指定してください。');
    if (!Number.isFinite(step) || step < .02 || step > 1) throw Error('格子間隔は0.02〜1 Åで指定してください。');
    if (!Number.isFinite(scale) || scale < .1 || scale > 3) throw Error('vdW半径の倍率は0.1〜3で指定してください。');
    if (!Object.hasOwn(regions, region)) throw Error('計測する球の範囲を指定してください。');
    if (step > radius / 2) throw Error('格子間隔は球半径の半分以下にしてください。');
    if (radius / step > 220) throw Error('格子点が多すぎます。格子間隔を広げてください。');
    const basis = opts.orientation ? rotationAxes(opts.orientation) : axes(angles);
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
    const count = 2**mask.length, totals = new Float64Array(count), counts = new Float64Array(count);
    const bit = axis => mask.includes(axis) ? 1 << mask.indexOf(axis) : 0;
    const xb=bit(0), yb=bit(1), zb=bit(2);
    function accumulate(bins, index, lo, hi) {
      if (lo>hi) return;
      if (!zb) bins[index] += hi-lo+1;
      else {
        if (hi>=0) bins[index] += hi-Math.max(0,lo)+1;
        if (lo<0) bins[index|zb] += Math.min(-1,hi)-lo+1;
      }
    }
    const gridLow = x => Math.ceil(x/step - .5 - 1e-10);
    const gridHigh = x => Math.floor(x/step - .5 + 1e-10);
    for (let ix = -limit; ix < limit; ix++) {
      const x = (ix+.5)*step, xCutoff = R2-x*x;
      if (xCutoff < 0) continue;
      const active = [];
      for (const s of spheres) {
        const slice = s.r2-(x-s.x)**2;
        if (slice >= 0) active.push({y: s.y, z: s.z, slice});
      }
      for (let iy = -limit; iy < limit; iy++) {
        const y = (iy+.5)*step, yCutoff = xCutoff-y*y;
        if (yCutoff < 0) continue;
        const zLimit = Math.sqrt(yCutoff), lo = gridLow(-zLimit), hi = gridHigh(zLimit);
        if (lo > hi) continue;
        const index=(ix<0 ? xb : 0) | (iy<0 ? yb : 0);
        accumulate(totals, index, lo, hi);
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
          accumulate(counts,index,Math.max(a,end+1),b);
          end = Math.max(end,b);
        }
      }
    }
    const volume = 4*Math.PI*radius**3 / (3*count);
    const sectors = Array.from(totals, (total,index) => {
      const occupied=counts[index], fraction=occupied/total;
      return {signs:mask.map((axis,i) => index & (1<<i) ? -1 : 1),
        total, occupied, fraction, volume, buriedVolume:fraction*volume};
    });
    return {...sectors[0], sectors, contributors: spheres.length,
      contour: opts.contour ? heightMap(region === 'sphere' ? spheres.map(({x,y,z,r2}) => {
        const [a,b,c]=opts.basis.map(axis=>dot(axis,[x,y,z])); return {x:a,y:b,z:c,r2};
      }) : spheres,radius) : null};
  }

  // Continuous frontmost occupied Z′, at each local (X′,Y′), clipped to
  // the probe. NaN is deliberately distinct from a 0 Å occupied surface.
  function heightMap(spheres,radius,size=81) {
    const h=2*radius/(size-1), values=new Float32Array(size*size).fill(NaN);
    let checks=0;
    for (const s of spheres) {
      const r=Math.sqrt(s.r2), first=v=>Math.max(0,Math.ceil((v-r+radius)/h-1e-10)),
        last=v=>Math.min(size-1,Math.floor((v+r+radius)/h+1e-10));
      for (let ix=first(s.x);ix<=last(s.x);ix++) {
        const x=ix*h-radius, slice=s.r2-(x-s.x)**2;
        if (slice<0) continue;
        const low=first(s.y), high=last(s.y);
        checks+=Math.max(0,high-low+1);
        if (checks>2e7) throw Error('等高線図の計算量が上限を超えました。等高線図をオフにすると体積のみ計算できます。');
        for (let iy=low;iy<=high;iy++) {
          const y=iy*h-radius, depth2=slice-(y-s.y)**2, probe2=radius**2-x*x-y*y;
          if (depth2<0 || probe2<0) continue;
          const depth=Math.sqrt(depth2), probe=Math.sqrt(probe2), top=Math.min(probe,s.z+depth);
          if (top < Math.max(-probe,s.z-depth)) continue;
          const i=iy*size+ix;
          if (!Number.isFinite(values[i]) || top>values[i]) values[i]=top;
        }
      }
    }
    return {size, radius, values};
  }

  return {regions, axes, quaternion, rotationAxes, euler, turn, settings, integrate};
});
