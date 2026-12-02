const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../buried-volume.js');

const base = {region:'sphere', radius:3, step:.04, scale:1, angles:[0,0,0], hydrogen:false};
const atom = (position, radius, element='C') => ({position,radius,element});
const calculate = (atoms, options={}, cell=null, origin=[0,0,0]) =>
  B.integrate({atoms, origin, options:{...base,...options}, cell});
const nearly = (actual, expected, tolerance=.0003) => assert.ok(Math.abs(actual-expected)<=tolerance, `${actual} vs ${expected}`);

test('centered occupancy has the analytic volume fraction in each sector', () => {
  for (const [region, mask] of Object.entries(B.regions)) {
    const r = calculate([atom([0,0,0],1.25)], {region});
    nearly(r.fraction,(1.25/3)**3);
    nearly(r.volume,4*Math.PI*3**3/(3*2**mask.length),1e-12);
    nearly(r.buriedVolume/r.volume,r.fraction,1e-12);
  }
});

test('analytic sphere intersection converges, and overlapping atoms are counted once', () => {
  const R=3, r=1.2, d=2.6;
  const exact = ((R+r-d)**2 * (d*d+2*d*(R+r)-3*(R-r)**2)) / (16*d*R**3);
  const one = atom([d,0,0],r);
  const refined = calculate([one], {step:.025});
  nearly(refined.fraction,exact,.00013);
  assert.deepEqual(calculate([one,one], {step:.025}).occupied,refined.occupied);
  assert.equal(calculate([atom([0,0,0],5)]).fraction,1);
  assert.equal(calculate([atom([9,0,0],1)]).fraction,0);
});

test('one occupied positive octant is normalized by each selected sector', () => {
  const ligand=[atom([1,1,1],.4)];
  const full=calculate(ligand).fraction;
  assert.ok(full>0);
  assert.equal(calculate(ligand,{region:'hemisphere'}).fraction,2*full);
  assert.equal(calculate(ligand,{region:'quarter'}).fraction,4*full);
  assert.equal(calculate(ligand,{region:'octant'}).fraction,8*full);
  assert.equal(calculate(ligand,{region:'hemisphere',angles:[180,0,0]}).fraction,0);
  assert.equal(calculate(ligand,{region:'quarter',angles:[0,0,180]}).fraction,0);
  assert.equal(calculate(ligand,{region:'octant',angles:[0,0,180]}).fraction,0);
  assert.equal(calculate(ligand,{angles:[14,-115,12]}).fraction,full);
});

test('rotating and translating the geometry with the local coordinate frame preserves quadrant occupancy', () => {
  const angles=[27,63,-14], basis=B.axes(angles), origin=[10,-5,7];
  const local=[atom([1,.4,.7],.9),atom([-.1,-1,2],.7)];
  const world=local.map(a=>({...a,position:origin.map((o,i)=>o+basis.reduce((s,v,j)=>s+v[i]*a.position[j],0))}));
  const reference=calculate(local,{region:'quarter'});
  assert.equal(calculate(world,{region:'quarter',angles},null,origin).occupied,reference.occupied);
});

test('periodic directions count every intersecting skew-cell image, including across the boundary', () => {
  const cell={vectors:[[2,0,0],[.7,2.4,0],[0,0,12]],pbc:[true,true,false]};
  const ligand=atom([1.9,2.15,0],.46);
  const explicit=[];
  for(let a=-5;a<=5;a++)for(let b=-5;b<=5;b++)explicit.push(atom([1.9+2*a+.7*b,2.15+2.4*b,0],.46));
  const opts={region:'octant',angles:[15,22,-31]};
  const expected=calculate(explicit,opts);
  const periodic=calculate([ligand],opts,cell);
  assert.equal(periodic.occupied,expected.occupied);
  assert.equal(periodic.contributors,expected.contributors);
  assert.equal(calculate([{...ligand,position:[201.9,2.15,0]}],opts,cell).occupied,expected.occupied);
  assert.equal(calculate([atom([0,0,11.98],.46)],opts,cell).fraction,0,'vacuum direction must stay nonperiodic');
});

