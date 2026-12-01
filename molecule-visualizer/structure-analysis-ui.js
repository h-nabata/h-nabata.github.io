/* Geometry inspection is a preview; only explicit apply changes the workspace. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id),positions=f=>f.atoms.map(a=>[a.x,a.y,a.z]);
  const MAX_CLUSTER_ATOMS=500;
  const pair=[{frame:null,revision:0},{frame:null,revision:0}];
  const slotNames=['Reference','Mobile'];
  const pairMode=()=>$('analysisSource').value==='pair';
  let latest=null,source=null,analysis=null,preview=null,initialized=false,worker=null;
  let previousKind='frames';
  function message(text){$('analysisMessage').textContent=text;}
  function keyFromMetadata(frame){const m=frame.metadata||{},c=m.externalCalculation;return c?.comparisonConditionKey||'unknown:'+JSON.stringify({charge:m.totalCharge??null,multiplicity:m.multiplicity??null});}
  const indices=s=>Array.from({length:s.count},(_,i)=>i);
  const isPeriodic=f=>Boolean(f.metadata?.cell?.pbc?.some(Boolean));
  const isDepositedMolecule=f=>['pdb','mmcif'].includes(f.metadata?.sourceFormat)&&
    !f.metadata.externalCalculation&&!f.metadata.afirCalculation;
  function fromFrames(record){
    const frames=record.frames;
    return {...record,count:frames.length,atomCount:frames[0].atoms.length,frame:i=>frames[i],
      positions:i=>positions(frames[i]),symbols:i=>frames[i].atoms.map(a=>a.element),atomIds:i=>frames[i].atoms.map(a=>a.id),
      periodic:()=>frames.some(isPeriodic),literalPdb:record.literalPdb&&frames.every(isDepositedMolecule)};
  }
  function setSource(result,context={}){
    if(!result?.images?.length||!result.symbols?.length)return;
    const history=['optimize','ts','irc','md'].includes(result.mode)&&result.trajectory?.images?.length?result.trajectory:result;
    let base=context.frames?.[0]||context.original||MV.App.getState();
    if(JSON.stringify(base.atoms?.map(a=>a.element))!==JSON.stringify(result.symbols))base=MV.Model.createState({atoms:result.symbols.map((element,i)=>({id:result.atomIds?.[i]||`analysis-${i+1}`,element})),metadata:{}});
    const data={...(context.data||{})};delete data.images;delete data.atomIds;delete data.livePreview;
    const conditionKey=JSON.stringify({settings:data,provenance:result.provenance,engine:result.engine,method:result.method,charge:result.charge,multiplicity:result.multiplicity});
    // Results already own immutable coordinate arrays. Do not expand every
    // trajectory frame into atoms/bonds when no comparison has been requested.
    const template=MV.Model.shareTrajectory([MV.Periodic.snapshot(base)])[0],symbols=template.atoms.map(a=>a.element),atomIds=template.atoms.map(a=>a.id),cache=new Map();
    // Keep only fields required by comparison, not the result's force arrays,
    // diagnostics or other trajectories when the job itself is released.
    const {images,energies,cells}=history,{cell,charge,multiplicity}=result;
    latest={title:`${result.mode}の構造列`,count:images.length,atomCount:symbols.length,
      positions:i=>images[i],symbols:()=>symbols,atomIds:()=>atomIds,
      periodic:()=>images.some((_,i)=>(cells?.[i]||cell)?.pbc?.some(Boolean)),
      frame(i){
        if(cache.has(i)){const frame=cache.get(i);cache.delete(i);cache.set(i,frame);return frame;}
        const s=MV.Model.createState(template);s.atoms.forEach((a,k)=>{[a.x,a.y,a.z]=images[i][k];});
        s.metadata.cell=cells?.[i]||cell||null;s.metadata.totalCharge=charge;s.metadata.multiplicity=multiplicity;
        s.metadata.externalCalculation={...(s.metadata.externalCalculation||{}),energyEV:energies?.[i],comparisonConditionKey:conditionKey};
        if(!data.forceField)MV.Bonding.refreshInferredBonds(s);const frame=MV.Model.shareTrajectory([MV.Periodic.snapshot(s)])[0];cache.set(i,frame);
        if(cache.size>8)cache.delete(cache.keys().next().value);return frame;
      },energies,conditionKey};
    if(initialized)$('analysisLatest').disabled=false;
  }
  function getSource(){
    const kind=$('analysisSource').value;
    if(kind==='latest'){if(!latest)throw Error('計算結果がまだありません。');return latest;}
    if(kind==='pair'){
      if(pair.some(slot=>slot.loading||!slot.frame))return null;
      return fromFrames({title:'個別に指定した構造',frames:pair.map(slot=>slot.frame),literalPdb:true});
    }
    if(kind==='batch'){const s=MV.BatchUI?.analysisSource();if(!s)throw Error('一括最適化の結果がありません。');return fromFrames(s);}
    const state=MV.App.getState(),frames=MV.EngineUI.frames(state,'all');
    return fromFrames({title:'入力の構造フレーム',frames,literalPdb:true,energies:frames.map(f=>f.metadata?.externalCalculation?.energyEV??f.metadata?.afirCalculation?.physicalEnergyEV??null),conditionKeys:frames.map(keyFromMetadata),energyComparable:frames.map(f=>!!f.metadata?.externalCalculation?.comparisonConditionKey)});
  }
  function options(a,b){
    const correspondence=$('analysisCorrespondence').value||'auto';
    const text=$('analysisAtomOrder').value.trim();
    const mapping=correspondence==='explicit'&&text?text.split(/[\s,、]+/).map(token=>/^\d+$/.test(token)?Number(token)-1:NaN):undefined;
    return {selection:$('analysisAtoms').value,correspondence,mapping,
      referenceSymbols:a.atoms.map(x=>x.element),mobileSymbols:b.atoms.map(x=>x.element),
      referenceIds:a.atoms.map(x=>x.id),mobileIds:b.atoms.map(x=>x.id)};
  }
  function clearClusters(){
    analysis=null;$('analysisRows').replaceChildren();
    $('analysisApplyRepresentatives').disabled=$('analysisSaveRepresentatives').disabled=true;
  }
  function updateControls(){
    const singlePair=pairMode(),periodic=source?.periodic();
    const ready=source?.count>=2&&(!periodic||source.literalPdb&&$('analysisLiteralPdb').checked);
    for(const id of ['analysisFit','analysisOverlay'])$(id).disabled=!ready;
    $('analysisApplyAligned').disabled=!ready||periodic;
    $('analysisCluster').disabled=!source||periodic||source.atomCount>MAX_CLUSTER_ATOMS;
    $('analysisFrameSelectors').hidden=singlePair;
    $('analysisPair').hidden=!singlePair;
    $('analysisClustering').hidden=singlePair;
    $('analysisLiteralPdbWrap').hidden=!(periodic&&source.literalPdb);
    $('analysisAtomOrderWrap').hidden=$('analysisCorrespondence').value!=='explicit';
  }
  function refresh(){
    if(worker){message('重複判定が完了するまでお待ちください。');return;}
    restore();clearClusters();source=null;
    const kind=$('analysisSource').value;
    if(kind!==previousKind){
      $('analysisCorrespondence').value=pairMode()?'fileOrder':'auto';
      $('analysisAtomOrder').value='';
      $('analysisLiteralPdb').checked=false;
      previousKind=kind;
    }
    $('analysisSummary').textContent='';
    try{
      source=getSource();
      if(!source){message('基準と比較の各構造を、ファイルまたは編集中の入力から指定します。');return;}
      if(source.count>500)throw Error('比較は最大500構造です。先に構造列を抽出してください。');
      if(source.periodic()&&!source.literalPdb)throw Error('周期セルを持つ構造の比較には対応していません。');
      if(!pairMode()){
        for(const id of ['analysisReference','analysisMobile']){
          const el=$(id),old=Number(el.value)||0;
          el.replaceChildren(...indices(source).map(i=>{
            const option=document.createElement('option');option.value=i;option.textContent=source.labels?.[i]||`構造 ${i+1}`;return option;
          }));
          el.value=Math.min(old,source.count-1);
        }
        if(source.count>1&&$('analysisReference').value===$('analysisMobile').value){
          $('analysisMobile').value=Number($('analysisReference').value)===0?1:0;
        }
      }
      $('analysisSummary').textContent=pairMode()?`基準 ${source.frame(0).atoms.length}原子 · 比較 ${source.frame(1).atoms.length}原子`:
        `${source.title} · ${source.count}構造 · ${source.atomCount}原子`;
      if(source.count<2)message('比較には2構造が必要です。「2構造を個別に指定」から別ファイルや現在の入力も選べます。');
      else if(source.periodic()&&!$('analysisLiteralPdb').checked)message('PDB・mmCIFの記載座標をそのまま比較する場合は、周期像を補正しない設定を選びます。');
      else message('');
    }catch(error){source=null;message(error.message);}
    finally{updateControls();}
  }
  function updateSlot(index,state,label){
    pair[index].frame=MV.Periodic.snapshot(state);
    $('analysis'+slotNames[index]+'Label').textContent=label;
  }
  async function loadSlot(index,input){
    const file=input.files?.[0];
    if(!file)return;
    const slot=pair[index],revision=++slot.revision;
    slot.loading=true;input.value='';
    if(pairMode()){source=null;restore();updateControls();message('構造を読み込んでいます。');}
    try{
      const state=await MV.Formats.readFiles([file]);
      if(revision!==slot.revision)return;
      if(state.metadata?.trajectory?.length>1)throw Error('1構造を含むファイルを選んでください。構造列は通常のファイル読み込みから開けます。');
      updateSlot(index,state,file.name);
      slot.loading=false;
      if(pairMode())refresh();
    }catch(error){
      if(revision!==slot.revision)return;
      slot.loading=false;
      if(pairMode()){refresh();message(error.message);}
    }
  }
  function captureSlot(index){
    try{
      if(MV.App.hasCoordinateDraft?.())throw Error('座標欄の変更を先に適用してから、現在の入力を取り込んでください。');
      const state=MV.App.getState();
      if(!state.atoms.length)throw Error('入力構造に原子がありません。');
      const slot=pair[index];slot.revision++;slot.loading=false;
      updateSlot(index,state,state.metadata?.title||'現在の入力');
      if(pairMode())refresh();
    }catch(error){message(error.message);}
  }
  function compare(){
    if(!source)throw Error('比較する2構造を指定してください。');
    const [a,b]=pairMode()?[0,1]:[Number($('analysisReference').value),Number($('analysisMobile').value)];
    if(a===b||[a,b].some(i=>!Number.isInteger(i)||i<0||i>=source.count))throw Error('基準と比較に異なる構造を指定してください。');
    const ref=source.frame(a),mobile=source.frame(b);
    const periodic=isPeriodic(ref)||isPeriodic(mobile);
    if(periodic&&!(source.literalPdb&&$('analysisLiteralPdb').checked))throw Error('周期セルを持つ構造の比較には対応していません。');
    const alignment=MV.StructureAnalysis.align(source.positions(a),source.positions(b),options(ref,mobile));
    return {a,b,ref,mobile,periodic,...alignment};
  }
  function describe(fit){
    const {beforeRMSD,rmsd,allAtomRMSD,indices,correspondence,maxDeviation,underdetermined}=fit;
    const method={stableIds:'共通の原子ID',fileOrder:'記載順',explicit:'指定した原子番号'}[correspondence];
    return `整列前 RMSD = ${beforeRMSD.toFixed(5)} Å、整列後 RMSD = ${rmsd.toFixed(5)} Å（${indices.length}原子、${method}）。`+
      ` 整列後の全原子RMSD = ${allAtomRMSD.toFixed(5)} Å、最大偏差 = ${maxDeviation.toFixed(5)} Å。`+
      (underdetermined?' 回転が一意に定まらない配置です。':'')+(fit.periodic?' 記載座標の比較です。周期像は補正していません。':'');
  }
  function fitOnly(){
    try{message(describe(compare()));}catch(error){message(error.message);}
  }
  function overlay(){
    try{
      const fit=compare();restore();MV.VibrationUI?.restore(false);MV.EnergyProfile?.restore(false);MV.DiagnosticsUI?.restore(false);MV.Studio.stop();
      const base=MV.Model.createState(fit.ref);base.viewSettings={...MV.App.getState().viewSettings};base.selectedAtomIds.clear();base.selectedBondIds.clear();
      if(fit.periodic)base.metadata.cell=null;
      const ghost=MV.Model.createState(fit.mobile);ghost.atoms.forEach((a,i)=>{[a.x,a.y,a.z]=fit.positions[i];});
      const renderer=MV.App.renderer();
      const camera=Object.fromEntries(['cameraCenter','cameraSpan','zoom','panX','panY','orientation'].map(key=>[key,renderer[key]]));
      const summary=describe(fit);
      renderer.previewOnly=true;
      renderer.analysisOverlay={base,atoms:ghost.atoms,bonds:ghost.bonds,color:'#a448a7'};
      preview={base,camera,summary};renderer.renderState(base,!pairMode()&&!fit.periodic);
      $('analysisRestore').disabled=false;
      message(summary+' 比較構造は紫色で表示しています。');
    }catch(error){message(error.message);}
  }
  function restore(draw=true){
    if(!preview)return;
    const renderer=MV.App.renderer(),owns=renderer.state===preview.base;
    renderer.analysisOverlay=null;
    $('analysisRestore').disabled=true;
    const summary=preview.summary;
    if(owns){
      renderer.previewOnly=false;Object.assign(renderer,preview.camera);
      if(draw)renderer.renderState(MV.App.getState(),true);
    }
    preview=null;
    if($('analysisMessage').textContent.startsWith(summary))message(summary);
  }
  function guard(){
    if(MV.EngineUI.isBusy()||MV.AFIRUI?.isBusy())throw Error('計算終了後に構造を適用してください。');
    if(MV.App.hasCoordinateDraft?.()||/未適用|編集中/.test($('xyzEditStatus').textContent))throw Error('座標編集欄の変更を先に適用してください。');
  }
  function applyAligned(){
    try{
      guard();
      const fit=compare();
      if(fit.periodic)throw Error('周期セルの記載座標は比較とプレビューにだけ使えます。');
      const point=([x,y,z])=>({x,y,z});
      const state=MV.Alignment.applyTransform(MV.Model.createState(fit.mobile),{
        origin:point([0,0,0]),destination:point(fit.translation),rotation:fit.rotation.map(point)
      });
      state.metadata.alignment={referenceFrame:fit.a,mobileFrame:fit.b,rmsd:fit.rmsd,selection:$('analysisAtoms').value,correspondence:fit.correspondence};
      restore();MV.Studio.stop();state.viewSettings={...MV.App.getState().viewSettings};
      MV.App.change('aligned structure',()=>state,true);$('dataReset').click();MV.EnergyProfile?.reset();
      message(describe(fit)+' 整列した比較構造を入力に適用しました。「戻す」で復元できます。');
    }catch(error){message(error.message);}
  }
  function classify(images,options){
    if(typeof Worker==='undefined')return Promise.resolve(MV.StructureAnalysis.deduplicate(images,options));
    return new Promise((resolve,reject)=>{worker=new Worker('./structure-analysis-worker.js?v=structural-view-20261202');worker.onmessage=e=>{worker.terminate();worker=null;e.data.error?reject(Error(e.data.error)):resolve(e.data.result);};worker.onerror=()=>{worker.terminate();worker=null;reject(Error('構造比較ワーカーを読み込めません。ページを再読み込みしてください。'));};worker.postMessage({images,options});});
  }
  async function cluster(){
    try{
      if(!source)throw Error('比較する構造を読み込んでください。');
      if(source.periodic()||pairMode()||source.atomCount>MAX_CLUSTER_ATOMS)throw Error('重複判定は非周期の構造列、各500原子までです。');
      for(const id of ['analysisCluster','analysisSource','analysisRefresh','analysisAtoms','analysisThreshold'])$(id).disabled=true;message('重複を判定しています…');
      const ids=indices(source);
      analysis=await classify(ids.map(source.positions),{threshold:Number($('analysisThreshold').value),selection:$('analysisAtoms').value,symbolsByFrame:ids.map(source.symbols),atomIdsByFrame:ids.map(source.atomIds),energies:source.energies,conditionKeys:source.conditionKeys||ids.map(()=>source.conditionKey),energyComparable:source.energyComparable});
      const rows=$('analysisRows');rows.replaceChildren();
      for(const [i,c] of analysis.clusters.entries()){
        const tr=document.createElement('tr');for(const text of [i+1,c.representative+1,c.members.map(i=>i+1).join(', '),Math.max(...c.rmsds).toFixed(5),Number.isFinite(source.energies?.[c.representative])?source.energies[c.representative].toFixed(8):'—',c.energyComparable?'同一条件の最低エネルギー':'先頭構造（条件不明またはEなし）']){const td=document.createElement('td');td.textContent=text;tr.append(td);}rows.append(tr);
      }
      for(const id of ['analysisApplyRepresentatives','analysisSaveRepresentatives'])$(id).disabled=false;
      message(`${analysis.count}構造 → ${analysis.clusters.length}代表構造。各メンバーと代表のRMSDが閾値以内になるよう分類しています。極小点や反応の同一性を判定するものではありません。`);
    }catch(error){message(error.message);}finally{for(const id of ['analysisSource','analysisRefresh','analysisAtoms','analysisThreshold'])$(id).disabled=false;updateControls();}
  }
  function save(text,name,type){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function saveRepresentatives(){try{if(!analysis)throw Error('先に重複判定を実行してください。');save(analysis.representatives.map(i=>{const s=MV.Model.createState(source.frame(i));s.metadata.title=`representative_frame=${i+1}${Number.isFinite(source.energies?.[i])?' energy_eV='+source.energies[i]:''}`;return MV.IO.stateToXYZText(s);}).join(''),'molecule-representatives.xyz','chemical/x-xyz;charset=utf-8');}catch(error){message(error.message);}}
  function applyRepresentatives(){
    try{guard();if(!analysis)throw Error('先に重複判定を実行してください。');const ids=analysis.representatives;if(ids.length>200||ids.length*source.atomCount>100000)throw Error('描画への反映は200フレーム・合計100000原子までです。XYZ保存を利用してください。');
      const frames=ids.map(i=>MV.Periodic.snapshot(source.frame(i))),firstIds=JSON.stringify(frames[0].atoms.map(a=>a.id));
      if(frames.some(f=>JSON.stringify(f.atoms.map(a=>a.id))!==firstIds))throw Error('フレームの原子ID・順序が一致しません。代表XYZを保存して読み込んでください。');
      restore();MV.Studio.stop();const next=MV.Model.createState(frames[0]);next.metadata.trajectory=frames;next.metadata.frameIndex=0;next.viewSettings={...MV.App.getState().viewSettings};MV.App.change('representative structures',()=>next,true);$('dataReset').click();MV.EnergyProfile.reset();message(`${frames.length}個の代表構造を元の座標のままフレームに取り込みました。「戻す」で復元できます。`);
    }catch(error){message(error.message);}
  }
  function init(){
    if(initialized)return;initialized=true;
    const toolbar=document.querySelector('.mv-result-actions'),button=document.createElement('button');button.id='analysisToggle';button.className='mv-btn';button.textContent='構造比較';button.setAttribute('aria-controls','analysisPanel');button.setAttribute('aria-expanded','false');toolbar.append(button);
    const panel=document.createElement('section');panel.id='analysisPanel';panel.className='mv-energy-profile mv-research-panel';panel.hidden=true;panel.setAttribute('aria-label','構造の重ね合わせ・重複判定');
    panel.innerHTML=`
      <div class="mv-row"><strong>構造の重ね合わせ・重複判定</strong><button class="mv-btn" id="analysisHide">閉じる</button></div>
      <div class="mv-row">
        <label>比較する構造<select id="analysisSource">
          <option value="frames">入力の構造フレーム</option><option value="pair">2構造を個別に指定</option>
          <option value="latest" id="analysisLatest" disabled>直近の計算結果</option><option value="batch">一括最適化の結果</option>
        </select></label><button class="mv-btn" id="analysisRefresh">再読込</button>
      </div>
      <div id="analysisPair" hidden>
        ${slotNames.map((name,i)=>`
          <fieldset class="mv-analysis-slot">
            <legend>${i===0?'基準構造':'比較構造'}</legend>
            <label for="analysis${name}File">構造ファイル</label>
            <input type="file" id="analysis${name}File">
            <button type="button" class="mv-btn" id="analysisUse${name}">現在の入力を取り込む</button>
            <p class="mv-small" id="analysis${name}Label">未設定</p>
          </fieldset>`).join('')}
      </div>
      <p class="mv-small" id="analysisSummary"></p>
      <div class="mv-row" id="analysisFrameSelectors"><label>基準<select id="analysisReference"></select></label><label>比較<select id="analysisMobile"></select></label></div>
      <div class="mv-row">
        <label>対応付け<select id="analysisCorrespondence">
          <option value="auto">自動（共通ID、または記載順）</option><option value="fileOrder">原子の記載順</option>
          <option value="stableIds">共通の原子ID</option><option value="explicit">原子番号を指定</option>
        </select></label>
        <label>整列とRMSDに使う原子<select id="analysisAtoms"><option value="all">全原子</option><option value="heavy">重原子（Hを除く）</option></select></label>
      </div>
      <div id="analysisAtomOrderWrap" hidden>
        <label for="analysisAtomOrder">基準の原子順に並べた比較側の番号</label>
        <input type="text" id="analysisAtomOrder" placeholder="例：3 1 2 4" aria-describedby="analysisAtomOrderHelp">
        <p class="mv-small" id="analysisAtomOrderHelp">1を先頭の原子番号とし、比較側の全番号を1回ずつ指定します。</p>
      </div>
      <div id="analysisLiteralPdbWrap" class="mv-row" hidden>
        <label class="mv-check"><input type="checkbox" id="analysisLiteralPdb">PDB・mmCIFの記載座標を比較（周期像の補正なし）</label>
      </div>
      <div class="mv-row">
        <button class="mv-btn primary" id="analysisFit">RMSDを計算</button><button class="mv-btn" id="analysisOverlay">重ね合わせて表示</button>
        <button class="mv-btn" id="analysisRestore" disabled>プレビューを終了</button><button class="mv-btn" id="analysisApplyAligned">比較構造を整列して入力に適用</button>
      </div>
      <p class="mv-small" id="analysisMessage" role="status"></p>
      <div id="analysisClustering">
        <div class="mv-row"><label>RMSD閾値 (Å)<input class="mv-num" id="analysisThreshold" type="number" min="0" max="10" step="0.01" value="0.1"></label>
          <button class="mv-btn" id="analysisCluster">重複を判定</button><button class="mv-btn" id="analysisSaveRepresentatives" disabled>代表構造をXYZ保存</button><button class="mv-btn" id="analysisApplyRepresentatives" disabled>代表構造をフレームに取り込む</button></div>
        <p class="mv-small">重複判定は全構造を共通IDまたは記載順で比較します。各500原子まで。</p>
        <div class="mv-research-scroll"><table><thead><tr><th>群</th><th>代表</th><th>元の構造番号</th><th>最大RMSD (Å)</th><th>E (eV)</th><th>代表の選択基準</th></tr></thead><tbody id="analysisRows"></tbody></table></div>
      </div>
      <details class="mv-help"><summary>RMSDと原子の対応</summary><p class="mv-small">RMSDは対応する原子間距離の二乗平均平方根です。整列後の値は、比較構造を回転・平行移動してRMSDを最小にしたときの値です。元素の入れ替えや鏡映は行いません。同種原子の対応が記載順と異なる場合は、番号を指定してください。</p></details>
    `;
    $('vibrationPanel').after(panel);
    function toggle(show){
      panel.hidden=!show;button.setAttribute('aria-expanded',String(show));
      if(show)refresh();else restore();
    }
    button.addEventListener('click',()=>toggle(panel.hidden));
    $('analysisHide').addEventListener('click',()=>{toggle(false);button.focus?.();});
    $('analysisSource').addEventListener('change',refresh);$('analysisRefresh').addEventListener('click',refresh);
    for(const [i,name] of slotNames.entries()){
      $('analysis'+name+'File').addEventListener('change',event=>loadSlot(i,event.target));
      $('analysisUse'+name).addEventListener('click',()=>captureSlot(i));
    }
    $('analysisFit').addEventListener('click',fitOnly);
    $('analysisOverlay').addEventListener('click',overlay);
    $('analysisRestore').addEventListener('click',()=>restore());
    $('analysisApplyAligned').addEventListener('click',applyAligned);
    $('analysisCluster').addEventListener('click',cluster);
    $('analysisSaveRepresentatives').addEventListener('click',saveRepresentatives);
    $('analysisApplyRepresentatives').addEventListener('click',applyRepresentatives);
    $('analysisLiteralPdb').addEventListener('change',refresh);
    for(const id of ['analysisReference','analysisMobile','analysisCorrespondence','analysisAtomOrder','analysisAtoms']){
      $(id).addEventListener('change',()=>{
        restore();message('');updateControls();
        if(id==='analysisAtoms')clearClusters();
      });
    }
    $('analysisThreshold').addEventListener('change',clearClusters);
  }
  function open(){
    init();
    if($('analysisPanel').hidden)$('analysisToggle').click();
    $('analysisPanel').scrollIntoView({block:'nearest'});
    $('analysisSource').focus({preventScroll:true});
  }
  MV.StructureAnalysisUI={init,setSource,restore,refresh,open};
})(window);
