/* Workspace features: periodic cells, trajectory editing and the 2D/3D bridge. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer, P=MV.Periodic, IO=MV.IO, M=MV.Model;
  const $=id=>document.getElementById(id), app=()=>MV.App, state=()=>app().getState();
  const drawingFormats={svg:'image/svg+xml',png:'image/png',pdf:'application/pdf',cdxml:'application/xml;charset=utf-8'};
  const drawingControls=['chemEditorChoice','chemEditorSwap','chemSaveNative','smilesText',
    'chem3DMethod','chem3DCount','chem3DReuse','chemDrawingEngine','chemFrom3D','chemTo3D',
    'chemSmilesTo3D','chemPickCdxml','chemOpenCdxml','chemSaveCdxml','chemSaveMol','chemSaveSvg','chemSavePng',
    'chemSavePdf','chemReadSmiles','chemSmiles','chemSaveSmiles'];
  let ready=false, timer=null, axis=null, generationAbort=null, chemBusy=false;
  let drawingEditor='ketcher', drawingBusy=false, synchronizedDrawings=null, drawingSession=0, drawingMessageVersion=0;
  const drawingSessionOpen=session=>$('chemDialog').open&&drawingSession===session;
  function message(text,error=false){app().setStatus(text,error);const target=$('chemMessage');if(target){drawingMessageVersion++;target.textContent=text;target.classList.toggle('error',error);}}
  function bind(id,fn){$(id).addEventListener('click',async()=>{try{if(['btnCell','cellApply','cellWrap','cellSuper','cellSlab'].includes(id))app().useDisplayedStructure();await fn();}catch(e){if($('cellDialog').open)$('cellMessage').textContent=e.message;message(e.message,true);}});}
  function download(data,name,type='text/plain;charset=utf-8'){const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function readNumbers(id,n){const values=$(id).value.trim().split(/[\s,]+/).map(Number);if(values.length!==n||values.some(x=>!Number.isFinite(x)))throw Error(`${n}個の数値を入力してください。`);return values;}
  function sync(){
    if(!ready)return;
    const s=state(),c=s.metadata.cell,frames=s.metadata.trajectory||[];
    MV.EnergyProfile?.sync();
    $('cellStatus').textContent=c?`周期境界 ${c.pbc.map((x,i)=>x?'abc'[i]:'—').join('')} · ${Math.abs(determinant(c.vectors)).toFixed(3)} Å³`:'非周期構造';
    const md=s.metadata.externalCalculation,readout=$('mdFrameReadout');
    readout.hidden=md?.mode!=='md'||!Number.isFinite(md.timeFs);
    if(!readout.hidden){
      const values=[MV.MDUI.methodLabel(md)];
      for(const [key,unit] of [['timeFs','fs'],['temperatureK','K'],['volumeA3','Å³'],['pressureBar','bar']]){
        if(Number.isFinite(md[key]))values.push(Number(md[key].toPrecision(6))+' '+unit);
      }
      readout.textContent=values.filter(Boolean).join(' · ');
    }
    $('frameRange').max=Math.max(0,frames.length-1);$('frameRange').value=s.metadata.frameIndex||0;$('frameLabel').textContent=`${(s.metadata.frameIndex||0)+1} / ${frames.length||1}`;
    ['framePrev','frameNext','framePlay','frameRange','allFrames'].forEach(id=>$(id).disabled=frames.length<2);
    const chosen=c&&s.selectedAtomIds.size<=2?s.atoms.filter(a=>s.selectedAtomIds.has(a.id)):[];
    $('pbcMeasure').textContent=c&&chosen.length===2?`最小像距離 ${P.minimumImage(P.xyz(chosen[1]).map((x,i)=>x-P.xyz(chosen[0])[i]),c).distance.toFixed(5)} Å`:'周期系：2原子を選択すると最小像距離を表示';
    $('fractionalInfo').textContent=c&&chosen.length===1?'分率座標 '+P.fractional(P.xyz(chosen[0]),c).map(x=>x.toFixed(6)).join('  '):'';
  }
  function determinant(v){return v[0][0]*(v[1][1]*v[2][2]-v[1][2]*v[2][1])-v[0][1]*(v[1][0]*v[2][2]-v[1][2]*v[2][0])+v[0][2]*(v[1][0]*v[2][1]-v[1][1]*v[2][0]);}
  function stop(){if(timer)app().save?.();clearInterval(timer);timer=null;$('framePlay').textContent='▶ 再生';}
  function play(){
    stop();if((state().metadata.trajectory?.length||0)<2)return;
    $('framePlay').textContent='Ⅱ 停止';
    const advance=()=>{const frames=state().metadata.trajectory;if(!frames||frames.length<2)return stop();frame(((state().metadata.frameIndex||0)+1)%frames.length,true);};
    advance();timer=setInterval(advance,500);
  }
  function frame(index,playing=false){
    const s=state(),frames=s.metadata.trajectory;if(!frames||index<0||index>=frames.length)return;
    // A frame change is navigation. Its current edits are saved in the document.
    frames[s.metadata.frameIndex||0]=P.snapshot(s);
    const next=M.createState(frames[index]);next.metadata.trajectory=frames;next.metadata.frameIndex=index;next.viewSettings={...s.viewSettings};
    if(s.metadata.measurements)next.metadata.measurements=JSON.parse(JSON.stringify(s.metadata.measurements));
    const missing=MV.Measurements?MV.Measurements.transferSelection(s,next):0;
    app().setState(next,true,playing);if(missing)app().setStatus(`このフレームに存在しない選択原子${missing}個を除外しました。`,true);
  }
  function allXYZ(){const s=state(),frames=s.metadata.trajectory;if(!frames)return IO.stateToXYZText(app().getDisplayedState());return frames.map((f,i)=>IO.stateToXYZText(i===(s.metadata.frameIndex||0)?s:M.createState(f))).join('');}
  function transform(fn){if(!state().selectedAtomIds.size)throw Error('原子を選択してください。');app().change('transform',s=>{const atoms=s.atoms.filter(a=>s.selectedAtomIds.has(a.id));fn(atoms);});}
  function rotateSelection(){const [degrees]=readNumbers('rotationAngle',1),axis=$('rotationAxis').value,angle=degrees*Math.PI/180;transform(atoms=>{const center=[0,1,2].map(i=>atoms.reduce((sum,a)=>sum+P.xyz(a)[i],0)/atoms.length),j=axis==='x'?1:axis==='y'?2:0,k=(j+1)%3;atoms.forEach(a=>{const v=P.xyz(a).map((x,i)=>x-center[i]),b=v[j];v[j]=b*Math.cos(angle)-v[k]*Math.sin(angle);v[k]=b*Math.sin(angle)+v[k]*Math.cos(angle);[a.x,a.y,a.z]=v.map((x,i)=>x+center[i]);});});}
  const {convert}=MV.DrawingGeneration;
  const identify=mols=>convert(mols,'mol','can',false,true);
  function finishGeneration(controller){
    // A cancelled editor export may finish after the user started a new job.
    if(controller!==generationAbort)return;
    generationAbort=null;chemBusy=false;$('chemCancel').disabled=true;syncDrawingEngine();
  }
  function cancelChem(){
    const controller=generationAbort;
    controller?.abort();
    MV.DrawingGeneration.cancel();
    if(controller){
      finishGeneration(controller);
      if($('chemDialog').open)message('3D生成を中止しました。');
    }
  }
  const otherEditor=()=>drawingEditor==='ketcher'?'reshiki':'ketcher';
  const nativeFormat=()=>drawingEditor==='ketcher'?'ket':'rsk';
  function currentEditor(){return MV.DrawingEditors.get(drawingEditor);}
  function showDrawingEditor(kind){
    $('ketcherFrame').hidden=kind!=='ketcher';
    $('reshikiEditorHost').hidden=kind!=='reshiki';
  }
  function reshikiConnection(){
    const connection=MV.EngineUI?.getConnection();
    return connection?.info?.reshikiDrawing?connection:null;
  }
  function syncDrawingEngine(){
    const select=$('chemDrawingEngine');
    const available=Boolean(reshikiConnection());
    select.querySelector('option[value="reshiki"]').disabled=!available;
    if(!available)select.value='ketcher';
    const useReshiki=select.value==='reshiki';
    const busy=drawingBusy||chemBusy;
    for(const id of drawingControls)$(id).disabled=busy;
    $('chemEditorSwap').textContent=MV.DrawingEditors.names[otherEditor()]+'で続きを編集';
    $('chemSaveNative').textContent=nativeFormat().toUpperCase()+'を保存';
    const method=$('chem3DMethod'),capability=MV.DrawingGeneration.localCapability();
    const supported=capability?.method==='ETKDGv3';
    method.querySelector('option[value="rdkit"]').disabled=!supported;
    if(!supported)method.value='browser';
    const local=method.value==='rdkit';
    $('chem3DCountLabel').hidden=!local;
    $('chem3DCount').max=capability?.maxConformers??32;
    $('chem3DReuseLabel').hidden=local;
    $('chem3DHint').textContent=local?
      '接続中のローカルエンジンでETKDGv3の配座を生成し、MMFF94sまたはUFFで緩和します。収束した候補のうちエネルギーが最も低い構造を優先します。':
      'ブラウザ内でOpen Babel（MMFF94またはUFF）を使います。'+(supported?'':'配座探索にはRDKitを導入したbridge.py 1.26.0以降への接続が必要です。');
    $('ketcherFrame').inert=busy;
    $('reshikiEditorHost').inert=busy;
    $('chemLayout').disabled=busy||drawingEditor==='reshiki';
    $('chemLayout').title=drawingEditor==='reshiki'?'ReShiki内のClean upを使います。':'';
    $('chemEditorHint').hidden=drawingEditor!=='reshiki';
    $('chemSavePdf').hidden=!useReshiki&&drawingEditor!=='reshiki';
    $('chemDrawingEngineHint').textContent=useReshiki?'ローカル変換は分子構造が対象です。反応式や注釈を含む図には編集中のエディタを選んでください。':'';
  }
  async function openChem(){
    syncDrawingEngine();
    if(!$('chemDialog').open){
      const session=++drawingSession;
      $('chemDialog').showModal();
      const kind=drawingEditor;
      message(`${MV.DrawingEditors.names[kind]}を準備しています…`);
      const version=drawingMessageVersion;
      const awaitingEditor=()=>drawingSessionOpen(session)&&drawingEditor===kind&&drawingMessageVersion===version&&!drawingBusy&&!chemBusy;
      try{await currentEditor();}
      catch(error){if(awaitingEditor())message(error.message,true);return;}
      if(awaitingEditor())message('描画、SMILESの入力、ファイルの読み込みができます。');
    }
  }
  function reportImport(text,result){
    const warnings=result?.warnings;
    message(warnings?.length?`${text} ${warnings.join(' / ')}`:text);
  }
  async function drawingOperation(run){
    if(drawingBusy||chemBusy)throw Error('描画の処理が終わってから操作してください。');
    drawingBusy=true;syncDrawingEngine();
    try{return await run();}
    finally{drawingBusy=false;syncDrawingEngine();}
  }
  async function switchDrawingEditor(target){
    if(target===drawingEditor)return;
    const session=drawingSession;
    try{
      await drawingOperation(async()=>{
        const sourceKind=drawingEditor,name=MV.DrawingEditors.names[target];
        message(`${name}を準備しています…`);
        // A slow or failed first load must not block the other editor.
        if(!MV.DrawingEditors.hasStarted(sourceKind)){
          showDrawingEditor(target);
          await MV.DrawingEditors.get(target);
          if(!drawingSessionOpen(session))return;
          drawingEditor=target;
          message(`${name}に切り替えました。`);
          return;
        }
        const source=await currentEditor();
        const sourceSnapshot=await source.snapshot(), sourceInfo=await source.inspect(sourceSnapshot);
        if(!drawingSessionOpen(session))return;
        showDrawingEditor(target);
        const destination=await MV.DrawingEditors.get(target);
        const targetSnapshot=await destination.snapshot();
        if(!drawingSessionOpen(session))return;
        const targetSynchronized=synchronizedDrawings?.[target]===targetSnapshot;
        const alreadySynchronized=targetSynchronized&&synchronizedDrawings[sourceKind]===sourceSnapshot;
        if(alreadySynchronized||(sourceInfo.empty&&!targetSynchronized)){
          if(sourceInfo.empty)synchronizedDrawings=null;
          drawingEditor=target;
          message(`${name}に切り替えました。`);
          return;
        }
        const {empty}=await destination.inspect(targetSnapshot);
        if(!empty&&!targetSynchronized&&
            !global.confirm(`${name}に別の編集中の図があります。現在の図を引き継いで置き換えますか？`)){
          message('切り替えを中止しました。');return;
        }
        const transfer=sourceInfo.empty?null:await MV.DrawingTransfer.prepare(source,sourceInfo);
        if(!drawingSessionOpen(session))return;
        let result;
        try{
          if(transfer)result=await destination.load(transfer.data,transfer.format);
          else if(!empty)await destination.clear();
          if(!drawingSessionOpen(session))throw Error('切り替えを中止しました。');
          const received=await destination.snapshot();
          const receivedInfo=await destination.inspect(received);
          if(transfer){
            const contents=await MV.DrawingTransfer.prepare(destination,receivedInfo,transfer.format);
            if(!drawingSessionOpen(session))throw Error('切り替えを中止しました。');
            if(!await MV.DrawingTransfer.equivalent(transfer,contents,identify)){
              throw Error('結合・立体配置・原子属性または注釈を引き継げなかったため、元の描画を保持しました。');
            }
          }else if(!receivedInfo.empty){
            throw Error('切り替え先の図を空にできませんでした。');
          }
          if(!drawingSessionOpen(session))throw Error('切り替えを中止しました。');
          synchronizedDrawings={[sourceKind]:sourceSnapshot,[target]:received};
          const count=transfer?.records.reduce((n,r)=>n+r.state.atoms.length,0);
          $('chemTransferStatus').textContent=transfer?
            `前回の転送　${MV.DrawingEditors.names[sourceKind]} → ${name}（${transfer.format.toUpperCase()}、${count}原子）`:
            '両方の図を空にしました。';
        }catch(error){
          if(await destination.snapshot().catch(()=>null)!==targetSnapshot)await destination.restore(targetSnapshot);
          throw error;
        }
        drawingEditor=target;
        reportImport(transfer?`${name}に切り替えました。構造式を引き継ぎました。`:`${name}に切り替えました。`,result);
      });
    }finally{
      $('chemEditorChoice').value=drawingEditor;
      showDrawingEditor(drawingEditor);
    }
  }
  async function reshikiConvert(data,from,to){
    const connection=reshikiConnection();
    if(!connection)throw Error('ReShikiを設定したローカルエンジンに接続してください。');
    const result=await MV.EngineUI.request(connection,'/api/drawings/reshiki',{data,from,to},45000);
    if(typeof result.text==='string'&&result.text)return result.text;
    if(typeof result.base64==='string'&&result.base64)return Uint8Array.from(atob(result.base64),char=>char.charCodeAt(0));
    throw Error('ReShikiから変換データを受け取れませんでした。');
  }
  async function saveDrawing(format){
    const useReshiki=$('chemDrawingEngine').value==='reshiki';
    message(`${format.toUpperCase()}を作成しています。`);
    const editor=await currentEditor();
    let data;
    if(useReshiki){
      const info=await editor.inspect();
      if(info.empty||!info.molecules){
        throw Error('ローカル変換では分子構造を書き出せます。反応式や注釈を含む図には編集中のエディタを選んでください。');
      }
      const {mol}=await MV.DrawingTransfer.checkedMolecule(editor,info);
      if(format==='cdxml'&&info.mappings.length){
        throw Error('ReShikiのCDXML変換では原子マッピングが失われます。原子マッピングを含む構造はMOL V3000で保存してください。');
      }
      data=await reshikiConvert(mol,'mol',format);
    }else if(format==='cdxml')data=await editor.save('cdxml');
    else data=await editor.exportImage(format);
    if(!data||data.size===0||data.length===0)throw Error(`${format.toUpperCase()}を作成できませんでした。描画内容を確認してください。`);
    download(data,`drawing.${format}`,drawingFormats[format]);
    message(`${format.toUpperCase()}を保存しました。`);
  }
  async function replaceDrawing(editor,operation,session=drawingSession){
    const original=await editor.snapshot();
    if(!drawingSessionOpen(session))throw Error('読み込みを中止しました。');
    try{
      const result=await operation();
      if(!drawingSessionOpen(session))throw Error('読み込みを中止しました。');
      return result;
    }catch(error){
      if(await editor.snapshot().catch(()=>null)!==original)await editor.restore(original);
      throw error;
    }
  }
  async function readDrawingFile(file){
    const format=file.name.split('.').pop().toLowerCase();
    if(format==='cdxml')return openCDXML(file);
    if(!['ket','rsk','mol','rxn'].includes(format)||!file.size||file.size>10*1024*1024)
      throw Error('空でない10 MiB以下のKET、RSK、MOL、RXNまたはCDXMLを選んでください。');
    const session=drawingSession;
    const data=await file.text();
    const native=format==='ket'||format==='rsk';
    if(native){
      if(format!==nativeFormat())throw Error(`${format==='ket'?'Ketcher':'ReShiki'}に切り替えてから図を開いてください。`);
      let doc;
      try{doc=JSON.parse(data);}catch{}
      if(!(format==='ket'?Array.isArray(doc?.root?.nodes):Array.isArray(doc?.atoms)&&Array.isArray(doc?.bonds)))
        throw Error('エディタの保存形式を確認してください。');
    }else if(format==='mol'?!/^M\s+END/m.test(data):!/^\$RXN/.test(data.trimStart())){
      throw Error('構造式ファイルの形式を確認してください。');
    }
    const editor=await currentEditor();
    const result=await replaceDrawing(editor,()=>native?editor.restore(data):editor.load(data,format),session);
    reportImport(`${format.toUpperCase()}を2D描画に読み込みました。`,result);
  }
  async function exportSmiles(){
    const editor=await currentEditor();
    if(drawingEditor==='reshiki')return editor.save('smiles');
    const info=await editor.inspect();
    if(info.molecules&&info.mappings.length){
      const drawing=await MV.DrawingTransfer.checkedMolecule(editor,info);
      return MV.DrawingTransfer.mappedSmiles(drawing,identify);
    }
    return editor.save('smiles');
  }
  async function exportMol(){
    const editor=await currentEditor();
    const info=await editor.inspect();
    if(info.reaction)throw Error('反応式はCDXMLまたはエディタの保存形式で保存してください。');
    const raw=await editor.save('mol');
    if(info.molecules&&(info.mappings.some(value=>value>999)||raw.includes('MRV_IMPLICIT_H')))
      return (await MV.DrawingTransfer.checkedMolecule(editor,info,raw)).mol;
    return raw;
  }
  async function openCDXML(file){
    if(!file?.size||file.size>10*1024*1024)throw Error('空でない10 MiB以下のCDXMLを選んでください。');
    const session=drawingSession;
    const useReshiki=$('chemDrawingEngine').value==='reshiki';
    const xml=MV.DrawingTransfer.parseCDXML(await file.text());
    const editor=await currentEditor();
    const drawing=MV.DrawingTransfer.serializeCDXML(xml);
    if(useReshiki){
      const annotations=[...xml.querySelectorAll('graphic')].some(graphic=>
        !graphic.matches('fragment > graphic[GraphicType="Symbol"][SymbolType="Absolute"]'));
      if(annotations||xml.querySelector('scheme, arrow, page > t, group > t')){
        throw Error(`反応式や注釈を含むCDXMLは${MV.DrawingEditors.names[drawingEditor]}で開いてください。`);
      }
    }
    const input=useReshiki?await reshikiConvert(drawing,'cdxml','mol'):drawing;
    if(!drawingSessionOpen(session))return;
    const result=await replaceDrawing(editor,()=>editor.load(input,useReshiki?'mol':'cdxml'),session);
    reportImport(useReshiki?'CDXMLを2D描画に読み込みました。ReShikiで分子構造に変換しました。':'CDXMLを2D描画に読み込みました。',result);
  }
  async function openDrawingFile(file){await openChem();await drawingOperation(()=>openCDXML(file));}
  async function make3D(fromSmiles=false){
    if(drawingBusy||chemBusy)throw Error('描画や3D生成の処理が終わってから操作してください。');
    const smiles=fromSmiles?$('smilesText').value.trim():null;
    if(fromSmiles)MV.DrawingTransfer.checkSmiles(smiles);
    const session=drawingSession;
    const editorName=MV.DrawingEditors.names[drawingEditor];
    const local=$('chem3DMethod').value==='rdkit',count=Number($('chem3DCount').value);
    const controller=generationAbort=new AbortController();
    const guard=()=>{
      if(!drawingSessionOpen(session)||controller.signal.aborted)throw Error('3D生成を中止しました。');
    };
    chemBusy=true;syncDrawingEngine();$('chemCancel').disabled=false;
    try{
      message(local?'ローカルRDKitで配座を探索しています…':'水素を補い、ブラウザ内で3D座標を生成しています…');
      let source,input=smiles;
      if(!fromSmiles){
        const editor=await currentEditor();
        guard();
        const info=await editor.inspect();
        guard();
        const drawing=await MV.DrawingTransfer.checkedMolecule(editor,info);
        source=drawing.state;
        input=local?drawing.mol:MV.DrawingTransfer.molFor3D(drawing);
      }
      guard();
      const format=fromSmiles?'smi':'mol';
      const result=local?await MV.DrawingGeneration.local(input,format,count,controller.signal):
        await MV.DrawingGeneration.browser(input,format,$('chem3DReuse').checked);
      guard();
      const next=MV.DrawingTransfer.parseGeneratedMol(result.mol,smiles);
      if(!next.atoms.length)throw Error('3D座標を生成できませんでした。');
      if(source)MV.DrawingTransfer.keep3DMetadata(source,next);
      result.remember?.();
      next.viewSettings={...state().viewSettings};
      next.metadata.title=fromSmiles?'SMILES → 3D':`${editorName} → 3D`;
      next.metadata.sourceFormat=fromSmiles?'smiles':drawingEditor;
      if(fromSmiles)next.metadata.sourceSmiles=smiles;
      const details={method:result.method,forceField:result.forceField};
      const fields=local?['energyKcalMol','requested','embedded','converged','selectedConverged','seed','rdkitVersion']:
        ['attempts','refined','fragments','reused'];
      for(const field of fields)if(result[field]!==undefined)details[field]=result[field];
      next.metadata.generation3D=details;
      app().preserveCoordinateDraft();
      $('chemDialog').close();app().change('SMILES / 2D drawing to 3D',()=>next,true);
      $('dataReset').click();
      $('tab-atoms').click();$('viewer').scrollIntoView({block:'center'});
      const summary=local?
        `ETKDGv3で${result.embedded}配座を生成し、${result.converged}配座が収束しました。${result.forceField}で${result.energyKcalMol.toFixed(2)} kcal/mol。${result.selectedConverged?'':'未収束の初期構造です。'}`:
        `Open Babel（${result.forceField}）で生成した初期構造を${result.reused?'再利用しました。':'表示しました。'}`;
      message(`${next.atoms.length}原子（水素${next.atoms.filter(a=>a.element==='H').length}個）を描画へ反映しました。${summary}`);
    }catch(error){
      if(drawingSessionOpen(session)&&!controller.signal.aborted)message(error.message,true);
    }finally{
      finishGeneration(controller);
    }
  }
  function init(){
    ready=true;
    // Camera, display and sizing controls may be used throughout playback.
    // Moving atoms or leaving the viewer for coordinate editing still pauses playback.
    const viewControl=target=>target.closest('.mv-viewport-bar, #viewportTools, #viewerResizeHandle, #btnFullScreen')&&
      !target.closest('#btnCenterOrigin');
    document.querySelector('.mv-app').addEventListener('pointerdown',e=>{
      if(!timer||viewControl(e.target)||e.target.closest('.mv-trajectory'))return;
      // The canvas has already classified this gesture before it bubbles here.
      // Camera gestures (including two-finger pan/zoom) may span several frames.
      if(e.target.closest('#viewer')&&(!app().renderer().pointer||['rotate','roll','pan'].includes(app().renderer().pointer.action)))return;
      stop();
    });
    document.querySelector('.mv-app').addEventListener('keydown',e=>{
      if(!timer||viewControl(e.target))return;
      if(e.target.closest('#viewer')&&(['Shift','Control','Alt','Meta'].includes(e.key)||e.key.toLowerCase()==='r'&&!e.ctrlKey&&!e.metaKey&&!e.altKey))return;
      stop();
    });
    bind('btnCell',()=>{$('cellMessage').textContent='';const c=state().metadata.cell||P.cell([[10,0,0],[0,10,0],[0,0,10]]);$('cellVectors').value=c.vectors.map(r=>r.join(' ')).join('\n');['pbcA','pbcB','pbcC'].forEach((id,i)=>$(id).checked=c.pbc[i]);$('cellDialog').showModal();});
    bind('cellApply',()=>{const n=readNumbers('cellVectors',9),c=P.cell([n.slice(0,3),n.slice(3,6),n.slice(6)],['pbcA','pbcB','pbcC'].map(id=>$(id).checked));app().change('cell',s=>{if($('keepFractional').checked&&s.metadata.cell)s.atoms.forEach(a=>{[a.x,a.y,a.z]=P.cartesian(P.fractional(P.xyz(a),s.metadata.cell),c);});s.metadata.cell=c;},true);$('cellDialog').close();});
    bind('btnRemoveCell',()=>app().removeCell());
    bind('cellRemove',()=>{app().removeCell();$('cellDialog').close();});
    bind('cellWrap',()=>app().change('wrap',s=>{P.wrap(s);}));
    bind('cellSuper',()=>{app().change('supercell',s=>P.supercell(s,readNumbers('repeatCell',3)),true);$('cellDialog').close();});
    bind('cellSlab',()=>{
      const indices=readNumbers('slabIndices',3), layers=Number($('slabLayers').value), vacuum=Number($('slabVacuum').value);
      app().change('build slab',s=>MV.SurfaceBuilder.build(s,indices,layers,vacuum,$('slabPeriodic').checked),true);
      $('cellDialog').close();
      message('('+indices.join(' ')+') 面のスラブを作成しました。XZ・YZで側面を確認できます。');
    });
    bind('savePOSCAR',()=>download(P.toPOSCAR(app().getDisplayedState()),'POSCAR'));
    bind('allFrames',()=>download(allXYZ(),'trajectory.xyz'));
    bind('allFramesSDF',()=>{const s=state().metadata.trajectory?state():app().getDisplayedState(),frames=s.metadata.trajectory||[P.snapshot(s)];download(frames.map((f,i)=>IO.stateToSDFText(i===(s.metadata.frameIndex||0)?s:M.createState(f))).join(''),'structures.sdf');});
    bind('framePrev',()=>{stop();frame((state().metadata.frameIndex||0)-1);});bind('frameNext',()=>{stop();frame((state().metadata.frameIndex||0)+1);});
    $('frameRange').addEventListener('input',()=>{stop();frame(Number($('frameRange').value));});
    bind('framePlay',()=>timer?stop():play());
    bind('rotateSelection',rotateSelection);
    const studio=document.querySelector('.mv-app'), fullscreenButton=$('btnFullScreen');
    bind('btnFullScreen',async()=>{if(document.fullscreenElement)await document.exitFullscreen();else await studio.requestFullscreen();});
    document.addEventListener('fullscreenchange',()=>{
      const active=document.fullscreenElement===studio;
      fullscreenButton.setAttribute('aria-pressed',String(active));
      fullscreenButton.title=active?'全画面表示を終了':'全画面';
    });

    bind('btnKetcher',openChem);
    bind('chemEditorSwap',()=>switchDrawingEditor(otherEditor()));
    $('chem3DMethod').addEventListener('change',syncDrawingEngine);
    bind('chemSaveNative',()=>drawingOperation(async()=>{
      const snapshot=await(await currentEditor()).snapshot();
      download(snapshot,'drawing.'+nativeFormat(),'application/json;charset=utf-8');
    }));
    $('chemEditorChoice').addEventListener('change',async event=>{
      try{await switchDrawingEditor(event.target.value);}catch(error){message(error.message,true);}
    });
    bind('chemReadSmiles',()=>drawingOperation(async()=>{
      const smiles=$('smilesText').value.trim();
      if(!smiles)throw Error('SMILESを入力してください。');
      const session=drawingSession,editor=await currentEditor();
      reportImport('SMILESを描画しました。',await replaceDrawing(editor,()=>MV.DrawingTransfer.loadSmiles(editor,smiles,drawingEditor),session));
    }));
    bind('chemSmiles',()=>drawingOperation(async()=>{
      $('smilesText').value=await exportSmiles();
      message('描画中の構造をSMILESに変換しました。');
    }));
    bind('chemSaveSmiles',()=>drawingOperation(async()=>download(await exportSmiles()+'\n','structure.smi')));
    bind('chemSaveMol',()=>drawingOperation(async()=>download(await exportMol(),'drawing.mol')));
    bind('chemFrom3D',()=>drawingOperation(async()=>{
      const source=app().getDisplayedState();
      if(source.metadata.cell)throw Error('周期構造は分子を非周期構造として切り出してから描画してください。');
      const mol=IO.stateToMolV3000Text(source);
      const session=drawingSession,editor=await currentEditor();
      const result=await replaceDrawing(editor,async()=>{
        const loaded=await editor.load(mol,'mol');
        if(editor.layout)await editor.layout();
        return loaded;
      },session);
      const status=editor.layout?'分子を2Dに配置しました。':'3D構造をReShikiに読み込みました。2D配置を整えるには、ReShiki内のClean upを使います。';
      reportImport(status+' 推定結合を含む場合は結合次数と立体配置を確認してください。',result);
    }));
    bind('chemLayout',()=>drawingOperation(async()=>{await(await currentEditor()).layout();message('2D配置を整えました。');}));
    for(const [id,format] of [['chemSaveSvg','svg'],['chemSavePng','png'],['chemSavePdf','pdf'],['chemSaveCdxml','cdxml']]){
      bind(id,()=>drawingOperation(()=>saveDrawing(format)));
    }
    $('chemDrawingEngine').addEventListener('change',syncDrawingEngine);
    bind('chemPickCdxml',()=>$('chemOpenCdxml').click());
    $('chemOpenCdxml').addEventListener('change',async event=>{
      const field=event.target,file=field.files?.[0];
      if(!file)return;
      field.value='';
      try{await drawingOperation(()=>readDrawingFile(file));}catch(error){message(error.message,true);}
    });
    bind('chemTo3D',()=>make3D());bind('chemSmilesTo3D',()=>make3D(true));bind('chemCancel',cancelChem);
    $('chemDialog').addEventListener('close',()=>{if(!$('chemDialog').open)cancelChem();});
    bind('sampleCrystal',()=>app().loadText('2\nNaCl primitive Lattice="0 2.82 2.82 2.82 0 2.82 2.82 2.82 0" pbc="T T T"\nNa 0 0 0\nCl 2.82 2.82 2.82\n'));
    // Axis constraints work on the canvas; text fields retain normal browser shortcuts.
    const renderer=app().renderer(),original=renderer.screenDeltaToWorld;
    renderer.screenDeltaToWorld=function(dx,dy,z){if(axis){const value=(dx-dy)/(this.currentScale||80);return {x:axis==='x'?value:0,y:axis==='y'?value:0,z:axis==='z'?value:0};}return original.call(this,dx,dy,z);};
    renderer.canvas.addEventListener('dblclick',e=>{if(renderer.previewOnly)return;const p=renderer.eventPoint(e),atom=renderer.pickAtom(p.x,p.y);if(atom){state().selectedAtomIds=new Set([atom.id]);$('btnSelectConnected').click();}});
    renderer.canvas.addEventListener('keydown',e=>{if(e.ctrlKey||e.metaKey||e.altKey)return;try{const key=e.key.toLowerCase();if(['x','y','z'].includes(key)){axis=axis===key?null:key;message(axis?`${axis.toUpperCase()}軸に移動を拘束（同じキーで解除）`:'移動拘束を解除');e.preventDefault();}else if(key==='escape'){axis=null;}else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageUp','PageDown'].includes(e.key)){e.preventDefault();const step=e.shiftKey?.1:.01;transform(atoms=>atoms.forEach(a=>{if(e.key==='ArrowLeft')a.x-=step;if(e.key==='ArrowRight')a.x+=step;if(e.key==='ArrowUp')a.y+=step;if(e.key==='ArrowDown')a.y-=step;if(e.key==='PageUp')a.z+=step;if(e.key==='PageDown')a.z-=step;}));}}catch(err){message(err.message,true);}});
    sync();
  }
  MV.Studio={init,sync,convert,allXYZ,frame,play,stop,openDrawingFile,clearAxis(){axis=null;}};
})(window);
