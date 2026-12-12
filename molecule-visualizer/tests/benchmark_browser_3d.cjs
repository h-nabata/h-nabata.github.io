// Start scripts/preview.py, then pass the baseline's molecule-visualizer directory.
// With --rdkit, also report the residual drop under RDKit MMFF94s minimization.
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const url=process.env.DRAWING_TEST_URL||'http://127.0.0.1:8765/molecule-visualizer/';

function measureStrain(rows){
  const program=`
import json, math, sys
from rdkit import Chem, rdBase
from rdkit.Chem import AllChem, rdMolTransforms
reference = Chem.MolFromMolFile(sys.argv[1], removeHs=True)
drops, bond_errors = [], []
for row in json.load(sys.stdin):
    mol = Chem.MolFromMolBlock(row['mol'], removeHs=False)
    if row['name'] == 'aspirin':
        heavy = Chem.RemoveHs(mol)
        match = reference.GetSubstructMatch(heavy)
        if len(match) != reference.GetNumAtoms():
            raise RuntimeError('Aspirin connectivity changed')
        differences = []
        for bond in heavy.GetBonds():
            i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
            differences.append(rdMolTransforms.GetBondLength(heavy.GetConformer(), i, j) -
                               rdMolTransforms.GetBondLength(reference.GetConformer(), match[i], match[j]))
        bond_errors.append(math.sqrt(sum(d*d for d in differences) / len(differences)))
    else:
        bond_errors.append(None)
    props = AllChem.MMFFGetMoleculeProperties(mol, mmffVariant='MMFF94s')
    ff = AllChem.MMFFGetMoleculeForceField(mol, props)
    initial = ff.CalcEnergy()
    if ff.Minimize(maxIts=300):
        raise RuntimeError('Reference minimization failed for ' + row['name'])
    drops.append(initial - ff.CalcEnergy())
print(json.dumps([rdBase.rdkitVersion, drops, bond_errors]))
`;
  const reference=path.join(__dirname,'../examples/database/pubchem-2244.sdf');
  const [version,drops,bondErrors]=JSON.parse(execFileSync(process.env.PYTHON||'python',['-c',program,reference],{input:JSON.stringify(rows)}));
  console.log('RDKit MMFF94s',version);
  rows.forEach((row,i)=>{row.drop=drops[i];row.bondError=bondErrors[i];});
}

async function main(){
  if(!process.argv[2])throw Error('Pass the baseline molecule-visualizer directory as the first argument.');
  const legacy=fs.readFileSync(path.join(process.argv[2],'chem-worker.js'),'utf8');
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    await page.route('**/chem-worker-baseline.js',r=>r.fulfill({contentType:'application/javascript',body:legacy}));
    await page.goto(url);
    await page.evaluate(()=>document.querySelector('#btnKetcher').click());
    const inputs=await page.evaluate(async()=>{
      const {DrawingEditors,DrawingTransfer}=MoleculeVisualizer;
      const editor=await DrawingEditors.get('ketcher'),inputs=[];
      for(const [name,smiles] of [['ethanol','CCO'],['octane','CCCCCCCC'],
          ['adamantane','C1C2CC3CC1CC(C2)C3'],['aspirin','CC(=O)Oc1ccccc1C(=O)O']]){
        await editor.load(smiles,'smiles');
        const drawing=await DrawingTransfer.checkedMolecule(editor,await editor.inspect());
        inputs.push({name,data:DrawingTransfer.molFor3D(drawing)});
      }
      return inputs;
    });
    const rows=[];
    for(let round=0;round<=3;round++)for(const input of (round?inputs:inputs.slice(0,1))){
      for(const mode of round%2?['baseline','current']:['current','baseline']){
        const row=await page.evaluate(async({name,data,mode})=>{
          const started=performance.now(),old=mode==='baseline';
          const worker=old?new Worker('./chem-worker-baseline.js'):window.generationWorker||=new Worker('./chem-worker.js');
          const output=await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('Worker timed out')),120000);
            worker.onmessage=event=>{clearTimeout(timer);resolve(event.data);};
            worker.onerror=event=>{clearTimeout(timer);reject(Error(event.message));};
            worker.postMessage({data,input:'mol',output:'mol',generate:true});
          });
          const ms=performance.now()-started;
          if(old)worker.terminate();
          if(output.error)throw Error(output.error);
          const {IO,DrawingTransfer}=MoleculeVisualizer;
          DrawingTransfer.keep3DMetadata(IO.parseMolToState(data),IO.parseMolToState(output.result));
          return {name,mode,ms,mol:output.result,field:old?'UFF':output.stats.forceField};
        },{...input,mode});
        if(round)rows.push(row);
        else console.log('First invocation (ms)',mode,row.ms);
      }
    }
    if(process.argv.includes('--rdkit'))measureStrain(rows);
    console.log('Chromium',browser.version(),'median of 3 calls per molecule, result cache bypassed');
    for(const {name} of inputs)for(const mode of ['baseline','current']){
      const results=rows.filter(r=>r.name===name&&r.mode===mode);
      const median=key=>results.map(r=>r[key]).sort((a,b)=>a-b)[1];
      console.log(name,mode,results[0].field,median('ms').toFixed(1),'ms',
        median('drop')===undefined?'':median('drop').toFixed(5)+' kcal/mol',
        median('bondError')==null?'':median('bondError').toFixed(5)+' Å (heavy bond RMS)');
    }
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
