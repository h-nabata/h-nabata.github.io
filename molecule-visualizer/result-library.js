/* Collect validated geometries independently of the currently edited document. */
(function (global) {
  'use strict';
  const MV=global.MoleculeVisualizer, store=MV.ResultStore, archive=MV.ResultArchive;
  const $=id=>document.getElementById(id);
  const pageSize=100, preference='molecule-studio-results-auto';
  let rows=[], filtered=[], selected=null, group=null, page=0, revision=0, preview=null, warning='';
  let automatic=true;
  const formulaCache=new WeakMap();
  function element(tag,value){
    const node=document.createElement(tag);
    if(value!=null)node.textContent=value;
    return node;
  }
  function message(text,error=false){
    $('resultsStatus').textContent=text;
    $('resultsStatus').toggleAttribute('data-error',error);
  }
  function warn(error){
    warning='計算結果一覧に保存できませんでした。'+error.message;
    $('btnResults').toggleAttribute('data-warning',true);
    $('btnResults').title=warning;
    if($('resultsDialog').open)message(warning,true);
  }
  function uid(){
    return Array.from(global.crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  }
  function add(records,jobId){
    const groupId=/^[a-f0-9]{32}$/.test(jobId)?'job-'+jobId:'local-'+uid(),savedAt=Date.now();
    return store.add(records.map(r=>({...r,groupId,savedAt,id:groupId+':'+r.role+':'+r.index})));
  }
  // An archive/storage problem must never prevent applying or saving the job itself.
  async function capture(r,j,manual=false){
    if(!automatic&&!manual)return 0;
    try{return await add(MV.ResultExtract.extract(r,j),j.id);}
    catch(error){if(manual)throw error;warn(error);return 0;}
  }
  async function captureRelaxation(state,result){
    if(!automatic)return;
    try{await add([MV.ResultExtract.relaxation(state,result)]);}
    catch(error){warn(error);}
  }
  async function collectFinished(c,id){
    if(!automatic||!/^[a-f0-9]{32}$/.test(id))return;
    try{
      const saved=await MV.EngineUI.request(c,'/api/jobs/'+id);
      if(saved?.result&&saved.id===id&&MV.EngineUI.getConnection()?.info===c.info)
        await MV.EngineUI.collectSaved(saved);
    }catch(error){warn(error);}
  }
  function formula(row){
    if(formulaCache.has(row))return formulaCache.get(row);
    const counts=new Map();
    for(const symbol of row.symbols)counts.set(symbol,(counts.get(symbol)||0)+1);
    const rank=s=>counts.has('C')?(s==='C'?0:s==='H'?1:2):2;
    const value=Array.from(counts.keys()).sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b))
      .map(symbol=>symbol+(counts.get(symbol)>1?counts.get(symbol):'')).join('');
    formulaCache.set(row,value);
    return value;
  }
  const modes={optimize:'MIN',ts:'TS最適化',cineb:'CI-NEB',neb:'NEB',perpendicular:'垂直緩和',irc:'IRC',
    dsafir:'DS-AFIR',afir:'AFIR-MIN',evaluate:'エネルギー評価',scan:'緩和スキャン',vibrations:'振動解析',md:'MD',relax:'構造を整える'};
  const mode=r=>r.mode==='lup'?(r.pathMethod==='string'?'String':'CI-String'):Object.hasOwn(modes,r.mode)?modes[r.mode]:r.mode;
  const energy=(e,digits=6)=>e==null?'—':e.toFixed(digits);
  const reasons={completed:'完了',evaluated:'評価済み',interrupted:'中断',failed:'計算失敗',cancelled:'中止',error:'計算失敗',
    step_limit:'未収束・上限',maxSteps:'未収束・上限',no_resolved_peak:'極大未確認',endpoint_not_minimum:'端点の極小未確認',
    unconnected:'未接続',connected:'接続済み',scan_node_unconverged:'未収束',timeLimit:'時間上限',stalled:'停滞'};
  function outcome(r){
    if(Object.hasOwn(reasons,r.reason))return reasons[r.reason];
    if(r.converged===true)return r.mode==='afir'?'人工力下で収束':'収束';
    return r.converged===false?'未収束':'判定なし';
  }
  const incomplete=r=>r.converged===false||['failed','cancelled','interrupted','error'].includes(r.reason);
  const byDate=(a,b)=>b.savedAt-a.savedAt||a.groupId.localeCompare(b.groupId)||a.index-b.index;
  function filter(){
    const search=$('resultsSearch').value.trim().toLowerCase(),kind=$('resultsFilter').value,sort=$('resultsSort').value;
    filtered=rows.filter(r=>{
      if(group&&r.groupId!==group)return false;
      if(kind==='ends'&&!['start','end'].includes(r.role))return false;
      if(kind==='peak'&&!['ci','peak'].includes(r.role))return false;
      if(kind==='minimum'&&r.mode!=='optimize'||kind==='ts'&&r.mode!=='ts'||kind==='incomplete'&&!incomplete(r))return false;
      return !search||[r.title,formula(r),r.roleLabel,r.engine,r.method,mode(r),r.mode,r.note].join(' ').toLowerCase().includes(search);
    });
    if(sort==='low'||sort==='high')filtered.sort((a,b)=>{
      if(a.energyEV==null||b.energyEV==null)return (a.energyEV==null)-(b.energyEV==null)||byDate(a,b);
      return (sort==='low'?1:-1)*(a.energyEV-b.energyEV)||byDate(a,b);
    });
    else if(sort==='title')filtered.sort((a,b)=>a.title.localeCompare(b.title,'ja')||byDate(a,b));
    else filtered.sort(byDate);
  }
  function detail(row){
    selected=row||null;
    $('resultsDetails').hidden=!row;
    $('resultsReset').hidden=!row;
    $('resultsFormula').textContent=row?formula(row)+' · '+row.symbols.length+'原子':'';
    $('resultsHint').textContent=row?'ドラッグで回転 · ホイールやピンチで拡大縮小':'行を選択すると3D構造を表示します';
    try{preview?.show(row);}catch(error){message('3D表示に失敗しました。'+error.message,true);}
    if(!row)return;
    const fieldName=$('resultsName');
    if(document.activeElement!==fieldName||fieldName.dataset.id!==row.id)fieldName.value=row.title;
    fieldName.dataset.id=row.id;
    $('resultsEnergy').textContent=row.energyEV==null?'物理エネルギーなし':energy(row.energyEV,9)+' eV';
    const meta=$('resultsMeta');
    meta.replaceChildren();
    const field=(key,value)=>meta.append(element('dt',key),element('dd',value));
    const siblings=rows.filter(r=>r.groupId===row.groupId);
    $('resultsGroup').hidden=!group&&siblings.length<2;
    $('resultsGroup').textContent=group?'全構造に戻る':'同じ計算の構造';
    field('構造',row.roleLabel+(row.count>1?' · '+(row.index+1)+' / '+row.count:''));
    field('計算',[mode(row),row.engine,row.method!==row.engine?row.method:null].filter(Boolean).join(' · '));
    field('計算の状態',outcome(row)+(row.steps!=null?' · '+row.steps+'ステップ':''));
    if(row.fmax!=null)field('最大有効力',row.fmax.toPrecision(5)+' eV/Å');
    if(row.imaginaryCount!=null)field('有意な虚振動',row.imaginaryCount+'本');
    if(row.biasEV!=null)field('人工項 / 合計',energy(row.biasEV)+' / '+energy(row.totalEV)+' eV');
    const start=siblings.find(r=>r.role==='start');
    if(start&&start.energyEV!=null&&row.energyEV!=null&&row.role!=='start'&&row.mode===start.mode&&
       row.method===start.method&&row.engine===start.engine&&row.charge===start.charge&&
       row.multiplicity===start.multiplicity&&row.symbols.join(',')===start.symbols.join(','))
      field('始点との差',energy(row.energyEV-start.energyEV)+' eV');
    field('電荷 / 多重度',row.charge+' / '+row.multiplicity+(row.cell?' · 周期セルあり':''));
    field('保存日時',new Date(row.savedAt).toLocaleString('ja-JP'));
    if(row.note)field('メモ',row.note);
  }
  function render(preferred=selected?.id){
    filter();
    const index=filtered.findIndex(r=>r.id===preferred);
    page=index<0?Math.min(page,Math.max(0,Math.ceil(filtered.length/pageSize)-1)):Math.floor(index/pageSize);
    const first=page*pageSize,visible=filtered.slice(first,first+pageSize);
    const current=index<0?visible[0]:filtered[index];
    const body=$('resultsRows');
    body.replaceChildren();
    for(const row of visible){
      const tr=element('tr'),name=element('td'),info=element('td',mode(row)),value=element('td',energy(row.energyEV));
      const nameText=['構造','無題の構造',''].includes(row.title)?formula(row):row.title;
      const select=element('button',nameText);
      select.type='button';
      name.append(select,element('small',row.roleLabel));
      const state=element('small',outcome(row));
      state.toggleAttribute('data-warn',incomplete(row));
      info.append(state);
      value.append(element('small',row.method||row.engine));
      tr.dataset.role=row.role;
      tr.setAttribute('aria-selected',String(row===current));
      tr.append(name,info,value);
      tr.onclick=()=>{
        for(const other of body.children)other.setAttribute('aria-selected',String(other===tr));
        detail(row);
      };
      body.append(tr);
    }
    $('resultsClear').textContent=filtered.length===rows.length?'全件削除':'該当する'+filtered.length+'件を削除';
    $('resultsCount').textContent=(filtered.length===rows.length?rows.length:filtered.length+' / '+rows.length)+'件';
    $('resultsEmpty').hidden=!!visible.length;
    $('resultsEmpty').firstElementChild.textContent=rows.length?'条件に一致する構造はありません':'保存された構造はありません';
    $('resultsEmpty').querySelector('p').hidden=!!rows.length;
    $('resultsSample').hidden=!!rows.length;
    $('resultsPage').textContent=visible.length?(first+1)+'–'+(first+visible.length)+' / '+filtered.length+'件':'0件';
    $('resultsPrev').hidden=$('resultsNext').hidden=filtered.length<=pageSize;
    $('resultsPrev').disabled=!page;
    $('resultsNext').disabled=first+pageSize>=filtered.length;
    for(const key of ['resultsCSV','resultsJSON','resultsClear'])$(key).disabled=!filtered.length;
    detail(current);
  }
  function resetFilters(){
    group=null;page=0;
    $('resultsSearch').value='';
    $('resultsFilter').value='all';
    $('resultsSort').value='date';
  }
  async function refresh(preferred=selected?.id){
    const v=++revision;
    try{
      const open=$('resultsDialog').open;
      const list=open?await store.all():null;
      const n=open?list.length:await store.count();
      if(v!==revision)return;
      $('resultsBadge').hidden=!n;
      $('resultsBadge').textContent=n>999?'999+':n;
      if(store.temporary()){
        $('resultsStorage').setAttribute('data-error','');
        $('resultsStorage').textContent='このブラウザには一部または全部の結果を保存できません。ページを閉じる前にJSONで保存してください。';
        $('btnResults').toggleAttribute('data-warning',true);
        $('btnResults').title=$('resultsStorage').textContent;
      }
      if(open&&$('resultsDialog').open){
        rows=list;
        if(group&&!rows.some(r=>r.groupId===group))group=null;
        render(preferred);
      }
    }catch(error){warn(error);}
  }
  async function open(id){
    if(!$('resultsDialog').open){
      resetFilters();
      $('resultsDialog').showModal();
      message(warning,!!warning);
      try{preview=MV.ResultPreview.create($('resultsPreview'));}
      catch(error){message('3D表示を開始できません。'+error.message,true);}
    }
    await refresh(id);
  }
  async function importText(text){
    const records=archive.parse(text);
    const added=await store.add(records,{importing:true});
    resetFilters();
    await open(records[0].id);
    message(added+'件を追加しました。登録済み '+(records.length-added)+'件。');
  }
  function isArchive(text){
    if(!text.includes(archive.FORMAT))return false;
    try{return JSON.parse(text.replace(/^\uFEFF/,'')).format===archive.FORMAT;}
    catch{return false;}
  }
  async function importFile(files){
    try{
      if(files.length!==1)throw Error('JSONを1ファイルずつ選択してください。');
      const file=files[0];
      if(file.size>archive.MAX_BYTES)throw Error('ファイルの上限は32 MiBです。');
      await importText(await file.text());
    }catch(error){message('読み込めませんでした。'+error.message,true);}
  }
  function download(csv){
    try{
      const text=csv?archive.csv(filtered):archive.stringify(filtered);
      const blob=new Blob([text],{type:csv?'text/csv;charset=utf-8':'application/json'});
      const link=element('a');
      link.href=URL.createObjectURL(blob);
      link.download='molecule-results-'+new Date().toISOString().slice(0,10)+(csv?'.csv':'.json');
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      message(filtered.length+'件を書き出しました。'+(csv?'CSVは表計算用です。3D構造の再読込にはJSONを使ってください。':''));
    }catch(error){message(error.message+' 件数を絞り込んでから再度お試しください。',true);}
  }
  async function remove(records){
    if(!records.length||!global.confirm('計算結果一覧から'+records.length+'件を削除します。計算エンジンの履歴は保持されます。よろしいですか？'))return;
    try{await store.remove(records.map(r=>r.id));message(records.length+'件を削除しました。');}
    catch(error){message(error.message,true);}
  }
  function init(){
    if(!$('resultsDialog'))return;
    try{automatic=global.localStorage.getItem(preference)!=='off';}catch{}
    $('resultsAuto').checked=automatic;
    global.addEventListener('storage',event=>{
      if(event.key===preference||event.key===null){
        automatic=event.newValue!=='off';$('resultsAuto').checked=automatic;
      }
    });
    $('resultsAuto').onchange=e=>{
      automatic=e.target.checked;
      try{global.localStorage.setItem(preference,automatic?'on':'off');}
      catch{message('自動追加の設定は、このタブを閉じるまで有効です。');}
    };
    $('btnResults').onclick=()=>open();
    $('engineResults').onclick=async()=>{
      const j=MV.EngineUI.getResult();
      try{
        if(!j)return await open();
        const records=MV.ResultExtract.extract(j.result,j);
        await add(records,j.id);
        await open('job-'+j.id+':'+records[0].role+':'+records[0].index);
      }catch(error){await open();message(error.message,true);}
    };
    $('resultsClose').onclick=()=>$('resultsDialog').close();
    $('resultsDialog').addEventListener('close',()=>{
      if($('resultsDialog').open)return;
      revision++;
      preview?.destroy();preview=null;rows=[];filtered=[];selected=null;
      $('resultsRows').replaceChildren();$('resultsMeta').replaceChildren();
    });
    $('resultsReset').onclick=()=>preview?.reset();
    $('resultsSearch').oninput=$('resultsFilter').onchange=$('resultsSort').onchange=()=>{
      page=0;group=null;render(null);
    };
    $('resultsGroup').onclick=()=>{
      const next=group?null:selected?.groupId;
      resetFilters();group=next;render();
    };
    $('resultsPrev').onclick=()=>{page--;render(null);};
    $('resultsNext').onclick=()=>{page++;render(null);};
    $('resultsImport').onclick=()=>$('resultsImportFile').click();
    $('resultsImportFile').onchange=async e=>{
      try{await importFile(e.target.files);}finally{e.target.value='';}
    };
    const dialog=$('resultsDialog');
    dialog.addEventListener('dragover',e=>{e.preventDefault();e.stopPropagation();dialog.classList.add('is-dragging');});
    dialog.addEventListener('dragleave',()=>dialog.classList.remove('is-dragging'));
    dialog.addEventListener('drop',e=>{
      e.preventDefault();e.stopPropagation();dialog.classList.remove('is-dragging');importFile(e.dataTransfer.files);
    });
    $('resultsJSON').onclick=()=>download(false);
    $('resultsCSV').onclick=()=>download(true);
    $('resultsName').onchange=async e=>{
      const row=selected,title=e.target.value.trim();
      if(!row||row.id!==e.target.dataset.id)return;
      if(!title||title===row.title){e.target.value=row.title;return;}
      try{row.title=title;await store.rename(row.id,title);}
      catch(error){message(error.message,true);refresh();}
    };
    $('resultsDelete').onclick=()=>remove([selected]);
    $('resultsClear').onclick=()=>remove(filtered);
    $('resultsOpenEditor').onclick=()=>{
      try{
        const next=MV.Model.createState(MV.ResultPreview.toFrame(selected));
        MV.EnergyProfile?.reset();
        MV.App.loadImportedState(next);
        for(const id of ['resultsDialog','engineDialog','jobHistoryDialog'])if($(id).open)$(id).close();
      }catch(error){message(error.message,true);}
    };
    store.onChange(()=>refresh());
    refresh();
  }
  MV.ResultLibrary={init,open,capture,captureRelaxation,collectFinished,importText,isArchive};
})(window);
