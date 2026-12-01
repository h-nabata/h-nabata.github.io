/* Cartesian insertion keeps every existing node, atom ID and endpoint. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id);
  const fingerprint=s=>JSON.stringify([s.atoms,s.bonds,s.metadata]);
  // Add only integer lattice translations; retain input Cartesian roundoff and
  // non-periodic components. A translated atom stays in the same image until
  // the next wrapped frame crosses a boundary.
  function unwrapImages(images,cell){
    const nearest=MV.Periodic.prepareMinimumImage(cell);
    const continuous=[images[0].map(point=>point.slice())];
    for(let k=1;k<images.length;k++){
      continuous.push(images[k].map((point,i)=>{
        const delta=point.map((x,j)=>x-continuous[k-1][i][j]);
        const {shift,distance}=nearest(delta);
        if(Math.hypot(...delta)<=distance+1e-12)return point.slice();
        const offset=MV.Periodic.cartesian(shift,cell);
        return point.map((x,j)=>x+offset[j]);
      }));
    }
    return continuous;
  }
  function refine(frames,from,to,each){
    if(!Array.isArray(frames)||frames.length<3||frames.length>100)throw Error('3〜100ノードの経路が必要です。');
    if(!Number.isInteger(from)||!Number.isInteger(to)||!Number.isInteger(each)||from<0||to>=frames.length||from>=to||each<1||frames.length+(to-from)*each>100)throw Error('区間と追加数を確認してください（始点 < 終点、合計100ノードまで）。');
    MV.Model.checkPathOrder(frames);
    const cell=frames[0].metadata.cell;
    const nearest=cell?.pbc.some(Boolean)?MV.Periodic.prepareMinimumImage(cell):null;
    for(const frame of frames){
      if(!MV.Periodic.sameCell(frame.metadata.cell,cell))throw Error('全ノードの原子順序・セルを一致させてください。');
      if(frame.atoms.some(a=>![a.x,a.y,a.z].every(Number.isFinite)))throw Error('不正な座標です。');
    }
    const out=[],nodeIds=new Set(frames.map(f=>f.metadata.pathNodeId));let insertionId=0;const identified=nodeIds.size===frames.length&&frames.every(f=>typeof f.metadata.pathNodeId==='string'&&f.metadata.pathNodeId);
    frames.forEach((frame,i)=>{
      out.push(MV.Periodic.snapshot(MV.Model.createState(frame)));
      if(i<from||i>=to)return;
      const next=frames[i+1];
      for(let k=1;k<=each;k++){
        const t=k/(each+1),s=MV.Model.createState(frame);
        s.atoms.forEach((a,j)=>{for(const axis of ['x','y','z'])a[axis]+=(next.atoms[j][axis]-a[axis])*t;});
        delete s.metadata.externalCalculation;delete s.metadata.afirCalculation;delete s.metadata.pathNodeId;
        if(identified){let id;do{id='manual-node-'+(++insertionId);}while(nodeIds.has(id));nodeIds.add(id);s.metadata.pathNodeId=id;}
        s.metadata.pathInsertion={between:[i+1,i+2],fraction:t};
        for(let a=0;a<s.atoms.length;a++)for(let b=a+1;b<s.atoms.length;b++){
          let delta=['x','y','z'].map(axis=>s.atoms[a][axis]-s.atoms[b][axis]);
          const distance=nearest?nearest(delta).distance:Math.hypot(...delta);
          if(distance<.1)throw Error('補間した構造に0.1 Å未満の原子衝突があります。区間または元の経路を調整してください。');
        }
        MV.Bonding.refreshInferredBonds(s);out.push(MV.Periodic.snapshot(s));
      }
    });return out;
  }
  let source=null,guard=null,pathMode='cineb',sourceSymmetry,sourceSettings;
  function count(){
    const from=Number($('refineFrom').value),to=Number($('refineTo').value),each=Number($('refineEach').value),n=source?.length||0;
    const valid=[from,to,each].every(Number.isInteger)&&from>=1&&to<=n&&from<to&&each>=1&&n+(to-from)*each<=100;
    $('refineMessage').textContent=valid?`${n} → ${n+(to-from)*each}ノード（${(to-from)*each}ノード追加）`:'区間と追加数を確認してください。合計100ノードまでです。';
    $('refineApply').disabled=$('refineNEB').disabled=!valid;
  }
  function open(frames=null,mode='cineb',pathSymmetry,settings){
    if(!['neb','cineb','lup'].includes(mode))throw Error('未対応の経路計算です。');pathMode=mode;
    if(MV.EngineUI.isBusy()||MV.AFIRUI?.isBusy?.())throw Error('実行中の計算を一時停止または終了してください。');
    if(/未適用|編集中/.test($('xyzEditStatus').textContent))throw Error('座標欄の未適用の編集を先に解決してください。');
    sourceSymmetry=pathSymmetry;
    sourceSettings=settings&&{mode:settings.mode,optimizer:settings.optimizer,maxMove:settings.maxMove,lup:settings.lup};
    source=frames||MV.EngineUI.frames(MV.App.getState(),'all');
    if(source.length<3)throw Error('先に3ノード以上の経路を読み込むか、経路計算の結果を取得してください。');
    guard=fingerprint(MV.App.getState());$('refineNEB').textContent=`補間して${MV.EngineUI.modeLabel(pathMode)}再開の設定へ`;
    $('refineSummary').textContent=`対象：${source.length}ノード · ${source[0].atoms.length}原子`;
    $('refineFrom').value=1;$('refineTo').value=source.length;$('refineEach').value=1;
    $('refineFrom').max=source.length-1;$('refineTo').max=source.length;count();$('refineDialog').showModal();
  }
  function apply(toNEB){
    try{
      if(MV.EngineUI.isBusy()||MV.AFIRUI?.isBusy?.())throw Error('計算中は経路を置き換えられません。');
      if(guard!==fingerprint(MV.App.getState())||/未適用|編集中/.test($('xyzEditStatus').textContent))throw Error('入力構造が変更されています。ノード追加を開き直してください。');
      const out=refine(source,Number($('refineFrom').value)-1,Number($('refineTo').value)-1,Number($('refineEach').value));
      const next=MV.Model.createState(out[0]);next.metadata.trajectory=out;next.metadata.frameIndex=0;next.viewSettings={...MV.App.getState().viewSettings};
      MV.Studio.stop();MV.EnergyProfile.reset();MV.App.change('insert path nodes',()=>next,true);$('dataReset').click();$('refineDialog').close();
      if(toNEB)MV.EngineUI.prepareNEB(pathMode,sourceSymmetry,sourceSettings);
      MV.App.setStatus(`${out.length}ノードへ補間しました。既存ノードと端点は保持しています。「戻す」で元の経路に戻せます。`);
    }catch(e){$('refineMessage').textContent=e.message;}
  }
  function init(){
    $('btnRefinePath').addEventListener('click',()=>{try{open();}catch(e){MV.App.setStatus(e.message,true);}});
    for(const id of ['refineFrom','refineTo','refineEach'])$(id).addEventListener('input',count);
    $('refineApply').addEventListener('click',()=>apply(false));$('refineNEB').addEventListener('click',()=>apply(true));
  }
  MV.PathRefinement={refine,unwrapImages,open,init};
})(window);
