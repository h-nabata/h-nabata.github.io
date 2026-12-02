/* Normal-mode previews never mutate the input until explicit displacement/apply. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id),app=()=>MV.App;
  let data=null,base=null,guard=null,index=0,timer=null,active=false,phaseShown=0;
  let arrowChoices=[];
  const fingerprint=s=>JSON.stringify([s.atoms,s.bonds,s.metadata]);
  function validate(v,symbols,positions,job){
    const n=symbols.length;
    let m=3*n;
    if(v?.spectrum==='imported'){
      if(job||!Array.isArray(v.modes)||v.modes.length<1||v.modes.length>m)throw Error('読み込んだ振動モードの件数が不正です。');
      m=v.modes.length;
    }
    if(job&&!!job.cell?.pbc.some(Boolean)!==(v?.spectrum==='gamma'))throw Error('振動解析の種類と入力の周期条件が一致しません。');
    if(v?.spectrum==='gamma'){
      const indices=v.activeAtoms;
      if(!Array.isArray(indices)||!indices.length||indices.length>n||new Set(indices).size!==indices.length||indices.some(i=>!Number.isInteger(i)||i<0||i>=n)||v.projectedTranslations!==(indices.length===n?3:0))throw Error('Γ点の可動原子・並進自由度が不正です。');
      if(job){
        const movable=symbols.map((_,i)=>i).filter(i=>!job.fixedAtoms?.includes(i));
        if(!job.cell?.pbc.some(Boolean)||JSON.stringify(indices)!==JSON.stringify(movable))throw Error('Γ点結果の周期条件・可動原子が入力と一致しません。');
      }
      m=3*indices.length-v.projectedTranslations;
    }
    if(v?.status!=='completed'||v.schema!=='molecule-vibrations/1'||JSON.stringify(v.symbols)!==JSON.stringify(symbols)||JSON.stringify(v.positions)!==JSON.stringify(positions)||v.units?.frequency!=='cm^-1'||v.units?.quantum!=='meV')throw Error('振動解析結果の構造・単位が一致しません。');
    for(const key of ['frequenciesCM','quantaMEV'])if(!Array.isArray(v[key])||v[key].length!==m||v[key].some(x=>!Number.isFinite(x)||x<0))throw Error('振動数が不正です。');
    if(!Array.isArray(v.imaginary)||v.imaginary.length!==m||v.imaginary.some(x=>typeof x!=='boolean')||!Array.isArray(v.modes)||v.modes.length!==m||v.modes.some(a=>!Array.isArray(a)||a.length!==n||a.some(p=>!Array.isArray(p)||p.length!==3||p.some(x=>!Number.isFinite(x)))))throw Error('振動モードが不正です。');
    if(v.modeNumbers!=null&&(!Array.isArray(v.modeNumbers)||v.modeNumbers.length!==m||new Set(v.modeNumbers).size!==m||v.modeNumbers.some(x=>!Number.isSafeInteger(x)||x<0)))throw Error('振動モードの番号が不正です。');
    if(v.irIntensitiesKMmol!=null&&(!Array.isArray(v.irIntensitiesKMmol)||v.irIntensitiesKMmol.length!==m||v.irIntensitiesKMmol.some(x=>x!==null&&(!Number.isFinite(x)||x<0))))throw Error('IR強度が振動モードと一致しません。');
    if(v.spectrum==='gamma'&&(!Number.isFinite(v.settings?.imaginaryThreshold)||v.significantImaginaryCount!==v.frequenciesCM.filter((f,i)=>v.imaginary[i]&&f>v.settings.imaginaryThreshold).length))throw Error('Γ点虚振動の本数と閾値が一致しません。');
    if(v.spectrum==='gamma'&&job?.fixedAtoms?.length&&v.modes.some(mode=>job.fixedAtoms.some(i=>mode[i].some(x=>x!==0))))throw Error('Γ点モードで固定原子の変位を検出しました。');
    return v;
  }
  function vectors(mode,amplitude){
    if(!Number.isFinite(amplitude)||amplitude<=0||amplitude>1)throw Error('振幅は0より大きく1 Å以下にしてください。');
    const norm=Math.max(...mode.map(p=>Math.hypot(...p)));
    return mode.map(p=>p.map(x=>norm?x*amplitude/norm:0));
  }
  function stop(){clearInterval(timer);timer=null;$('vibrationPlay').textContent='▶ モードをアニメーション';}
  function restore(draw=true){
    stop();if(!active)return;active=false;
    const r=app().renderer();r.vibrationVectors=null;r.previewOnly=false;$('vibrationMessage').textContent='プレビューを終了しました。';
    if(draw)r.renderState(app().getState(),true);
  }
  function draw(phase=0){
    phaseShown=phase;const displacement=vectors(data.modes[index],Number($('vibrationAmplitude').value)),state=MV.Model.createState(base);
    const arrowLength=Number($('vibrationVectorScale').value);if(!Number.isFinite(arrowLength)||arrowLength<0.1||arrowLength>5)throw Error('矢印の最大長は0.1〜5 Åにしてください。');
    $('vibrationVectorValue').textContent=arrowLength.toFixed(1)+' Å';
    state.atoms.forEach((a,i)=>{[a.x,a.y,a.z]=data.positions[i].map((x,j)=>x+phase*displacement[i][j]);});
    state.viewSettings={...app().getState().viewSettings};state.selectedAtomIds.clear();state.selectedBondIds.clear();
    const r=app().renderer();
    r.vibrationVectors=$('vibrationShowVectors')?.checked===false?null:{
      vectors:vectors(data.modes[index],1).map((v,i)=>
        arrowChoices[i]?.checked===false?null:v.map(x=>x*arrowLength)),
      color:data.imaginary[index]?'#c62828':'#176cb0'
    };
    r.previewOnly=true;active=true;r.renderState(state,true);
  }
  const modeNumber=i=>data.modeNumbers?.[i]??i+1;
  function select(i){
    if(!data||!Number.isInteger(i)||i<0||i>=data.modes.length)return;
    stop();MV.Studio.stop();MV.StructureAnalysisUI?.restore(false);MV.EnergyProfile.restore();index=i;
    for(const [j,row] of [...$('vibrationRows').children].entries())row.setAttribute('aria-selected',String(j===i));
    try{draw();$('vibrationMessage').textContent=`モード ${modeNumber(i)}: ${data.frequenciesCM[i].toFixed(2)}${data.imaginary[i]?' i':''} cm⁻¹ · プレビュー中。変位の符号（＋/−）は任意です。`;}
    catch(e){restore();$('vibrationMessage').textContent=e.message;}
  }
  function imaginarySummary(v){
    if(v.spectrum==='imported')return `読み込んだ虚振動は${v.imaginary.filter(Boolean).length}本`;
    if(v.spectrum==='gamma')return `${v.settings.imaginaryThreshold} cm⁻¹超のΓ点虚振動は${v.significantImaginaryCount}本`;
    const raw=`全モード ${v.significantImaginaryCount}本`;
    const projected=v.projected?`、並進・回転を除くと ${v.projected.significantImaginaryCount}本`:'';
    return `${v.settings.imaginaryThreshold} cm⁻¹超の虚振動は${raw}${projected}`;
  }
  function refreshArrows(){
    try{if(active)draw(phaseShown);}
    catch(error){$('vibrationMessage').textContent=error.message;}
  }
  function buildArrowChoices(state){
    arrowChoices=[];
    const group=$('vibrationVectorAtoms');
    if(!group)return;
    const legend=document.createElement('legend');
    legend.textContent='表示する原子';
    group.replaceChildren(legend);
    state.atoms.forEach((atom,i)=>{
      const label=document.createElement('label'), checkbox=document.createElement('input'), text=document.createElement('span');
      checkbox.type='checkbox';checkbox.checked=true;checkbox.dataset.modeAtom=String(i);
      checkbox.addEventListener('change',refreshArrows);
      text.textContent=` ${i+1} ${atom.element}`;
      label.append(checkbox,text);
      group.append(label);
      arrowChoices.push(checkbox);
    });
  }
  function set(v,state,summary){
    validate(v,state.atoms.map(a=>a.element),state.atoms.map(a=>[a.x,a.y,a.z]));restore();
    data=v;base=MV.Periodic.snapshot(state);guard=fingerprint(app().getState());index=0;
    buildArrowChoices(state);MV.IRSpectrumUI?.set(v);
    $('vibrationSummary').textContent=summary+(v.spectrum==='gamma'?` · 固定セルΓ点 · 可動原子 ${v.activeAtoms.length}個`:'')+` · ${v.modes.length}モード · ${imaginarySummary(v)}。虚振動1本だけでは反応経路の接続は確定しません。`;
    const body=$('vibrationRows');body.replaceChildren();
    v.frequenciesCM.forEach((f,i)=>{
      const tr=document.createElement('tr');tr.tabIndex=0;tr.setAttribute('role','button');tr.setAttribute('aria-selected','false');
      if(v.imaginary[i])tr.className='mv-imaginary';
      for(const value of [modeNumber(i),f.toFixed(2)+(v.imaginary[i]?' i':''),v.quantaMEV[i].toFixed(3)+(v.imaginary[i]?' i':'')]){const td=document.createElement('td');td.textContent=value;tr.append(td);}
      tr.addEventListener('click',()=>select(i));tr.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(i);}});body.append(tr);
    });$('vibrationToggle').disabled=!v.modes.length;
    if(!v.modes.length)$('vibrationMessage').textContent='この原始セルのΓ点には剛体並進以外のモードがありません。';
  }
  function show(){if(!data?.modes.length)return;$('vibrationPanel').hidden=false;$('vibrationToggle').setAttribute('aria-expanded','true');$('vibrationToggle').textContent='振動モードを隠す';select(index);$('viewer').scrollIntoView({block:'start',behavior:'smooth'});}
  function hide(){restore();$('vibrationPanel').hidden=true;$('vibrationToggle').setAttribute('aria-expanded','false');$('vibrationToggle').textContent='振動モードを表示';}
  function clear(){
    hide();data=null;base=null;guard=null;arrowChoices=[];
    $('vibrationToggle').disabled=true;
    $('vibrationRows').replaceChildren();
    $('vibrationVectorAtoms')?.replaceChildren();
    MV.IRSpectrumUI?.clear();
  }
  function play(){
    if(timer){stop();draw();return;}select(index);if(!active)return;
    const start=Date.now();$('vibrationPlay').textContent='Ⅱ アニメーションを停止';
    timer=setInterval(()=>{try{draw(Math.sin((Date.now()-start)*Math.PI/1000));}catch(e){restore();$('vibrationMessage').textContent=e.message;}},50);
  }
  function displace(sign){
    try{
      if(!data)return;
      if(MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy?.())throw Error('計算の完了または中止後に適用してください。');
      const current=app().getState(),same=JSON.stringify(current.atoms.map(a=>[a.id,a.element,a.x,a.y,a.z]))===JSON.stringify(base.atoms.map(a=>[a.id,a.element,a.x,a.y,a.z]));
      if(app().hasCoordinateDraft?.()||(!same&&guard!==fingerprint(current)))throw Error('解析後に入力構造が変更されています。元の構造へ戻すか、再解析してください。');
      const displacement=vectors(data.modes[index],Number($('vibrationAmplitude').value));
      const next=same?MV.Model.cloneEditableState(current):MV.Model.createState(base);
      next.atoms.forEach((a,i)=>{[a.x,a.y,a.z]=data.positions[i].map((x,j)=>x+sign*displacement[i][j]);});
      delete next.metadata.externalCalculation;delete next.metadata.afirCalculation;
      next.metadata.modeDisplacement={mode:modeNumber(index),frequencyCM:data.frequenciesCM[index],imaginary:data.imaginary[index],amplitude:Number($('vibrationAmplitude').value),sign};
      if(current.metadata.trajectory){next.metadata.trajectory=current.metadata.trajectory.slice();next.metadata.frameIndex=current.metadata.frameIndex||0;next.metadata.trajectory[next.metadata.frameIndex]=MV.Periodic.snapshot(next);}
      next.viewSettings={...current.viewSettings};restore(false);app().change('normal mode displacement',()=>next,true);$('dataReset').click();
      $('vibrationMessage').textContent='変位した構造を入力に適用しました。「現在の構造をTS最適化」で再探索できます。「戻す」で取り消せます。';
    }catch(e){$('vibrationMessage').textContent=e.message;}
  }
  function csv(){
    if(!data)return;const text='mode,frequency_cm-1,imaginary,quantum_meV,ir_intensity_km_mol\n'+data.frequenciesCM.map((f,i)=>`${modeNumber(i)},${f},${data.imaginary[i]},${data.quantaMEV[i]},${data.irIntensitiesKMmol?.[i]??''}`).join('\n')+'\n';
    const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='vibrational-frequencies.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function init(){
    $('vibrationToggle').addEventListener('click',()=>$('vibrationPanel').hidden?show():hide());$('vibrationHide').addEventListener('click',hide);
    $('vibrationRestore').addEventListener('click',()=>restore());$('vibrationPlay').addEventListener('click',play);$('vibrationAmplitude').addEventListener('input',()=>{if(active)select(index);});
    $('vibrationVectorScale').addEventListener('input',()=>{try{if(active)draw(phaseShown);else $('vibrationVectorValue').textContent=Number($('vibrationVectorScale').value).toFixed(1)+' Å';}catch(e){$('vibrationMessage').textContent=e.message;}});
    if($('vibrationShowVectors'))$('vibrationShowVectors').checked=true;
    $('vibrationShowVectors')?.addEventListener('change',refreshArrows);
    for(const [id,value] of [['vibrationVectorsAll',true],['vibrationVectorsNone',false]])$(id)?.addEventListener('click',()=>{
      arrowChoices.forEach(checkbox=>checkbox.checked=value);refreshArrows();
    });
    $('vibrationPlus').addEventListener('click',()=>displace(1));$('vibrationMinus').addEventListener('click',()=>displace(-1));$('vibrationCSV').addEventListener('click',csv);
    const canvas=app().renderer().canvas;for(const type of ['keydown','dblclick'])canvas.addEventListener(type,e=>{if(active){e.preventDefault();e.stopImmediatePropagation();}},true);
  }
  MV.VibrationUI={init,set,show,hide,clear,restore,pause:stop,validate,vectors,imaginarySummary};
})(window);
