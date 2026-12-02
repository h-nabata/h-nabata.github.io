/* Gaussian electric dipole polarizabilities, in atomic units.
 * Gaussian Polar describes the packed order and Cartesian frame. Examples of
 * the packed l601 record and the explicit-column Alpha block are available at
 * https://docs.iochem-bd.org/data/codes/gaussian/l601.polariz-d3e17490.html and
 * https://ccl.net/chemistry/resources/messages/2021/02/11.004-dir/index.html.
 */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};
  const numberPattern = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[de][+-]?\\d+)?';
  const numberToken = new RegExp(numberPattern, 'ig');
  const scfHeader = new RegExp(`^\\s*SCF\\s+polarizability\\s*for\\s+W\\s*=\\s*(${numberPattern})\\s*:\\s*$`, 'i');
  const alphaHeader = /^\s*Dipole polarizability,\s*Alpha\s*\((standard|input|dipole) orientation\)\.?\s*$/i;
  const alphaFrequency = new RegExp(`^\\s*Alpha\\(\\s*(${numberPattern})\\s*;\\s*(${numberPattern})\\s*\\)\\s*:\\s*$`, 'i');
  const linkBoundary = /^\s*(?:--Link1--\s*$|Link1:\s*Proceeding to internal job step number\b)/i;
  const components = ['xx', 'xy', 'yy', 'xz', 'yz', 'zz'];
  const axes = ['x', 'y', 'z'];
  const tolerance = 2e-5; // Gaussian Cartesian orientation tables round to six decimals in Å.
  const toNumber = token => Number(token.replace(/d/i, 'e'));

  function numbers(text) {
    const values = [];
    let end = 0;
    for (const token of text.matchAll(numberToken)) {
      if (text.slice(end, token.index).trim() ||
          (end > 0 && token.index === end && !/^[+-]/.test(token[0]))) return null;
      values.push(toNumber(token[0]));
      end = token.index + token[0].length;
    }
    return values.length && !text.slice(end).trim() && values.every(Number.isFinite) ? values : null;
  }

  function fromPacked([xx, xy, yy, xz, yz, zz]) {
    return [[xx,xy,xz], [xy,yy,yz], [xz,yz,zz]];
  }

  function packedBlock(lines, index, first) {
    const values = first.trim() ? numbers(first) : [];
    if (!values) return null;
    for (let row = index + 1; values.length < 6 && row <= index + 3 && row < lines.length; row++) {
      const next = numbers(lines[row]);
      if (!next) return null;
      values.push(...next);
    }
    return values.length === 6 ? fromPacked(values) : null;
  }

  function scfBlock(lines, index) {
    const rows = [];
    let row = index + 1;
    if (lines[row]?.trim().split(/\s+/).join(' ') === '1 2 3') row++;
    for (let expected = 1; expected <= 3; expected++, row++) {
      const values = numbers(lines[row] || '');
      if (!values || values.shift() !== expected || ![expected, 3].includes(values.length)) return null;
      rows.push(values);
    }
    if (rows.every((values,i) => values.length === i + 1)) return fromPacked(rows.flat());
    if (!rows.every(values => values.length === 3)) return null;
    for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) {
      if (Math.abs(rows[i][j] - rows[j][i]) > 1e-8 * Math.max(1, Math.abs(rows[i][j]), Math.abs(rows[j][i]))) return null;
      rows[i][j] = rows[j][i] = (rows[i][j] + rows[j][i]) / 2;
    }
    return rows;
  }

  function alphaBlocks(lines, index) {
    const records = [];
    let current;
    for (let row = index + 1; row < lines.length; row++) {
      const line = lines[row];
      if (/^\s*Alpha\(/i.test(line)) {
        const match = line.match(alphaFrequency);
        const frequency = match && toNumber(match[2]);
        current = match && Number.isFinite(frequency) && toNumber(match[1]) === -frequency
          ? {frequencyAU:Math.abs(frequency), line:row, values:new Map(), atomicColumn:-1}
          : null;
      } else if (!line.trim() || /^\s*\(esu units\b/i.test(line)) {
        continue;
      } else if (/^\s*\(a\.?\s*u\.?\)/i.test(line)) {
        if (current) current.atomicColumn = 0;
      } else {
        const component = line.match(/^\s*(iso|aniso|[xyz]{2})\s+(.+)\s*$/i);
        if (!component) break;
        if (!current || current.atomicColumn !== 0) continue;
        const label = component[1].toLowerCase().split('').sort().join('');
        if (!components.includes(label)) continue;
        const values = numbers(component[2]);
        if (!values || (current.values.has(label) && current.values.get(label) !== values[0])) {
          current = null;
          continue;
        }
        current.values.set(label, values[0]);
        if (current.values.size === 6) {
          records.push({line:current.line, frequencyAU:current.frequencyAU,
            matrix:fromPacked(components.map(name => current.values.get(name)))});
          current = null;
        }
      }
    }
    return records;
  }

  function sameShape(a, b) {
    if (!b || a === b) return true;
    if (a.positions.length !== b.positions.length || a.symbols.some((symbol,i) => symbol !== b.symbols[i])) return false;
    if (!sameElectronicState(a.charge,a.multiplicity,b)) return false;
    if (a.positions.every((point,i) => point.every((x,j) => Math.abs(x - b.positions[i][j]) <= tolerance))) return true;
    try { return MV.StructureAnalysis?.align(a.positions, b.positions, {correspondence:'fileOrder'}).maxDeviation <= tolerance; }
    catch (_error) { return false; }
  }

  function sameElectronicState(charge, multiplicity, frame) {
    return !(Number.isInteger(charge) && Number.isInteger(frame.charge) && charge !== frame.charge) &&
      !(Number.isInteger(multiplicity) && Number.isInteger(frame.multiplicity) && multiplicity !== frame.multiplicity);
  }

  function parseGaussianLog(text, suppliedFrames) {
    const lines = String(text).replace(/^\uFEFF/,'').split(/\r\n?|[\n\u0085\u2028\u2029]/), records = [];
    let frames = suppliedFrames;
    if (!frames) {
      // A tensor remains meaningful if its geometry is absent or cannot be read.
      try { frames = MV.VibrationImport?.gaussianOrientations(lines) || []; }
      catch (_error) { frames = []; }
    }
    const orientations = new Map();
    let cursor = 0, job = 0, latest;
    function collect(record, source, orientation) {
      const frame = orientations.get(orientation);
      const geometry = frame && sameShape(frame, latest) ? {...frame,line:frame.line+1} : null;
      records.push({...record,source,orientation,geometry,job:job+1,line:record.line+1});
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (linkBoundary.test(line)) {
        job++;
        orientations.clear();
        latest = null;
      }
      while (cursor < frames.length && (frames[cursor].end ?? frames[cursor].line) < i) {
        const frame = frames[cursor++];
        if ((frame.job ?? job) !== job) continue;
        const kind = frame.kind.toLowerCase();
        latest = frame;
        orientations.set(kind,frame);
      }
      const packed = line.match(/^\s*Exact\s+polarizability\s*:\s*(.*)$/i);
      if (packed) {
        const matrix = packedBlock(lines,i,packed[1]);
        if (matrix) collect({matrix,line:i,frequencyAU:null},'Exact polarizability','standard');
        continue;
      }
      const scf = line.match(scfHeader);
      if (scf) {
        const matrix = scfBlock(lines,i), frequencyAU = toNumber(scf[1]);
        if (matrix && Number.isFinite(frequencyAU) && frequencyAU >= 0) collect({matrix,line:i,frequencyAU},'SCF polarizability','standard');
        continue;
      }
      const alpha = line.match(alphaHeader);
      if (alpha) for (const record of alphaBlocks(lines,i)) collect(record,'Alpha',alpha[1].toLowerCase());
    }
    return records;
  }

  function principal(matrix) {
    const scale = Math.max(...matrix.flat().map(Math.abs));
    const a = matrix.map(row => row.map(value => value / (scale || 1)));
    const vectors = [[1,0,0],[0,1,0],[0,0,1]];
    for (let iter = 0; iter < 32; iter++) {
      let p = 0, q = 1;
      for (const [i,j] of [[0,2],[1,2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) [p,q] = [i,j];
      const off = a[p][q];
      if (Math.abs(off) <= 1e-15) break;
      const pp = a[p][p], qq = a[q][q];
      const angle = .5 * Math.atan2(2 * off, qq - pp), c = Math.cos(angle), s = Math.sin(angle);
      for (let k = 0; k < 3; k++) {
        if (k !== p && k !== q) {
          const [kp,kq] = [a[k][p],a[k][q]];
          a[k][p] = a[p][k] = c*kp - s*kq;
          a[k][q] = a[q][k] = s*kp + c*kq;
        }
        const [vp,vq] = [vectors[k][p],vectors[k][q]];
        vectors[k][p] = c*vp - s*vq;
        vectors[k][q] = s*vp + c*vq;
      }
      a[p][p] = c*c*pp - 2*s*c*off + s*s*qq;
      a[q][q] = s*s*pp + 2*s*c*off + c*c*qq;
      a[p][q] = a[q][p] = 0;
    }
    const eigen = [0,1,2].sort((i,j) => a[j][j] - a[i][i]).map(i => {
      const direction = vectors.map(row => row[i]);
      const pivot = direction.reduce((index,x,j) => Math.abs(x) > Math.abs(direction[index]) ? j : index, 0);
      return {value:a[i][i] * scale, direction:direction.map(x => direction[pivot] < 0 ? -x : x)};
    });
    const [p,q,r] = eigen.map(entry => entry.value);
    const max = Math.max(Math.abs(p),Math.abs(q),Math.abs(r));
    return {eigen, isotropic:p/3 + q/3 + r/3,
      anisotropy:Math.hypot(p-q,q-r,r-p)/Math.SQRT2,
      degenerate:Math.min(Math.abs(p-q),Math.abs(q-r)) <= max * 1e-8};
  }

  function geometryMatch(state, frame) {
    if (!state?.atoms || !frame || state.metadata?.cell?.pbc?.some(Boolean) || state.atoms.length !== frame.symbols.length) return null;
    if (!sameElectronicState(state.metadata?.totalCharge, state.metadata?.multiplicity, frame)) return null;
    // Translation changes the placement of the glyph, but not Cartesian tensor axes.
    const offset = axes.map((axis,i) => state.atoms[0][axis] - frame.positions[0][i]);
    if (!state.atoms.every((atom,i) => atom.element === frame.symbols[i] &&
      axes.every((axis,j) => Math.abs(atom[axis] - offset[j] - frame.positions[i][j]) <= tolerance))) return null;
    return axes.map((axis,j) => frame.positions.reduce((sum,point) => sum + point[j]/frame.positions.length,offset[j]));
  }

  MV.Polarizability = {parseGaussianLog, principal, geometryMatch};
})(globalThis);
