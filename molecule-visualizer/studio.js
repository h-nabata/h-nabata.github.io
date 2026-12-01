/* Workspace features: periodic cells, trajectory editing and the 2D/3D bridge. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer, P=MV.Periodic, IO=MV.IO, M=MV.Model;
  const $=id=>document.getElementById(id), app=()=>MV.App, state=()=>app().getState();
  const drawingFormats={svg:'image/svg+xml',png:'image/png',pdf:'application/pdf',cdxml:'application/xml;charset=utf-8'};
  let ready=false, timer=null, axis=null, worker=null, jobId=0, pending=null, ketcherPromise=null, chemBusy=false;
  function message(text,error=false){app().setStatus(text,error);const target=$('chemMessage');if(target){target.textContent=text;target.classList.toggle('error',error);}}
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
  function cancelChem(){if(worker)worker.terminate();worker=null;if(pending){clearTimeout(pending.timeout);pending.reject(Error('3D生成を中止しました。'));pending=null;} $('chemCancel').disabled=true;}
  function convert(data,input,output,generate=false){
    if(pending)return Promise.reject(Error('変換中です。完了するか中止してください。'));
    return new Promise((resolve,reject)=>{
      const id=++jobId;worker=new Worker('./chem-worker.js?v=8');
      const finish=(err,result)=>{if(!pending||pending.id!==id)return;clearTimeout(pending.timeout);pending=null;worker.terminate();worker=null;$('chemCancel').disabled=true;err?reject(Error(err)):resolve(result);};
      pending={id,reject,timeout:setTimeout(()=>finish('変換が120秒を超えました。小さい分子でお試しください。'),120000)};
      worker.onmessage=e=>finish(e.data.error,e.data.result);worker.onerror=e=>finish(e.message||'化学エンジンを起動できません。');$('chemCancel').disabled=false;worker.postMessage({data,input,output,generate});
    });
  }
  async function ketcher(){
    if(!ketcherPromise)ketcherPromise=new Promise((resolve,reject)=>{const iframe=$('ketcherFrame');iframe.src='./vendor/ketcher/index.html';const start=Date.now(),poll=setInterval(()=>{const editor=iframe.contentWindow?.ketcher;if(editor){clearInterval(poll);resolve(editor);}else if(Date.now()-start>90000){clearInterval(poll);ketcherPromise=null;reject(Error('Ketcherを読み込めませんでした。再度開くかページを再読み込みしてください。'));}},200);});
    return ketcherPromise;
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
    $('chemSavePdf').hidden=!useReshiki;
    $('chemDrawingEngineHint').textContent=useReshiki?'ReShikiでの交換は分子構造が対象です。反応式や注釈を含む図にはKetcherを選んでください。':'';
  }
  async function openChem(){
    syncDrawingEngine();
    if(!$('chemDialog').open){
      $('chemDialog').showModal();message('Ketcherを準備しています…');
      await ketcher();message('描画、SMILESの入力、ファイルの読み込みができます。');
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
    const editor=await ketcher();
    let data;
    if(useReshiki){
      const ket=JSON.parse(await editor.getKet());
      const nodes=ket.root.nodes;
      if(!nodes.length||nodes.some(node=>ket[node.$ref]?.type!=='molecule')){
        throw Error('ReShikiでは分子構造を書き出せます。反応式や注釈を含む図はKetcherで保存してください。');
      }
      const mol=await editor.getMolfile('v3000');
      if(format==='cdxml'&&IO.parseMolToState(mol).atoms.some(atom=>atom.mol?.map)){
        throw Error('ReShikiのCDXML変換では原子マッピングが失われます。原子マッピングを含む構造はMOL V3000で保存してください。');
      }
      data=await reshikiConvert(mol,'mol',format);
    }else if(format==='cdxml')data=await editor.getCDXml();
    else data=await editor.generateImage(await editor.getKet(),{outputFormat:format});
    if(!data||data.size===0)throw Error(`${format.toUpperCase()}を作成できませんでした。描画内容を確認してください。`);
    download(data,`drawing.${format}`,drawingFormats[format]);
    message(`${format.toUpperCase()}を保存しました。`);
  }
  async function openCDXML(file){
    if(!file?.size||file.size>10*1024*1024)throw Error('空でない10 MiB以下のCDXMLを選んでください。');
    const useReshiki=$('chemDrawingEngine').value==='reshiki';
    const source=await file.text();
    const xml=new DOMParser().parseFromString(source,'application/xml');
    if(xml.documentElement.tagName!=='CDXML'||xml.querySelector('parsererror'))throw Error('CDXMLの書式を確認してください。');
    const editor=await ketcher();
    // Use the parsed document element without passing an external DTD to either converter.
    const drawing=new XMLSerializer().serializeToString(xml.documentElement);
    if(useReshiki){
      const annotations=[...xml.querySelectorAll('graphic')].some(graphic=>
        !graphic.matches('fragment > graphic[GraphicType="Symbol"][SymbolType="Absolute"]'));
      if(annotations||xml.querySelector('scheme, arrow, page > t, group > t')){
        throw Error('反応式や注釈を含むCDXMLはKetcherで開いてください。');
      }
    }
    const input=useReshiki?await reshikiConvert(drawing,'cdxml','mol'):drawing;
    if(!$('chemDialog').open)return;
    await editor.setMolecule(input);
    message(useReshiki?'CDXMLを2D描画に読み込みました。ReShikiで分子構造に変換しました。':'CDXMLを2D描画に読み込みました。');
  }
  async function openDrawingFile(file){await openChem();await openCDXML(file);}
  async function make3D(fromSmiles=false){
    if(chemBusy)throw Error('3D生成中です。完了するか中止してください。');
    const smiles=fromSmiles?$('smilesText').value.trim():null;
    if(fromSmiles&&!smiles)throw Error('SMILESを入力してください。');
    chemBusy=true;['chemTo3D','chemSmilesTo3D'].forEach(id=>$(id).disabled=true);
    try{
      message('水素を追加して3D座標を生成しています（UFF）。完了後すぐに描画へ反映します。');
      const input=fromSmiles?smiles:await(await ketcher()).getMolfile('v2000');
      if(!$('chemDialog').open)throw Error('3D生成を中止しました。');
      const result=await convert(input,fromSmiles?'smi':'mol','mol',true);
      // Import generated coordinates together with isotopes, stereo, radicals and mappings.
      const next=IO.parseMolToState(result);next.viewSettings={...state().viewSettings};next.metadata.title=fromSmiles?'SMILES → 3D':'Ketcher → 3D';next.metadata.sourceFormat=fromSmiles?'smiles':'ketcher';
      if(fromSmiles)next.metadata.sourceSmiles=smiles;
      $('chemDialog').close();app().change('SMILES / Ketcher 3D',()=>next,true);
      // Keep an unapplied draft available without hiding the newly generated coordinates.
      const box=$('dataText');if($('xyzEditStatus').textContent.includes('未適用')||$('xyzEditStatus').textContent.includes('編集中')){$('previousXYZDraft').value=box.value;$('previousXYZDraftPanel').hidden=false;}
      $('dataReset').click();app().renderer().renderState(state(),false);
      $('tab-atoms').click();$('viewer').scrollIntoView({block:'center'});message(`${next.atoms.length}原子（水素${next.atoms.filter(a=>a.element==='H').length}個）を描画へ反映しました。`+'UFFで初期3D座標を生成しました。XYZ欄で編集し、「保存 / 書き出し」からXYZを保存できます。');
    }finally{chemBusy=false;['chemTo3D','chemSmilesTo3D'].forEach(id=>$(id).disabled=false);}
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
    bind('chemReadSmiles',async()=>{await(await ketcher()).setMolecule($('smilesText').value.trim());message('SMILESを描画しました。');});
    bind('chemSmiles',async()=>{$('smilesText').value=await(await ketcher()).getSmiles();message('描画中の構造をSMILESに変換しました。');});
    bind('chemSaveSmiles',async()=>download(await(await ketcher()).getSmiles()+'\n','structure.smi'));
    bind('chemSaveMol',async()=>download(await(await ketcher()).getMolfile('v3000'),'drawing.mol'));
    bind('chemFrom3D',async()=>{
      const source=app().getDisplayedState();
      if(source.metadata.cell)throw Error('周期構造は分子を非周期構造として切り出してから描画してください。');
      const mol=IO.stateToMolV3000Text(source);
      const editor=await ketcher();await editor.setMolecule(mol);await editor.layout();
      message('分子を2Dに配置しました。推定結合を含む場合は結合次数・価数と立体配置を確認してください。');
    });
    bind('chemLayout',async()=>{await(await ketcher()).layout();message('2D配置を整えました。');});
    for(const [id,format] of [['chemSaveSvg','svg'],['chemSavePng','png'],['chemSavePdf','pdf'],['chemSaveCdxml','cdxml']]){
      bind(id,()=>saveDrawing(format));
    }
    $('chemDrawingEngine').addEventListener('change',syncDrawingEngine);
    bind('chemPickCdxml',()=>$('chemOpenCdxml').click());
    $('chemOpenCdxml').addEventListener('change',async event=>{
      const field=event.target,file=field.files?.[0];
      if(!file)return;
      field.value='';$('chemPickCdxml').disabled=true;
      try{await openCDXML(file);}catch(error){message(error.message,true);}
      finally{$('chemPickCdxml').disabled=false;}
    });
    bind('chemTo3D',()=>make3D());bind('chemSmilesTo3D',()=>make3D(true));bind('chemCancel',cancelChem);
    $('chemDialog').addEventListener('close',cancelChem);
    bind('sampleCrystal',()=>app().loadText('2\nNaCl primitive Lattice="0 2.82 2.82 2.82 0 2.82 2.82 2.82 0" pbc="T T T"\nNa 0 0 0\nCl 2.82 2.82 2.82\n'));
    // Axis constraints work on the canvas; text fields retain normal browser shortcuts.
    const renderer=app().renderer(),original=renderer.screenDeltaToWorld;
    renderer.screenDeltaToWorld=function(dx,dy,z){if(axis){const value=(dx-dy)/(this.currentScale||80);return {x:axis==='x'?value:0,y:axis==='y'?value:0,z:axis==='z'?value:0};}return original.call(this,dx,dy,z);};
    renderer.canvas.addEventListener('dblclick',e=>{const p=renderer.eventPoint(e),atom=renderer.pickAtom(p.x,p.y);if(atom){state().selectedAtomIds=new Set([atom.id]);$('btnSelectConnected').click();}});
    renderer.canvas.addEventListener('keydown',e=>{if(e.ctrlKey||e.metaKey||e.altKey)return;try{const key=e.key.toLowerCase();if(['x','y','z'].includes(key)){axis=axis===key?null:key;message(axis?`${axis.toUpperCase()}軸に移動を拘束（同じキーで解除）`:'移動拘束を解除');e.preventDefault();}else if(key==='escape'){axis=null;}else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageUp','PageDown'].includes(e.key)){e.preventDefault();const step=e.shiftKey?.1:.01;transform(atoms=>atoms.forEach(a=>{if(e.key==='ArrowLeft')a.x-=step;if(e.key==='ArrowRight')a.x+=step;if(e.key==='ArrowUp')a.y+=step;if(e.key==='ArrowDown')a.y-=step;if(e.key==='PageUp')a.z+=step;if(e.key==='PageDown')a.z-=step;}));}}catch(err){message(err.message,true);}});
    sync();
  }
  MV.Studio={init,sync,convert,allXYZ,frame,play,stop,openDrawingFile,clearAxis(){axis=null;}};
})(window);
