/* Reuse one Open Babel runtime, with fresh OBMol and conversion settings per request. */
'use strict';
importScripts('./conformer-check.js?v=conformer-20261212');
let runtime,queue=Promise.resolve();

async function initialize(){
  const resource=async name=>{
    const response=await fetch(new URL('./vendor/openbabel/'+name,self.location.href));
    if(!response.ok)throw Error('化学エンジンのデータを取得できません: '+response.status);
    return response.arrayBuffer();
  };
  const binaries=Promise.all([resource('openbabel.data'),resource('openbabel.wasm')]);
  importScripts('./vendor/openbabel/openbabel.js');
  const [packageData,wasmBinary]=await binaries;
  // The module itself is a thenable. Resolve the wrapper's event, not the module.
  return new Promise((resolve,reject)=>{
    self.__$openBabelInitialized$__=event=>resolve(event);
    OpenBabelModule({wasmBinary:new Uint8Array(wasmBinary),getPreloadedPackage:()=>packageData,
      onAbort:reason=>{runtime=null;reject(Error(String(reason)));},print:()=>{},printErr:()=>{}});
  });
}

function graph(mol){
  // Atoms and bonds are borrowed from the molecule and must not be deleted.
  const atoms=Array.from({length:mol.NumAtoms()},(_,i)=>{
    const a=mol.GetAtom(i+1);
    return {number:a.GetAtomicNum(),charge:a.GetFormalCharge(),isotope:a.GetIsotope(),
      spin:a.GetSpinMultiplicity(),hydrogens:a.GetImplicitHCount()};
  });
  const bonds=Array.from({length:mol.NumBonds()},(_,i)=>{
    const b=mol.GetBond(i);
    return {i:b.GetBeginAtomIdx()-1,j:b.GetEndAtomIdx()-1,order:b.GetBondOrder(),aromatic:b.IsAromatic()};
  });
  return {atoms,bonds};
}

function coordinates(mol){
  return Array.from({length:mol.NumAtoms()},(_,i)=>{
    const atom=mol.GetAtom(i+1);return [atom.GetX(),atom.GetY(),atom.GetZ()];
  });
}

function generate3D(Module,mol,source,attempts){
  // Open Babel 3.1.0 only copies the fully built candidate back to the
  // caller after its stereo check. "fast" and "fastest" bypass that copy.
  mol.SetCorrectedForPH(true);
  mol.SetAutomaticFormalCharge(false);
  // OBForceField is a plugin singleton. Its native IsSetupNeeded compares
  // atom counts and degrees, but not all charges or bond endpoints. Invalidate
  // previous setups so a second isomer cannot inherit the first one's terms.
  const empty=new Module.OBMol();
  try{
    for(const name of ['MMFF94','UFF']){
      const field=Module.OBForceField.FindForceField(name);
      if(field?.IsSetupNeeded(empty))field.Setup(empty);
    }
  }finally{empty.delete();}
  const generator=Module.OBOp.FindType('gen3D');
  if(!generator?.Do(mol,attempts===1?'med':'slow')||mol.GetDimension()!==3)
    throw Error('指定された立体化学と結合を保つ3D構造を生成できませんでした。');
  const generated=graph(mol);
  ConformerCheck.checkGraph(source,generated);
  const before=coordinates(mol),shape=ConformerCheck.inspect(generated,before);
  // These plugins belong to the runtime. Use the same setup order as gen3D.
  let forceField='MMFF94',ff=Module.OBForceField.FindForceField(forceField);
  if(!ff?.Setup(mol)){
    forceField='UFF';ff=Module.OBForceField.FindForceField(forceField);
    if(!ff?.Setup(mol))throw Error('この分子にMMFF94またはUFFを設定できませんでした。');
  }
  const stats={attempts,forceField,refined:false,fragments:shape.fragments};
  if(!mol.NumBonds())return stats;
  ff.EnableCutOff(false);
  const energy=ff.Energy(false);
  if(!Number.isFinite(energy))throw Error('生成した構造の力場エネルギーを評価できませんでした。');
  const analyticalGradient=2; // OBFF_ANALYTICAL_GRADIENT in Open Babel 3.1.0
  ff.ConjugateGradients(80,1e-6,analyticalGradient);
  const next=ff.Energy(false);
  if(Number.isFinite(next)&&next<energy&&ff.GetCoordinates(mol)){
    // Preserve the stereochemistry already checked by gen3D. A later
    // refinement is optional and may never replace a good structure with a bad one.
    try{stats.refined=ConformerCheck.inspect(generated,coordinates(mol)).orientation===shape.orientation;}
    catch(_){stats.refined=false;}
    if(!stats.refined)before.forEach((p,i)=>mol.GetAtom(i+1).SetVector(...p));
  }
  return stats;
}

async function convert({data,input,output,generate,identify,warmup}){
  if(generate&&input==='smi'&&typeof data==='string'&&/[\r\n]/.test(data.trim()))
    throw Error('3D生成にはSMILESを1行だけ入力してください。');
  if(identify&&(!Array.isArray(data)||!data.length||data.length>200||input!=='mol'||output!=='can'||generate||data.some(block=>typeof block!=='string')))
    throw Error('比較するMOL構造を1件以上200件以下で指定してください。');
  const {module:Module}=await (runtime??=initialize().catch(error=>{runtime=null;throw error;}));
  if(warmup)return {result:true};
  const conv=new Module.ObConversionWrapper();
  try{
    if(!conv.setInFormat('',input)||!conv.setOutFormat('',output))throw Error('未対応の入出力形式です。');
    const options=Module.ObConversion_Option_type.OUTOPTIONS;
    if(identify||(generate&&output==='mol'))conv.addOption('a',options,'');
    if(identify)conv.addOption('n',options,'');
    function process(block,attempts=1){
      const mol=new Module.OBMol();
      try{
        if(!conv.readString(mol,block)||!mol.NumAtoms())throw Error('構造を読み取れませんでした。');
        let stats;
        if(generate){
          if(mol.IsReaction())throw Error('反応式からは、3Dにする分子を単独のSMILESとして入力してください。');
          if(mol.NumAtoms()>200)throw Error('3D生成は200原子までです。');
          const source=graph(mol);
          ConformerCheck.checkInput(source);
          try{stats=generate3D(Module,mol,source,attempts);}
          catch(error){
            // Never use a partly modified molecule for a second build.
            if(attempts===1&&error instanceof Error&&!(error instanceof WebAssembly.RuntimeError))
              return process(block,2);
            throw error;
          }
        }
        const result=conv.writeString(mol,false);
        if(!result.trim())throw Error('変換結果が空です。');
        return {result,stats};
      }finally{mol.delete();}
    }
    return identify?{result:data.map(block=>process(block).result.trim())}:process(data);
  }finally{conv.delete();}
}

self.onmessage=({data})=>{
  // Serialize warmup, identification and generation even while WASM is still loading.
  queue=queue.then(async()=>{
    try{self.postMessage({id:data.id,...await convert(data)});}
    catch(error){
      if(error instanceof WebAssembly.RuntimeError)runtime=null;
      self.postMessage({id:data.id,error:error.message||String(error)});
    }
  });
};
