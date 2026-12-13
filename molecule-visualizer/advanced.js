/* Camera controls, sample library and cancellable coordinate-only relaxation. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id),app=()=>MV.App;
  const samples=[
    ['indene','インデン','c1ccc2c(c1)CC=C2',9,8],
    ['fluorene','フルオレン','c1ccc2c(c1)Cc1ccccc1-2',13,10],
    ['norbornene','ノルボルネン','C1=CC2CCC1C2',7,10],
    ['adamantane','アダマンタン','C1C2CC3CC1CC(C2)C3',10,16],
    ['cubane','キュバン','C12C3C4C1C5C2C3C45',8,8],
    ['anthracene','アントラセン','c1ccc2cc3ccccc3cc2c1',14,10],
    ['biphenyl','ビフェニル','c1ccccc1-c2ccccc2',12,10],
    ['caffeine','カフェイン','Cn1c(=O)c2c(ncn2C)n(C)c1=O',8,10],
    ['aspirin','アスピリン','CC(=O)Oc1ccccc1C(=O)O',9,8],
    ['crown','18-クラウン-6','C1COCCOCCOCCOCCOCCO1',12,24]
  ];
  let job=null;const cache=new Map();
  // Includes topology and chemical metadata, excludes camera and selection.
  const fingerprint=s=>JSON.stringify([s.atoms,s.bonds,s.metadata]);
  function busy(value){$('btnRelax').disabled=value;$('loadComplexSample').disabled=value;$('cancelAdvanced').disabled=!value;}
  function finish(j,status,detail='ブラウザ'){if(job!==j)return;MV.Activity?.update(j,j.label,status,detail);clearTimeout(j.timeout);j.worker?.terminate();job=null;busy(false);}
  function cancel(){if(!job)return;const j=job;finish(j,'cancelled');app().setStatus('処理を中止しました。構造は変更していません。');}
  function start(label,message){if(job)return null;const j={label,fingerprint:fingerprint(app().getState())};job=j;busy(true);MV.Activity?.update(j,label,'running','ブラウザ');app().setStatus(message);j.timeout=setTimeout(()=>{if(job===j){finish(j,'error','時間上限');app().setStatus('処理が時間制限を超えました。構造は変更していません。');}},120000);return j;}
  function unchanged(j){if(job!==j)return false;if(fingerprint(app().getState())!==j.fingerprint){finish(j,'interrupted','入力が変更されました');app().setStatus('処理中に構造が変更されたため、結果は適用しませんでした。');return false;}return true;}
  function relax(){
    let s;
    try{
      if(app().hasCoordinateDraft())throw Error('編集中の座標を適用するか、「現在の構造を再表示」で戻してから構造を整えてください。');
      app().useDisplayedStructure();
      MV.ConstraintUI.flush();
      s=app().getState();
      if(!s.atoms.length||s.atoms.length>500)throw Error('構造緩和は1〜500原子に対応しています。');
      if(s.metadata.groupConstraints?.enabled)throw Error('重心拘束付きの緩和は「原子団の重心」から「この拘束で最適化を設定」を使用してください。');
      MV.Constraints.indices(s);
      const config=MV.Optimization.config(s);
      if(config.rigidGroups.some(row=>row.enabled!==false)||
         (config.internalEnabled&&config.coordinates.some(row=>row.enabled!==false))||
         ($('internalConstraintsEnabled').checked&&$('internalConstraintRows').querySelector('[data-field="enabled"]:checked')))
        throw Error('剛体・内部座標の拘束を使用する場合は、外部エンジンで最適化してください。');
    }catch(e){app().setStatus(e.message,true);return;}
    const j=start('構造を整える','結合距離・角度・近接反発を調整しています…');if(!j)return;
    try{
      const fixedText=$('constraintAtoms').value;
      j.worker=new Worker('./relax-worker.js?v=relax-20261212');
      j.worker.onmessage=e=>{
        if(job!==j)return;
        if(e.data.error){finish(j,'error');app().setStatus(e.data.error);return;}
        if(!unchanged(j))return;
        if(app().hasCoordinateDraft()||fixedText!==$('constraintAtoms').value){
          finish(j,'interrupted','入力が変更されました');
          app().setStatus('処理中に座標または固定対象が編集されたため、結果は適用しませんでした。');
          return;
        }
        const r=e.data.result;
        if(!r?.coordinates||r.coordinates.length!==s.atoms.length||r.coordinates.some(p=>p.length!==3||!p.every(Number.isFinite))){finish(j,'error');app().setStatus('緩和結果の座標が不正です。');return;}
        try {
          const reason={converged:'収束',maxSteps:'未収束・ステップ上限',timeLimit:'未収束・時間上限',stalled:'未収束・ひずみが減少せず'}[r.reason];
          const fixed=[r.fixedCount&&`固定 ${r.fixedCount}原子`,r.directionalCount&&`方向固定 ${r.directionalCount}原子`].filter(Boolean);
          if(r.steps)app().change('light relaxation',next=>{next.atoms.forEach((a,i)=>{[a.x,a.y,a.z]=r.coordinates[i];});});
          MV.ResultLibrary?.captureRelaxation(s,r);
          finish(j,r.reason==='converged'?'completed':'unconverged',reason);
          const result=[reason,...fixed,`${r.steps}ステップ`,`幾何ひずみ ${r.initial.toFixed(2)} → ${r.final.toFixed(2)}（任意単位）`,`可動成分の最大勾配 ${r.maxGradient.toExponential(2)}`];
          app().setStatus((r.steps?'構造を整えました。':'構造は変更していません。')+result.join('、')+'。'+(r.steps?'「戻す」で復元できます。':''));
        } catch(error) { finish(j,'error');app().setStatus(error.message); }
      };
      j.worker.onerror=()=>{if(job===j){finish(j,'error');app().setStatus('構造緩和を実行できませんでした。');}};
      // postMessage copies the active structure. A trajectory may contain hundreds of unrelated frames.
      const {cell,constraints,optimization}=s.metadata;
      j.worker.postMessage({atoms:s.atoms,bonds:s.bonds,metadata:{cell,constraints,optimization}});
    }catch(e){finish(j,'error');app().setStatus(e.message);}
  }
  function loadSample(){
    const sample=samples.find(s=>s[0]===$('complexSample').value);if(!sample)return;
    const [id,name,smiles]=sample,j=start(name+'の3D構造生成',name+'：水素付き3D座標を生成しています…');if(!j)return;
    const apply=text=>{
      if(!unchanged(j))return;
      try{
        const next=MV.IO.parseMolToState(text);
        if(next.atoms.filter(a=>a.element==='C').length!==sample[3]||next.atoms.filter(a=>a.element==='H').length!==sample[4])throw Error('サンプルの組成を検証できませんでした。');
        next.metadata.title=name;next.metadata.sourceSmiles=smiles;cache.set(id,text);
        app().change('complex sample',current=>{next.viewSettings=current.viewSettings;return next;},true);
        finish(j,'completed');app().setStatus(`${name}（${next.atoms.length}原子）を読み込みました。「戻す」で以前の構造に戻れます。`);
        $('viewer').scrollIntoView({block:'center'});
      }catch(e){finish(j,'error');app().setStatus(e.message);}
    };
    if(cache.has(id)){apply(cache.get(id));return;}
    try{j.worker=new Worker('./chem-worker.js?v=conformer-20261212');j.worker.onmessage=e=>{if(job!==j)return;if(e.data.error){finish(j,'error');app().setStatus(e.data.error);}else apply(e.data.result);};j.worker.onerror=()=>{if(job===j){finish(j,'error');app().setStatus('サンプルを生成できませんでした。');}};j.worker.postMessage({data:smiles,input:'smi',output:'mol',generate:true});}catch(e){finish(j,'error');app().setStatus(e.message);}
  }
  function sync(){const view=app().getState().viewSettings;$('projectionMode').value=view.projection||'orthographic';$('cameraFov').value=view.fov||45;$('cameraFov').disabled=view.projection!=='perspective';$('cameraFovValue').textContent=($('cameraFov').value)+'°';}
  function init(){
    for(const [id,name] of samples){const option=document.createElement('option');option.value=id;option.textContent=name;$('complexSample').appendChild(option);}
    $('loadComplexSample').addEventListener('click',loadSample);$('btnRelax').addEventListener('click',relax);$('cancelAdvanced').addEventListener('click',cancel);
    function camera(){
      app().setViewSettings({projection:$('projectionMode').value,fov:Number($('cameraFov').value)});
      sync();
    }
    $('projectionMode').addEventListener('change',camera);$('cameraFov').addEventListener('input',camera);
    const render=app().renderer().renderState;app().renderer().renderState=function(...args){const r=render.apply(this,args);sync();return r;};sync();
  }
  MV.Advanced={init,samples,relax,cancel};
})(window);