test('hydrogen, scaled radii, and missing-radius checks are explicit', () => {
  const hydrogen=atom([0,0,0],1.2,'H');
  assert.equal(calculate([hydrogen]).fraction,0);
  nearly(calculate([hydrogen],{hydrogen:true,scale:1.17}).fraction,(1.2*1.17/3)**3);
  nearly(calculate([atom([0,0,0],undefined,'B')]).fraction,(1.92/3)**3);
  assert.throws(()=>calculate([atom([0,0,0],undefined,'Cu')]),/Cu/);
  assert.throws(()=>calculate([],{radius:3,step:.001}),/格子間隔/);
  assert.throws(()=>calculate([],{radius:25,step:.02}),/格子点/);
  assert.throws(()=>calculate([],{angles:[0,NaN,0]}),/回転角/);
});

test('all disjoint sectors sum to the full occupancy, volumes and grid', () => {
  const ligand=[atom([1,1,1],.4),atom([-1,-1,-1],.6),atom([-.1,.1,0],.35)];
  const whole=calculate(ligand);
  for (const [region,mask] of Object.entries(B.regions)) {
    const result=calculate(ligand,{region});
    assert.equal(result.sectors.length,2**mask.length);
    assert.equal(new Set(result.sectors.map(r=>r.signs.join(','))).size,result.sectors.length);
    assert.equal(result.sectors.reduce((s,r)=>s+r.occupied,0),whole.occupied);
    assert.equal(result.sectors.reduce((s,r)=>s+r.total,0),whole.total);
    nearly(result.sectors.reduce((s,r)=>s+r.buriedVolume,0),whole.buriedVolume,1e-12);
    nearly(result.sectors.reduce((s,r)=>s+r.volume,0),whole.volume,1e-12);
  }
  const isolated=calculate([atom([1,1,1],.4)],{region:'octant'});
  assert.equal(isolated.sectors.filter(s=>s.occupied>0).length,1);
  assert.deepEqual(isolated.sectors[0].signs,[1,1,1]);
  assert.deepEqual(isolated.sectors.at(-1).signs,[-1,-1,-1]);
});

test('quaternion turns stay continuous through both Euler poles and repeated turns', () => {
  const axis=[0,1,0];
  for(const sign of [1,-1]) {
    let q=B.quaternion([35,89*sign,-70]);
    const first=B.rotationAxes(q), delta=sign*Math.PI/180;
    for(let i=0;i<1080;i++) {
      q=B.turn(q,axis,delta);
      nearly(Math.hypot(...q),1,1e-12);
    }
    B.rotationAxes(q).flat().forEach((a,i)=>nearly(a,first.flat()[i],1e-12));
    const pole=B.quaternion([35,90*sign,-70]);
    B.rotationAxes(pole).flat().forEach((x,i)=>nearly(x,B.axes(B.euler(pole)).flat()[i],1e-12));
    const pre=B.rotationAxes(B.turn(pole,axis,-.001)).flat(),post=B.rotationAxes(B.turn(pole,axis,.001)).flat();
    pre.forEach((x,i)=>nearly(post[i],x,.0021));
  }
  const options={region:'octant',angles:[-24,89,57]}, sphere=atom([.7,1.1,1.2],.4);
  const e=calculate([sphere],options), q=calculate([sphere],{...options,orientation:B.quaternion(options.angles)});
  assert.deepEqual(q.sectors,e.sectors);
});

test('height map clips to probe, distinguishes gaps and zeros, and rotates independently of whole-sphere quadrature', () => {
  const at=(r,x,y)=>r.contour.values[y*r.contour.size+x];
  const empty=calculate([],{contour:true}), full=calculate([atom([0,0,0],5)],{contour:true});
  assert.ok(Number.isNaN(at(empty,40,40)));
  assert.equal(at(full,40,40),3);
  assert.ok(Number.isNaN(at(full,0,0)));
  const molecules=[atom([0,0,1],.5),atom([0,0,-2],.7)];
  const r=calculate(molecules,{contour:true});
  nearly(at(r,40,40),1.5,1e-6);
  assert.ok(Number.isNaN(at(r,48,48)));
  const inverted=calculate(molecules,{angles:[180,0,0],contour:true});
  nearly(at(inverted,40,40),2.7,1e-6);
  assert.equal(r.fraction,inverted.fraction);
  assert.equal(r.fraction,calculate(molecules).fraction);
  assert.equal(at(calculate([atom([0,0,-.5],.5)],{contour:true}),40,40),0);
});
