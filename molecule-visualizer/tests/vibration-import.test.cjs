const test=require('node:test'), assert=require('node:assert/strict');
const vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const context={window:{}};
vm.createContext(context);
for(const file of ['model','bonding','geometry','io','molfile','periodic','constraints','vibration-import','vibration-ui']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file+'.js'),'utf8'),context,{filename:file+'.js'});
}
const {VibrationImport,VibrationUI}=context.window.MoleculeVisualizer;
const plain=value=>JSON.parse(JSON.stringify(value));
const parse=(text,filename='molecule.log')=>VibrationImport.parse(text,filename);

function orientation(label,rows){
  return ` ${label} orientation:\n ------------------\n Center Atomic Atomic Coordinates (Angstroms)\n Number Number Type X Y Z\n ------------------\n`
    +rows.map(([z,...position],i)=>` ${i+1} ${z} 0 ${position.join(' ')}\n`).join('')+' ------------------\n';
}
const coordinates=[[8,0,0,0],[1,0,.75,.59],[1,0,-.75,.59]];
const gaussian=`Harmonic frequencies (cm**-1), IR intensities (KM/Mole)\n 1 2 3\n A1 A1 B2\n`
  +` Frequencies -- -1595.0 3657.0 3756.0\n IR Inten -- 16.5 0.0 44.0\n Atom AN X Y Z X Y Z X Y Z\n`
  +` 1 8 0 0 .1 0 0 -.1 0 .1 0\n 2 1 0 .3 -.5 0 .2 .5 0 -.7 .4\n 3 1 0 -.3 -.5 0 -.2 .5 0 -.7 -.4\n`;

test('Gaussian modes bind to the preceding geometry and preserve signed frequencies, atom order, and IR intensities',()=>{
  const source=' Charge = -1 Multiplicity = 2\n'+orientation('Input',coordinates.map(([z,x,y,w])=>[z,x+7,y,w]))+
    orientation('Standard',coordinates)+gaussian+orientation('Standard',coordinates.map(([z,x,y,w])=>[z,x+9,y,w]));
  const {state,vibrations:v}=parse(source);
  assert.deepEqual(plain(v.symbols),['O','H','H']);
  assert.deepEqual(plain(v.positions),coordinates.map(row=>row.slice(1)));
  assert.deepEqual(plain(v.frequenciesCM),[1595,3657,3756]);
  assert.deepEqual(plain(v.imaginary),[true,false,false]);
  assert.deepEqual(plain(v.irIntensitiesKMmol),[16.5,0,44]);
  assert.deepEqual(plain(v.modes[2][1]),[0,-.7,.4]);
  assert.equal(v.quantaMEV[1],3657*.1239841984332);
  assert.equal(state.metadata.totalCharge,-1);
  assert.equal(state.metadata.multiplicity,2);
  assert.equal(VibrationUI.validate(v,v.symbols,v.positions),v);
  assert.equal(parse(orientation('Standard',coordinates)),null);
  assert.throws(()=>parse(source.replace(' 3 1 0 -.3',' 3 8 0 -.3')),/原子順/);
  assert.throws(()=>parse(source.replace('IR Inten -- 16.5 0.0 44.0','IR Inten -- 16.5 44.0')),/IR強度/);
});

test('Gaussian selects the latest complete analysis, prefers matched high-precision displacements, and rejects a truncated latest analysis',()=>{
  const diatomic=orientation('Standard',[[1,0,0,-.37],[1,0,0,.37]]);
  const high=' Harmonic frequencies (cm**-1)\n Frequencies --- 4401.0\n IR Intensities --- 0.0\n Coord Atom Element:\n'
    +' 1 1 1 0\n 2 1 1 0\n 3 1 1 -.707106\n 1 2 1 0\n 2 2 1 0\n 3 2 1 .707106\n';
  const low=' Harmonic frequencies (cm**-1)\n Frequencies -- 4401.0\n IR Inten -- 0.0\n Atom AN X Y Z\n 1 1 0 0 -.71\n 2 1 0 0 .71\n';
  const v=parse(orientation('Standard',coordinates)+gaussian+'Link1: Proceeding to internal job step number 2\n'+diatomic+high+low).vibrations;
  assert.deepEqual(plain(v.frequenciesCM),[4401]);
  assert.deepEqual(plain(v.modes),[[[0,0,-.707106],[0,0,.707106]]]);
  assert.throws(()=>parse(diatomic+high+low.replace(' 2 1 0 0 .71\n','')),/原子順/);
});

