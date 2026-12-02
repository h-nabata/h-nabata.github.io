const test = require('node:test');
const assert = require('node:assert/strict');
const { units, toAxis, fromAxis, bands, defaultRange, sample } = require('../ir-spectrum.js');

test('vacuum wavelength, ordinary frequency and photon energy retain the same IR band', () => {
  const center = 1000;
  assert.equal(toAxis(center, 'cm-1'), center);
  assert.equal(toAxis(center, 'um'), 10);
  assert.ok(Math.abs(toAxis(center, 'THz') - 29.9792458) < 1e-10);
  assert.ok(Math.abs(toAxis(center, 'meV') - 123.9841984332) < 1e-9);
  for (const unit of Object.keys(units)) assert.ok(Math.abs(fromAxis(toAxis(center,unit),unit) - center) < 1e-10);
  assert.ok(toAxis(center * 2, 'um') < toAxis(center, 'um'));
  assert.throws(() => toAxis(0, 'um'), /波長/);
  assert.throws(() => toAxis(NaN, 'THz'), /軸の値/);
});

test('known zero bands, missing intensities and imaginary modes are excluded without inventing intensities', () => {
  const result = { frequenciesCM:[4000,0,100,1000,600,200], imaginary:[true,false,false,false,false,false],
    irIntensitiesKMmol:[7000,600,40,80,null,0] };
  assert.deepEqual(bands(result), { peaks:[{wavenumber:100,intensity:40,mode:3},{wavenumber:1000,intensity:80,mode:4}], missing:1, known:3 });
  assert.deepEqual(bands({frequenciesCM:[1000],imaginary:[false]}), {peaks:[],missing:0,known:0});
  assert.throws(() => bands({...result,irIntensitiesKMmol:[80]}), /対応/);
  assert.throws(() => bands({...result,irIntensitiesKMmol:[7000,600,-40,80,null,0]}), /0以上/);
});

test('Gaussian broadening has the selected FWHM and the supplied intensity ratios', () => {
  const v = { frequenciesCM:[1000,1600], imaginary:[false,false], irIntensitiesKMmol:[50,10] };
  const peaks = bands(v).peaks, width = 20;
  const [lo,hi] = defaultRange(peaks,width);
  const data = sample(peaks,lo,hi,width);
  for (const [frequency, relative] of [[990,.5],[1000,1],[1010,.5],[1590,.1],[1600,.2],[1610,.1]]) {
    assert.ok(Math.abs(data.values.find(x=>x.wavenumber===frequency).absorption / data.maximum - relative) < 1e-12);
  }
  const overlap = sample([{wavenumber:1000,intensity:80},{wavenumber:1010,intensity:60}], 970,1040,width);
  assert.ok(Math.abs(overlap.values.find(x=>x.wavenumber===1000).absorption - 1.375) < 1e-12);
  assert.equal(sample(peaks,2100,2200,width).maximum,0);
  assert.throws(() => sample(peaks,lo,hi,0), /半値全幅/);
  assert.throws(() => sample(peaks,hi,lo,width), /横軸/);
});

test('peak and half-height points survive the grid budget in a wide plot', () => {
  const peaks = [{wavenumber:1234.56,intensity:20}];
  const points = sample(peaks,1,6000,.02).values;
  assert.ok(points.length <= 4100);
  assert.equal(points.find(x=>x.wavenumber===1234.56).absorption,1);
  assert.ok(Math.abs(points.find(x=>x.wavenumber===1234.56-.01).absorption-.5) < 1e-10);
});

test('IR intensity density integrates to the supplied band intensities at different widths', () => {
  const peaks = [{wavenumber:1000,intensity:40},{wavenumber:1012,intensity:60}];
  for (const width of [6,12,36]) {
    const { values,densityScale } = sample(peaks,800,1200,width);
    let area = 0;
    for (let i = 1; i < values.length; i++) {
      const [a,b] = [values[i-1],values[i]];
      area += (b.wavenumber - a.wavenumber) * (a.absorption + b.absorption) / 2;
    }
    assert.ok(Math.abs(area * densityScale - 100) < .01);
  }
});
