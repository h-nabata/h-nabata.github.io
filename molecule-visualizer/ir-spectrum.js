/* Infrared bands broadened in wavenumber space. */
(function (global) {
  'use strict';

  // SI defining constants: https://www.bipm.org/en/measurement-units/si-defining-constants
  const speedOfLight = 299792458;
  const planck = 6.62607015e-34;
  const elementaryCharge = 1.602176634e-19;
  const units = Object.freeze({
    'cm-1': { symbol:'cm⁻¹', label:'波数', factor:1 },
    um: { symbol:'µm', label:'真空波長', factor:1e4, reciprocal:true },
    THz: { symbol:'THz', label:'振動数', factor:speedOfLight * 1e-10 },
    meV: { symbol:'meV', label:'光子エネルギー', factor:planck * speedOfLight * 1e5 / elementaryCharge }
  });

  function convert(value, unit, inverse) {
    const info = units[unit];
    if (!Object.hasOwn(units, unit) || !Number.isFinite(value) || value < 0 || (info.reciprocal && value === 0)) {
      throw Error('軸の値は0以上、波長の場合は0より大きい値を指定してください。');
    }
    const result = info.reciprocal ? info.factor / value : inverse ? value / info.factor : value * info.factor;
    if (!Number.isFinite(result)) throw Error('選択した単位で軸の値を表せません。');
    return result;
  }

  const toAxis = (wavenumber, unit) => convert(wavenumber, unit, false);
  const fromAxis = (value, unit) => convert(value, unit, true);

  function bands(vibrations) {
    const { frequenciesCM, imaginary, irIntensitiesKMmol } = vibrations ?? {};
    if (irIntensitiesKMmol == null) return { peaks:[], missing:0, known:0 };
    if (!Array.isArray(frequenciesCM) || !Array.isArray(imaginary) ||
        !Array.isArray(irIntensitiesKMmol) || irIntensitiesKMmol.length !== frequenciesCM.length ||
        imaginary.length !== frequenciesCM.length) throw Error('IR強度と振動モードの対応を確認できません。');
    const peaks = [];
    let missing = 0, known = 0;
    frequenciesCM.forEach((wavenumber, index) => {
      if (!(wavenumber > 0) || !Number.isFinite(wavenumber) || imaginary[index]) return;
      const intensity = irIntensitiesKMmol[index];
      if (intensity == null) { missing++; return; }
      if (!Number.isFinite(intensity) || intensity < 0) throw Error('IR強度には0以上の数値を指定してください。');
      known++;
      if (intensity > 0) peaks.push({ wavenumber, intensity, mode:index + 1 });
    });
    peaks.sort((a,b) => a.wavenumber - b.wavenumber);
    return { peaks, missing, known };
  }

  function defaultRange(peaks, width) {
    const first = peaks[0].wavenumber, last = peaks.at(-1).wavenumber;
    const margin = Math.max(3 * width, (last - first) * .03);
    return [Math.max(first - margin, first / 2), last + margin];
  }

  function sample(peaks, low, high, width) {
    if (!Number.isFinite(width) || width <= 0) throw Error('半値全幅は0より大きい数値を指定してください。');
    const span = high - low;
    if (!Number.isFinite(low) || low < 0 || !Number.isFinite(span) || span <= 0) throw Error('横軸の最小値と最大値を確認してください。');
    const steps = Math.max(640, Math.min(4096, Math.ceil(span / width * 8)));
    const grid = new Set(Array.from({length:steps + 1}, (_,i) => i === steps ? high : low + span * (i / steps)));
    // Include each center and its half-height positions even if a wide window makes the grid coarse.
    for (const peak of peaks) {
      for (const relative of [-.5, 0, .5]) {
        const point = peak.wavenumber + width * relative;
        if (point > low && point < high) grid.add(point);
      }
    }
    const maxLine = peaks.reduce((max, peak) => Math.max(max,peak.intensity), 0);
    let start = 0;
    const values = [...grid].sort((a,b) => a - b).map(wavenumber => {
      while (start < peaks.length && (wavenumber - peaks[start].wavenumber) / width > 6) start++;
      let absorption = 0;
      for (let i = start; i < peaks.length; i++) {
        const offset = (wavenumber - peaks[i].wavenumber) / width;
        if (offset < -6) break;
        // The Gaussian area is proportional to the input intensity because all bands share the width.
        absorption += peaks[i].intensity / maxLine * Math.exp(-4 * Math.LN2 * offset * offset);
      }
      return { wavenumber, absorption };
    });
    const maximum = values.reduce((max, point) => Math.max(max,point.absorption), 0);
    // The area of a single band over wavenumber is its supplied intensity in km/mol.
    const densityScale = maxLine * Math.sqrt(4 * Math.LN2 / Math.PI) / width;
    return { values, maximum, densityScale };
  }

  const api = { units, toAxis, fromAxis, bands, defaultRange, sample };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.MoleculeVisualizer.IRSpectrum = api;
})(typeof window === 'undefined' ? globalThis : window);
