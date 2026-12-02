(function (global) {
  'use strict';
  const MV=global.MoleculeVisualizer;
  const $=id=>document.getElementById(id);
  const eligible=/\.(?:cube|cub|fchk|fch|fck|chk)$/i;
  const binaryHelp='GaussianのバイナリCHKを開くには、formchkを設定したローカルエンジンに接続するか、端末で「formchk input.chk output.fchk」を実行してからFCHKを開いてください。';
  const workerURL='./orbitals-worker.js?v=surfaces-20261202';
  const maxBytes=50*1024*1024;
  let active=null, pendingOpen=null, documentSequence=0;
  let geometrySession=null;
  const molecular={mesh:null,geometry:null,sequence:0,running:false,fitRequested:false};
  const mode=()=>$('orbitalsMode')?.value||'iso';
  const displayed=()=>MV.App?.getDisplayedState?.()||MV.App?.getState();
  const periodic=state=>Boolean(state?.metadata.cell?.pbc?.some(Boolean));

  function workerSession() {
    const worker=new Worker(workerURL);
    const pending=new Map();
    let sequence=0;
    function rejectPending(message) {
      for (const wait of pending.values()) wait.reject(Error(message));
      pending.clear();
    }
    worker.onmessage=event=>{
      const {request,result,error}=event.data;
      const promise=pending.get(request);
      if (!promise) return;
      pending.delete(request);
      if (error) promise.reject(Error(error));
      else promise.resolve(result);
    };
    worker.onerror=()=>rejectPending('軌道表示の処理を完了できませんでした。ファイルや格子点数を確認してください。');
    return {
      request(type,args={},transfer=[]) {
        return new Promise((resolve,reject)=>{
          const request=++sequence;
          pending.set(request,{resolve,reject});
          worker.postMessage({request,type,...args},transfer);
        });
      },
      stop() {
        worker.terminate();
        rejectPending('軌道表示の処理を終了しました。');
      }
    };
  }

  function signature(state) {
    return state.atoms.map(a=>[a.id,a.element,a.x,a.y,a.z]);
  }
  function matches(state,geometry) {
    if (!state || state.atoms.length!==geometry.length) return false;
    return state.atoms.every((a,i)=>{
      const [id,element,x,y,z]=geometry[i];
      return a.id===id && a.element===element && a.x===x && a.y===y && a.z===z;
    });
  }
  function isAttached(state=MV.App?.getState()) {
    return Boolean(active && state?.metadata.orbitalDocumentId===active.documentId && matches(state,active.geometry));
  }
  function canColorEsp(state) {
    return active?.details.format==='cube' && isAttached(state);
  }
  function canOpen(file) {
    return Boolean(file && eligible.test(file.name));
  }
  function message(text,error=false) {
    const status=$('orbitalsStatus');
    status.textContent=text;
    status.classList.toggle('error',error);
  }
  function show() {
    const dialog=$('orbitalsDialog');
    if (!dialog.open) dialog.show();
    syncControls();
  }
  function busy() {
    return MV.EngineUI?.isBusy?.() || MV.AFIRUI?.isBusy?.() || MV.WorkflowUI?.isBusy?.() || $('cancelAdvanced')?.disabled===false;
  }
  async function sourceFile(file) {
    if (!/\.chk$/i.test(file.name)) {
      const bytes=await file.arrayBuffer();
      return {data:{format:/\.(?:cube|cub)$/i.test(file.name)?'cube':'fchk',bytes},transfer:[bytes]};
    }
    const prefix=await file.slice(0,64*1024).text();
    if (/^Atomic numbers\s+I\s+N=/m.test(prefix) && !prefix.includes('\0')) {
      const bytes=await file.arrayBuffer();
      return {data:{format:'fchk',bytes},transfer:[bytes]};
    }
    const connection=MV.EngineUI?.getConnection?.();
    if (!connection?.info?.gaussianFormchk) throw Error(binaryHelp);
    const response=await fetch(connection.url+'/api/orbitals/formchk',{
      method:'POST',headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/octet-stream'},
      body:file,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
      signal:AbortSignal.timeout(70000)
    });
    const value=await response.json().catch(()=>null);
    if (!response.ok || typeof value?.text!=='string') throw Error(value?.error || 'CHKをFCHKへ変換できませんでした。');
    return {data:{format:'fchk',text:value.text},transfer:[]};
  }
  function structure(details,filename,viewSettings) {
    const atoms=details.atoms.filter(a=>a.atomicNumber>0).map(a=>({
      element:MV.IO.ELEMENTS[a.atomicNumber-1],x:a.x,y:a.y,z:a.z
    }));
    const state=MV.Model.createState({atoms,viewSettings,metadata:{
      title:details.title || filename,sourceFile:filename,
      sourceFormat:/\.(?:cube|cub)$/i.test(filename)?'cube':'fchk',
      ...(Number.isInteger(details.charge)?{totalCharge:details.charge}:{}),
      ...(Number.isInteger(details.multiplicity)?{multiplicity:details.multiplicity}:{})
    }});
    MV.Bonding.refreshInferredBonds(state);
    return state;
  }
  function displayField() {
    const index=Number($('orbitalsField').value);
    return active?.details.fields[index];
  }
  function syncControls() {
    const state=displayed(), current=mode(), isIso=current==='iso';
    const surfaceControls=$('orbitalsSurfaceControls'),probeControls=$('orbitalsProbeControls'),isoControls=$('orbitalsIsoControls');
    if (surfaceControls) surfaceControls.hidden=isIso;
    if (probeControls) probeControls.hidden=current!=='sas';
    if (isoControls) isoControls.hidden=!isIso;
    const color=$('orbitalsColor'), esp=color?.querySelector('option[value="esp"]');
    if (esp) {
      esp.disabled=!canColorEsp(state);
      if (esp.disabled && color.value==='esp') color.value='uniform';
    }
    $('orbitalsField').disabled=!(active?.details.fields.length && (isIso||color?.value==='esp'));
    $('orbitalsOpacity').disabled=isIso?!active?.details.fields.length:!state?.atoms.length||periodic(state);
    const legend=$('orbitalsColorLegend');
    if (legend && (isIso || $('orbitalsColor')?.value!=='esp')) legend.hidden=true;
  }
  function populate() {
    const select=$('orbitalsField');
    select.replaceChildren();
    for (const [i,field] of active.details.fields.entries()) {
      const option=document.createElement('option');
      option.value=String(i);
      option.textContent=field.name+(Number.isFinite(field.energy)?'（'+field.energy.toFixed(5)+' Eh）':'');
      select.append(option);
    }
    select.value=String(active.details.defaultField);
    const enabled=active.details.fields.length>0;
    $('orbitalsIso').disabled=!enabled;
    syncControls();
    if (enabled) $('orbitalsIso').value=String(displayField().isovalue);
  }
  function bounds(mesh) {
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for (const data of [mesh.positive,mesh.negative]) for (let i=0;i<data.length;i++) {
      const axis=i%3;
      min[axis]=Math.min(min[axis],data[i]);
      max[axis]=Math.max(max[axis],data[i]);
    }
    return Number.isFinite(min[0])?{min,max}:null;
  }
  function getMesh(state=MV.App?.getState()) {
    if (!$('orbitalsVisible')?.checked) return null;
    if (mode()==='iso') return isAttached(state) ? active.mesh : null;
    if (molecular.mesh?.mode!==mode() || periodic(state)||!matches(state,molecular.geometry)) return null;
    return molecular.mesh;
  }
  function extent(state,center) {
    const mesh=getMesh(state);
    if (!mesh?.bounds) return 0;
    const {min,max}=mesh.bounds;
    return 2*Math.hypot(...[center.x,center.y,center.z].map((value,i)=>Math.max(Math.abs(value-min[i]),Math.abs(value-max[i]))));
  }
  function center(state) {
    const mesh=getMesh(state);
    if (state?.atoms.length || !mesh?.bounds) return null;
    const xyz=mesh.bounds.min.map((value,i)=>(value+mesh.bounds.max[i])/2);
    return {x:xyz[0],y:xyz[1],z:xyz[2]};
  }
  function draw(renderer,origin,scale,width,height,mesh=getMesh(renderer.state)) {
    if (mesh) MV.OrbitalRenderer.draw(mesh,renderer,origin,scale,width,height,Number($('orbitalsOpacity').value)/100);
  }

  function redraw() {
    MV.App?.renderer()?.requestDraw();
  }
  function refresh(fit=false) {
    syncControls();
    redraw();
    return mode()==='iso'?refreshIso(fit):refreshMolecular(fit);
  }
  async function refreshIso(fit=false) {
    const volume=active;
    if (!volume?.details.fields.length) {
      message('CUBEまたはFCHKを読み込むと等値面を表示できます。');
      redraw();
      return;
    }
    if (!isAttached()) {
      message('座標が読み込み時と異なるため等値面を隠しています。元の座標に戻すと再表示できます。');
      return;
    }
    const field=Number($('orbitalsField').value), isovalue=Number($('orbitalsIso').value);
    const polarity=$('orbitalsPolarity')?.value||'both';
    // All input changes supersede the running request, even an invalid value.
    const sequence=++volume.sequence;
    volume.fitRequested ||= fit;
    if (volume.mesh) {
      volume.mesh=null;
      redraw();
    }
    if (!(isovalue>0 && Number.isFinite(isovalue))) {
      message('等値面の値は正の有限値で指定してください。',true);
      return;
    }
    // Coalesce edits while the worker owns a grid calculation. Only the most
    // recent field/value pair is submitted after the current request returns.
    if (volume.running) return;
    message('等値面を計算しています。');
    volume.running=true;
    try {
      const mesh=await volume.session.request('surface',{field,isovalue,polarity});
      if (volume!==active || sequence!==volume.sequence || mode()!=='iso') return;
      mesh.bounds=bounds(mesh);
      volume.mesh=mesh;
      if (!mesh.bounds) message('この等値では面がありません。値を小さくして確認してください。');
      else {
        const notes=[mesh.coarsened?'表示用に格子を間引きました':'',mesh.touchesBounds?'等値面が格子の端に達しています':''].filter(Boolean);
        const sign={both:'±',positive:'+',negative:'−'}[polarity];
        message(displayField().name+' の等値面 '+sign+isovalue+(notes.length?'（'+notes.join('。')+'）':''));
      }
      if (volume.fitRequested && mesh.bounds && isAttached()) {
        volume.fitRequested=false;
        MV.App.renderer()?.fit();
      } else redraw();
    } catch (error) {
      if (volume===active && sequence===volume.sequence && mode()==='iso') message(error.message,true);
    } finally {
      volume.running=false;
      if (volume===active && sequence!==volume.sequence && mode()==='iso') refreshIso();
    }
  }

  async function refreshMolecular(fit=false) {
    const state=displayed(), current=mode(), sequence=++molecular.sequence;
    molecular.fitRequested ||= fit;
    molecular.mesh=null;
    const legend=$('orbitalsColorLegend');
    if (legend) legend.hidden=true;
    redraw();
    if (!state?.atoms.length || periodic(state)) {
      message('vdW面とSASには非周期の分子構造が必要です。',true);
      return;
    }
    const esp=$('orbitalsColor')?.value==='esp';
    if (esp && !canColorEsp(state)) {
      message('座標が対応するESPのCUBEを読み込み、データ列を選んでください。',true);
      return;
    }
    const probe=$('orbitalsProbe')?.valueAsNumber??1.4, spacing=$('orbitalsSpacing')?.valueAsNumber??0.28;
    if (molecular.running) return;
    const name=current==='sas'?'SAS（プローブ中心）':'van der Waals面';
    message(name+'を計算しています。');
    molecular.running=true;
    const geometry=signature(state);
    const session=esp?active.session:(geometrySession ||= workerSession());
    const atoms=state.atoms.map(({element,x,y,z})=>({element,x,y,z}));
    const field=Number($('orbitalsField').value);
    try {
      const mesh=await session.request('molecular',{atoms,mode:current,probe,spacing,esp,field});
      if (sequence!==molecular.sequence || mode()!==current) return;
      if (!matches(displayed(),geometry) || (esp && !canColorEsp(displayed()))) {
        message('計算中に座標が変わりました。現在の構造から再計算してください。');
        return;
      }
      mesh.bounds=bounds(mesh);
      molecular.mesh=mesh;
      molecular.geometry=geometry;
      const notes=mesh.coarsened?[`格子間隔を${mesh.spacing.toFixed(2)} Åに調整`]:[];
      if (mesh.missingPotential) notes.push('CUBEの格子外は灰色');
      message(`${name}${current==='sas'?'（半径 '+probe+' Å）':''}${notes.length?'。'+notes.join('。'):''}`);
      if (legend && mesh.potential) {
        const range=mesh.potentialRange.toPrecision(3);
        legend.textContent=`ESP（CUBEの値）　赤 ${mesh.potentialRange?'−':''}${range}　白 0　青 ${mesh.potentialRange?'+':''}${range}`;
        legend.hidden=false;
      }
      if (molecular.fitRequested && mesh.bounds) {
        molecular.fitRequested=false;
        MV.App.renderer()?.fit();
      } else redraw();
    } catch (error) {
      if (sequence===molecular.sequence && mode()===current) message(error.message,true);
    } finally {
      molecular.running=false;
      if (sequence!==molecular.sequence && mode()!=='iso') refreshMolecular();
    }
  }

  async function openFile(file) {
    if (!canOpen(file)) throw Error('CUBE、FCHK（FCH/FCK）またはGaussian CHKを指定してください。');
    if (file.size>maxBytes || !file.size) throw Error('軌道ファイルは50 MiB以下にしてください。');
    if (MV.App.hasCoordinateDraft?.()) throw Error('座標の編集を適用するか、座標欄を再表示してから軌道ファイルを開いてください。');
    if (busy()) throw Error('計算が終わってから軌道ファイルを開いてください。');
    if (pendingOpen) throw Error('別の軌道ファイルを読み込んでいます。');
    show();
    message('軌道ファイルを読み込んでいます。');
    const app=MV.App, before=app.getState(), geometry=signature(before);
    const session=workerSession();
    pendingOpen=session;
    try {
      const {data,transfer}=await sourceFile(file);
      const details=await session.request('open',data,transfer);
      if (app.getState()!==before || !matches(app.getState(),geometry) || app.hasCoordinateDraft?.() || busy()) {
        throw Error('読み込み中に構造または計算条件が変わりました。軌道ファイルを再度選んでください。');
      }
      const next=structure(details,file.name,before.viewSettings);
      const documentId=global.crypto?.randomUUID?.() || ('orbital-'+Date.now()+'-'+(++documentSequence));
      next.metadata.orbitalDocumentId=documentId;
      active?.session.stop();
      active={session,details,documentId,geometry:signature(next),mesh:null,sequence:0,running:false,fitRequested:false};
      if ($('orbitalsMode')) $('orbitalsMode').value='iso';
      app.change('open orbitals',()=>next,true);
      populate();
      if (details.fields.length) {
        $('orbitalsVisible').checked=true;
        await refresh(true);
      } else message(details.notice || '軌道ファイルから座標を読み込みました。');
      app.setStatus(details.title || file.name);
    } catch (error) {
      if (active?.session!==session) session.stop();
      message(error.message,true);
      throw error;
    } finally {
      pendingOpen=null;
    }
  }

  function init() {
    if (!$('orbitalsDialog')) return;
    const select=$('orbitalsField'), file=$('orbitalsFile'), opacity=$('orbitalsOpacity');
    $('btnOrbitals').addEventListener('click',()=>{
      show();
      if (mode()!=='iso' && !getMesh() && $('orbitalsVisible')?.checked) refresh();
      else if (active?.details.fields.length && !isAttached()) {
        message('座標が読み込み時と異なるため等値面を隠しています。元の座標に戻すと再表示できます。');
      }
    });
    file.addEventListener('change',async ()=>{
      if (!file.files[0]) return;
      try { await openFile(file.files[0]); }
      catch (error) { message(error.message,true); }
      finally { file.value=''; }
    });
    select.addEventListener('change',()=>{
      const field=displayField();
      if (field) $('orbitalsIso').value=String(field.isovalue);
      refresh();
    });
    $('orbitalsIso').addEventListener('change',()=>refresh());
    $('orbitalsMode')?.addEventListener('change',()=>refresh(true));
    $('orbitalsPolarity')?.addEventListener('change',()=>refresh());
    $('orbitalsColor')?.addEventListener('change',()=>refresh());
    $('orbitalsProbe')?.addEventListener('change',()=>refresh());
    $('orbitalsSpacing')?.addEventListener('change',()=>refresh());
    $('orbitalsRebuild')?.addEventListener('click',()=>refresh());
    $('orbitalsVisible').addEventListener('change',()=>{
      if ($('orbitalsVisible').checked && !getMesh()) refresh();
      else redraw();
    });
    opacity.addEventListener('input',()=>{
      if ($('orbitalsOpacityValue')) $('orbitalsOpacityValue').textContent=opacity.value+'%';
      opacity.setAttribute('aria-valuetext',opacity.value+'%');
      redraw();
    });
  }

  MV.OrbitalsUI={canOpen,openFile,isAttached,getMesh,extent,center,draw};
  document.addEventListener('DOMContentLoaded',init);
})(window);
