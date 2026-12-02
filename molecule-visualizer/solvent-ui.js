(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id),app=()=>MV.App;
  let job=null, openVersion=0;
  const message=text=>{$('solventMessage').textContent=text;};
  const current=()=>app().getDisplayedState();
  const key=s=>JSON.stringify(MV.Periodic.snapshot(s));
  const fileLimit=1024*1024;
  function guard(){
    if(app().hasCoordinateDraft())throw Error('未適用の座標編集を適用するか、「現在の構造を再表示」で取り消してください。');
    if(MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy())throw Error('計算の完了または中止後に溶媒を配置してください。');
  }
  function finish(j,status){
    if(job!==j)return;
    clearTimeout(j.timeout);
    j.worker?.terminate();
    MV.Activity?.update(j,'溶媒分子の配置',status,'ブラウザ');
    job=null;$('solventRun').disabled=false;$('solventCancel').disabled=true;
  }
  function cancel(){
    if(!job)return;
    finish(job,'cancelled');message('配置を中止しました。構造は変更していません。');
  }
  function syncBox(){$('solventEdge').disabled=$('solventBox').value==='existing';}
  function open(){
    const s=app().freezeDisplayedStructure();
    $('solventBox').value=s.metadata.cell?'existing':'finite';
    $('solventSelection').disabled=!s.atoms.some(a=>app().getState().selectedAtomIds.has(a.id));
    syncBox();message('');openVersion++;$('solventDialog').showModal();
  }
  function useSelection(){
    try{
      const s=MV.FragmentClipboard.extract(current(),app().getState().selectedAtomIds);
      $('solventText').value=MV.IO.stateToMolV3000Text(s);message('選択原子を溶媒の入力欄にコピーしました。1分子分を指定してください。');
    }catch(error){message(error.message);}
  }
  function formKey(){return ['solventText','solventCount','solventSeed','solventGap','solventBox','solventEdge'].map(id=>$(id).value);}
  function run(){
    if(job)return;
    try{
      guard();
      const [text,count,seed,clearance,boxMode,edge]=formKey();
      if(!text.trim())throw Error('溶媒分子の座標を入力してください。');
      if(text.length>fileLimit)throw Error('溶媒の構造データは1 MiB以下にしてください。');
      if([count,seed,clearance,...(boxMode==='existing'?[]:[edge])].some(value=>!value.trim()))throw Error('分子数・シード・距離と、必要に応じて辺長を入力してください。');
      const options={count:Number(count),seed:Number(seed),clearance:Number(clearance),boxMode,edge:Number(edge)};
      const s=app().freezeDisplayedStructure();
      if(s.atoms.length>2000)throw Error('生成後は2,000原子以下にしてください。');
      const solute=MV.Periodic.snapshot(s);
      const j={s, key:JSON.stringify(solute), form:JSON.stringify(formKey())};
      job=j;$('solventRun').disabled=true;$('solventCancel').disabled=false;message('溶媒分子を配置しています…');
      MV.Activity?.update(j,'溶媒分子の配置','running','ブラウザ');
      try{
        const w=j.worker=new Worker('./solvent-worker.js?v=1');
        j.timeout=setTimeout(()=>{if(job===j){finish(j,'error');message('配置が30秒を超えました。分子数を減らすか、箱を広げてください。');}},30000);
        w.onerror=()=>{if(job===j){finish(j,'error');message('溶媒配置を実行できませんでした。');}};
        w.onmessage=e=>{
          if(job!==j)return;
          if(!$('solventDialog').open){finish(j,'cancelled');return;}
          if(e.data.error){finish(j,'error');message(e.data.error);return;}
          if(e.data.placed){message(`溶媒分子を配置しています… ${e.data.placed} / ${options.count}`);return;}
          try{
            guard();
            if(current()!==j.s||key(current())!==j.key||JSON.stringify(formKey())!==j.form)throw Error('配置中に入力や構造が変わったため、結果は適用していません。');
            const {state:built,droppedExtras}=e.data.result,next=MV.Model.createState(built);
            const base=app().getState();
            next.viewSettings={...base.viewSettings};
            next.selectedAtomIds=new Set(base.selectedAtomIds);
            next.selectedBondIds=new Set(base.selectedBondIds);
            MV.Model.sanitizeSelection(next);
            if(s.metadata.measurements){
              next.metadata.measurements=JSON.parse(JSON.stringify(s.metadata.measurements));
              next.metadata.measurements.items.forEach(item=>{item.bindings={};});
            }
            app().change('place solvent',()=>next,true);
            finish(j,'completed');$('solventDialog').close();
            app().setStatus(`溶媒を ${options.count} 分子配置しました。「戻す」で取り消せます。`+(droppedExtras?' 元構造の拡張XYZ追加列は引き継いでいません。':''));
          }catch(error){finish(j,'error');message(error.message);}
        };
        w.postMessage({solute,text,options});
      }catch(error){finish(j,'error');throw error;}
    }catch(error){message(error.message);}
  }
  document.addEventListener('DOMContentLoaded',()=>{
    $('btnSolvent').addEventListener('click',open);$('solventSelection').addEventListener('click',useSelection);
    $('solventBox').addEventListener('change',syncBox);$('solventRun').addEventListener('click',run);
    $('solventCancel').addEventListener('click',cancel);$('solventDialog').addEventListener('close',cancel);
    $('solventFile').addEventListener('change',async e=>{
      const file=e.target.files[0],version=openVersion;
      if(!file)return;
      e.target.value='';
      try{
        if(file.size>fileLimit)throw Error('溶媒ファイルは1 MiB以下にしてください。');
        const before=$('solventText').value,text=await file.text();
        if(version===openVersion&&$('solventDialog').open&&before===$('solventText').value)$('solventText').value=text;
      }catch(error){if(version===openVersion&&$('solventDialog').open)message(error.message);}
    });
  });
})(window);
