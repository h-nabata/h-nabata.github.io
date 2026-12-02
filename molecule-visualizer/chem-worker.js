/* Dedicated worker: expensive conformer generation must never block editing. */
'use strict';
self.onmessage=async function(event){
  let mol,conv,gen;
  try{
    const {data,input,output,generate,identify}=event.data;
    if(generate&&input==='smi'&&typeof data==='string'&&/[\r\n]/.test(data.trim())){
      throw Error('3D生成にはSMILESを1行だけ入力してください。');
    }
    if(identify&&(!Array.isArray(data)||!data.length||data.length>200||input!=='mol'||output!=='can'||generate||data.some(block=>typeof block!=='string'))){
      throw Error('比較するMOL構造を1件以上200件以下で指定してください。');
    }
    importScripts('./vendor/openbabel/openbabel.js');
    const resource=async name=>{const r=await fetch(new URL('./vendor/openbabel/'+name,self.location.href));if(!r.ok)throw Error('化学エンジンのデータを取得できません: '+r.status);return r.arrayBuffer();};
    const [packageData,wasmBinary]=await Promise.all([resource('openbabel.data'),resource('openbabel.wasm')]);
    const {module:Module}=await new Promise((resolve,reject)=>{
      // This pinned wrapper supplies its own onRuntimeInitialized and locateFile.
      // Use its documented initialization hook and preload both binary resources.
      self.__$openBabelInitialized$__=event=>resolve(event);
      OpenBabelModule({wasmBinary:new Uint8Array(wasmBinary),getPreloadedPackage:()=>packageData,onAbort:reason=>reject(Error(String(reason))),print:()=>{},printErr:()=>{}});
    });
    conv=new Module.ObConversionWrapper();
    const outputOptions=Module.ObConversion_Option_type.OUTOPTIONS;
    if(identify){
      if(!conv.setInFormat('','mol')||!conv.setOutFormat('','can'))throw Error('分子の比較に必要な形式を初期化できません。');
      conv.addOption('a',outputOptions,'');
      conv.addOption('n',outputOptions,'');
      const result=data.map(block=>{
        const molecule=new Module.OBMol();
        try{
          if(!conv.readString(molecule,block)||!molecule.NumAtoms())throw Error('比較するMOL構造を読み取れませんでした。');
          const canonical=conv.writeString(molecule,false).trim();
          if(!canonical)throw Error('比較する分子を正規化できませんでした。');
          return canonical;
        }finally{molecule.delete();}
      });
      self.postMessage({result});
      return;
    }
    mol=new Module.OBMol();
    if(!conv.setInFormat('',input)||!conv.readString(mol,data)||!mol.NumAtoms())throw Error('構造を読み取れませんでした。');
    if(generate){
      if(mol.IsReaction())throw Error('反応式からは、3Dにする分子を単独のSMILESとして入力してください。');
      if(mol.NumAtoms()>200)throw Error('3D生成は200原子までです。');
      // The input specifies the intended protonation and formal charges.
      mol.SetCorrectedForPH(true);
      mol.SetAutomaticFormalCharge(false);
      gen=new Module.OB3DGenWrapper();
      if(gen.generate3DStructure(mol,'UFF')<0)throw Error('UFFで3D座標を生成できません。この元素・結合・価数の組合せに未対応の可能性があります。');
    }
    if(!conv.setOutFormat('',output))throw Error('未対応の出力形式です。');
    // The pinned Open Babel MOL V2000 writer stores atom classes only with this option.
    if(generate&&output==='mol')conv.addOption('a',outputOptions,'');
    const result=conv.writeString(mol,false);if(!result.trim())throw Error('変換結果が空です。');self.postMessage({result});
  }catch(error){self.postMessage({error:error.message||String(error)});}finally{gen?.delete();mol?.delete();conv?.delete();}
};