function syntheticHess(includeIR=true){
  const signed=[0,0,0,0,0,0,-1600.123,3500.967,3700.124];
  const modes=Array.from({length:9},()=>Array(9).fill(0));
  modes[6]=[0,0,.1,0,.3,-.5,0,-.3,-.5];
  modes[7]=[0,0,-.1,0,.2,.5,0,-.2,.5];
  modes[8]=[0,.1,0,0,-.7,.4,0,-.7,-.4];
  let text='$orca_hessian_file\n$vibrational_frequencies\n9\n'+signed.map((v,i)=>i+' '+v).join('\n')+
    '\n$normal_modes\n9 9\n';
  for(const columns of [[0,1,2,3,4],[5,6,7,8]]){
    text+=columns.join(' ')+'\n';
    for(let i=0;i<9;i++)text+=[i,...columns.map(j=>modes[j][i])].join(' ')+'\n';
  }
  text+='$atoms\n3\nO 16 0 0 0\nH 1 0 1.42 1.11\nH 1 0 -1.42 1.11\n';
  if(includeIR)text+='$ir_spectrum\n9\n'+signed.map((freq,i)=>
    [Math.max(0,freq).toFixed(2),0,i===7?3.2:i===8?42.5:0,0,0,0].join(' ')).join('\n')+'\n';
  return text+'$end\n';
}

test('ORCA Hessian files preserve mode columns, Bohr coordinates, negative modes, and integrated km/mol intensities',()=>{
  const {vibrations:v,state}=parse(syntheticHess(),'water.hess');
  assert.deepEqual(plain(v.modeNumbers),[6,7,8]);
  assert.deepEqual(plain(v.positions[1]),[0,1.42*.529177210903,1.11*.529177210903]);
  assert.deepEqual(plain(v.frequenciesCM),[1600.123,3500.967,3700.124]);
  assert.deepEqual(plain(v.imaginary),[true,false,false]);
  assert.deepEqual(plain(v.irIntensitiesKMmol),[null,3.2,42.5]);
  assert.deepEqual(plain(v.modes[2][2]),[0,-.7,-.4]);
  assert.deepEqual(plain(state.metadata.vibrationMassesAMU),[16,1,1]);
  assert.equal(parse(syntheticHess(false),'water.hess').vibrations.irIntensitiesKMmol,undefined);
  assert.throws(()=>parse(syntheticHess().replace('3500.97 0 3.2','2500.97 0 3.2'),'water.hess'),/IR強度表/);
  assert.throws(()=>parse(syntheticHess().replace('5 6 7 8\n','5 5 7 8\n'),'water.hess'),/重複列/);
});

test('standalone vibration JSON keeps the structure and rejects mismatched native result geometry',()=>{
  const v=plain(parse(orientation('Standard',coordinates)+gaussian).vibrations);
  const imported=parse(JSON.stringify(v),'water.vib.json');
  assert.deepEqual(plain(imported.vibrations),v);
  const wrong={result:{vibrations:v,symbols:v.symbols,images:[v.positions.map(point=>point.map(x=>x+1))]}};
  assert.throws(()=>parse(JSON.stringify(wrong),'molecule-engine-result.json'),/構造・単位/);
  assert.equal(parse('{"format":"molecule-studio","version":1}','project.json'),null);
});

test('native Γ JSON retains cell and fixed layers without treating their displacements as transferable modes',()=>{
  const cell={vectors:[[4,0,0],[1,4,0],[0,0,9]],pbc:[true,true,false]};
  const v={
    schema:'molecule-vibrations/1',status:'completed',spectrum:'gamma',
    symbols:['He','He'],positions:[[0,0,0],[1,0,0]],
    activeAtoms:[1],projectedTranslations:0,frequenciesCM:[25,60,80],imaginary:[false,true,false],
    quantaMEV:[25,60,80].map(f=>f*.1239841984332),settings:{imaginaryThreshold:20},significantImaginaryCount:1,
    modes:[[[0,0,0],[1,0,0]],[[0,0,0],[0,1,0]],[[0,0,0],[0,0,1]]],
    units:{frequency:'cm^-1',quantum:'meV'}
  };
  const native={input:{cell,charge:0,multiplicity:1,fixedAtoms:[0]},
    result:{cell,symbols:v.symbols,images:[v.positions],vibrations:v}};
  const imported=parse(JSON.stringify(native),'molecule-engine-result.json');
  assert.deepEqual(plain(imported.state.metadata.cell),cell);
  assert.equal(imported.state.metadata.constraints.fixedAtomIds[0],imported.state.atoms[0].id);
  assert.throws(()=>parse(JSON.stringify(v),'slab.vib.json'),/周期セル/);
  v.modes[0][0][0]=.1;
  assert.throws(()=>parse(JSON.stringify(native),'molecule-engine-result.json'),/固定原子/);
});
