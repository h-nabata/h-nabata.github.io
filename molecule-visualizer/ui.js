(function (global) {
  "use strict";

  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};
  const Model = MV.Model;
  const Bonding = MV.Bonding;
  const Geometry = MV.Geometry;
  const IO = MV.IO;
  const History = MV.History;
  const Renderer3DMol = MV.Renderer3DMol;
  const viewToggles = [
    ["btnToggleElement", "showElementLabels", "元素記号"],
    ["btnToggleIndex", "showIndexLabels", "原子番号"],
    ["btnToggleAxes", "showAxes", "XYZ座標軸"]
  ];

  const transparencyControls = [
    ["atomTransparency", "atomOpacity"],
    ["bondTransparency", "bondOpacity"]
  ];

  let state = Model.createState();
  let renderer = null;
  let history = new History(120);
  let editMode = "select";
  let moveMode = false;
  const drag = {
    active: false,
    lastClientX: 0,
    lastClientY: 0,
    scaleXY: 0.01,
    scaleZ: 0.01,
    mode: "xy"
  };
  let dragMoved = false;
  // A held bond-edit key owns one undo snapshot, regardless of OS repeat count.
  let bondKeyEdit = null;
  function bondKeyId(e) { return e.code || ({'<':',','>':'.'}[e.key] || e.key); }
  function finishBondKeyEdit() {
    if(!bondKeyEdit)return;
    bondKeyEdit=null;
    saveLocal();
  }

  function byId(id) { return document.getElementById(id); }
  const displayPreferenceKey='molecule-studio-display-v1';
  let displayPreferences={};
  function saveDisplayPreference(id){
    displayPreferences[id]=byId(id).checked;
    try{localStorage.setItem(displayPreferenceKey,JSON.stringify(displayPreferences));}catch(error){/* Display still works when browser storage is unavailable. */}
  }
  function restoreDisplayPreferences(){
    try{const saved=JSON.parse(localStorage.getItem(displayPreferenceKey));if(saved&&typeof saved==='object'&&!Array.isArray(saved))displayPreferences=saved;}catch(error){/* Use defaults for unavailable or invalid storage. */}
    for(const id of ['engineLive','afirLive','xyzHeader'])byId(id).checked=typeof displayPreferences[id]==='boolean'?displayPreferences[id]:true;
    for(const id of ['engineLive','afirLive'])byId(id).addEventListener('change',()=>saveDisplayPreference(id));
  }
  function setStatus(msg, error) { const el = byId("statusBadge"); if (el) { el.textContent = msg; el.classList.toggle("error",Boolean(error)); } if(byId("exportDialog")?.open) byId("exportMessage").textContent=msg; }
  function report(error) { const message=error.message||String(error); setStatus(message,true); if(byId("importDialog").open)byId("importError").textContent=message; if(byId("fragDialog").open)byId("fragmentError").textContent=message; }
  function numberInput(id, min=-1e6, max=1e6) {const el=byId(id), value=Number(el.value);if(el.value.trim()==="" || !Number.isFinite(value) || value<min || value>max)throw Error("数値が空欄または範囲外です。");return value;}
  function additive(event){return Boolean(event&&(event.ctrlKey||event.metaKey||event.shiftKey))||byId("multiSelect").checked;}
  const projectKey='molecule-studio-v1';
  let saveTimer, savePending=false, lastSavedProject=null, restoreFailed=false;
  function warnSaveConflict(){
    const status=byId('saveState');
    status.setAttribute('data-error','');
    status.textContent=restoreFailed?'前回の構造を復元できず、自動保存を停止しました。':
      '別のタブで保存内容が変わったため、自動保存を停止しました。';
    const button=document.createElement('button');
    button.type='button';button.className='mv-btn';button.textContent='このタブの構造で上書き';
    button.addEventListener('click',()=>{
      if(global.confirm('この端末の自動保存データを、現在の入力構造で置き換えますか？ 未適用の座標編集は含まれません。'))flushSave(true);
    });
    status.appendChild(button);
  }
  function flushSave(overwrite=false){
    clearTimeout(saveTimer);
    if(!overwrite&&!savePending&&!dragMoved)return;
    const status=byId('saveState');
    try{
      // The storage event can arrive after a scheduled save or pagehide.
      // Compare the actual value immediately before writing as well.
      const next=IO.stateToProjectText(state),current=localStorage.getItem(projectKey);
      if(!overwrite&&(restoreFailed||(current!==lastSavedProject&&current!==next))){
        warnSaveConflict();
        return;
      }
      if(current!==next)localStorage.setItem(projectKey,next);
      lastSavedProject=next;restoreFailed=false;savePending=false;
      status.textContent='この端末に保存済み';
      status.removeAttribute?.('data-error');
    }catch(error){
      status.textContent='自動保存できません。ファイルで保存してください。';
      status.setAttribute('data-error','');
    }
  }
  function saveLocal(){
    clearTimeout(saveTimer);
    savePending=true;
    if(!bondKeyEdit)saveTimer=setTimeout(flushSave,350);
  }
  function syncViewControls(){
    for(const [id,key] of viewToggles)byId(id)?.setAttribute("aria-pressed",String(Boolean(state.viewSettings[key])));
    byId("styleSelect").value=state.viewSettings.style;
    const cartoonControls=byId("cartoonControls");
    if(cartoonControls&&MV.Cartoon){
      cartoonControls.hidden=!MV.Cartoon.prepare(getDisplayedState().atoms);
      byId("cartoonMode").value=state.viewSettings.cartoonMode||"overlay";
    }
    for(const [id,key] of transparencyControls){
      const input=byId(id);
      if(!input)continue;
      const percent=Math.round(100*(1-state.viewSettings[key]));
      input.value=String(percent);
      input.setAttribute("aria-valuetext",percent+"%");
      byId(id+"Value").textContent=percent+"%";
    }
  }
  function syncUI(updateXYZ=true){
    const selected=selectedAtoms();byId("structureStats").textContent=`${state.atoms.length} 原子 · ${state.bonds.length} 結合`;
    if(document.activeElement!==byId("structureTitle"))byId("structureTitle").value=state.metadata.title||"無題の構造";
    byId("selectionSummary").textContent=selected.length ? `選択順: ${selected.slice(0,8).map(atomLabel).join(" → ")}${selected.length>8?` ほか ${selected.length-8} 原子`:""}` : "原子をクリックして選択";
    ["atomCharge","btnApplyCharge"].forEach(id=>byId(id).disabled=selected.length!==1);
    if(selected.length===1)byId("atomCharge").value=selected[0].charge||0;else byId("atomCharge").value="";
    if(updateXYZ)syncXYZEditor();
    else syncSelectionControls();
    byId("btnUndo").disabled=!history.undoStack.length;byId("btnRedo").disabled=!history.redoStack.length;
    ["btnDeleteSel","btnChangeElem","btnTranslate"].forEach(id=>byId(id).disabled=!selected.length);
    byId("btnAddBond").disabled=selected.length!==2;
    ["btnUpdateBond","btnDeleteBond"].forEach(id=>byId(id).disabled=!state.selectedBondIds.size);
    [["Distance",2],["Angle",3],["Dihedral",4]].forEach(([name,n])=>["Apply","Measure"].forEach(action=>byId("btn"+action+name).disabled=selected.length!==n));
    syncViewControls();
    const values=selected;
    try{setMeasure(values.length===2?`${Geometry.distance(...values).toFixed(3)} Å`:values.length===3?`${Geometry.angle(...values).toFixed(2)}°`:values.length===4?`${Geometry.dihedral(...values).toFixed(2)}°`:"2 / 3 / 4 原子を順に選択してください");}catch(e){setMeasure(e.message);}
    MV.BuriedVolumeUI?.sync();
    MV.PolarizabilityUI?.sync();
    syncPDBSequence();
  }
  let xyzDirty=false, xyzBase='', xyzDisplayBase='', xyzPreviewDraft=null, xyzBaseMol=false;
  function currentDraftBase(){
    // The MOL editor can replace bonds and charges even when XYZ is unchanged.
    return xyzBaseMol?IO.stateToMolV3000Text(state):IO.stateToXYZText(state);
  }
  function coordinateDraftText(){return xyzDirty?(xyzPreviewDraft?.text??byId('dataText').value):null;}
  function preserveCoordinateDraft(){
    const draft=coordinateDraftText();
    if(draft===null)return;
    byId('previousXYZDraft').value=draft;
    byId('previousXYZDraftPanel').hidden=false;
    xyzDirty=false;xyzPreviewDraft=null;
    byId('inputFormat').value='auto';
  }
  function largeMacromolecule(s){
    return s.atoms.length>2000&&['pdb','mmcif'].includes(s.metadata.sourceFormat);
  }
  function parseEditorXYZ(text){
    const options=largeMacromolecule(state)?{maxAtoms:Model.MAX_MACROMOLECULE_ATOMS,inferBonds:false,singleFrame:true}:undefined;
    return IO.parseXYZToState(text,options);
  }
  function editorXYZ(s){const format=byId('coordinateFormat');if(s.metadata.cell||largeMacromolecule(s))format.value='xyz';const mol=format.value==='mol3000';byId('xyzHeader').disabled=mol;return mol?IO.stateToMolV3000Text(s):MV.Periodic.editorText(s,byId('xyzHeader').checked);}
  // Internal document state remains separate from transient result display.
  function getDisplayedState(){return renderer?.previewOnly?renderer.state:state;}
  function syncPDBSequence(){
    MV.PDBSequenceUI?.sync(getDisplayedState(),state.selectedAtomIds,renderer?.previewOnly);
  }
  function selectPDBResidue(residue,event){
    if(renderer?.previewOnly)return;
    const append=additive(event),ids=new Set(append?state.selectedAtomIds:[]);
    const remove=append&&residue.atomIds.every(id=>ids.has(id));
    for(const id of residue.atomIds)if(remove)ids.delete(id);else ids.add(id);
    Model.setSelectedAtoms(state,[...ids]);
    Model.setSelectedBonds(state,[]);
    rerenderSelectionOnly();
    setStatus('残基 '+residue.sequence+residue.insertion+'（'+residue.residue+'）: '+residue.atomIds.length+' 原子の選択を'+(remove?'解除しました。':'更新しました。'));
  }

  function freezeDisplayedStructure(){MV.Studio?.stop();MV.VibrationUI?.pause();MV.EnergyProfile?.pauseFollow();return getDisplayedState();}
  function useDisplayedStructure(){
    if(!renderer?.previewOnly)return state;
    if(xyzDirty)throw Error('未適用の座標編集を保持しています。入力構造に戻り、編集を適用または破棄してから操作してください。');
    const next=Model.cloneEditableState(freezeDisplayedStructure());
    delete next.metadata.trajectory;delete next.metadata.frameIndex;
    delete next.metadata.externalCalculation;delete next.metadata.afirCalculation;
    pushHistory('use displayed structure');setState(next,true);return state;
  }
  function syncSelectionControls(){
    const preview=Boolean(renderer?.previewOnly);
    byId('selectionNote').textContent=preview?'プレビュー中です。入力構造に戻ると原子を選択できます。':
      '番号は原子リストの順です。周期方向の距離には最小像を使います。';
    byId('btnCopySelection').disabled=!state.selectedAtomIds.size||
      (preview&&!getDisplayedState().atoms.some(a=>state.selectedAtomIds.has(a.id)));
    for(const id of ['btnExpandSelection','btnSelectConnected','addByRadius'])byId(id).disabled=preview||!state.selectedAtomIds.size;
    for(const id of ['selectByNumber','addByNumber'])byId(id).disabled=preview;
  }
  function syncXYZEditor(){
    MV.OptimizationUI?.sync();
    const el=byId('dataText');if(!el)return;
    syncSelectionControls();
    for(const id of ['btnRemoveCell','cellRemove'])byId(id).disabled=!getDisplayedState().metadata.cell;
    const preview=Boolean(renderer?.previewOnly);
    el.readOnly=preview;
    for(const id of ['dataApply','cellLowerTriangular','btnDataFile','inputFormat'])byId(id).disabled=preview;
    byId('dataReset').textContent=preview?'入力構造に戻る':'現在の構造を再表示';
    if(preview){
      if(!xyzPreviewDraft)xyzPreviewDraft={text:el.value,format:byId('coordinateFormat').value,header:byId('xyzHeader').checked};
      try{const display=editorXYZ(renderer.state);if(el.value!==display)el.value=display;}
      catch(error){byId('xyzEditStatus').textContent=error.message;return;}
      byId('xyzEditStatus').textContent='描画中の座標（プレビュー・コピー可）'+(xyzDirty?'。未適用の編集は保持しています。':'');
      return;
    }
    if(xyzPreviewDraft){
      if(xyzDirty){el.value=xyzPreviewDraft.text;byId('coordinateFormat').value=xyzPreviewDraft.format;byId('xyzHeader').checked=xyzPreviewDraft.header;saveDisplayPreference('xyzHeader');}
      xyzPreviewDraft=null;
    }
    byId('xyzHeader').disabled=byId('coordinateFormat').value==='mol3000';
    let text;
    try{
      if(!xyzDirty){
        const display=editorXYZ(state);
        xyzBaseMol=byId('coordinateFormat').value==='mol3000';
        xyzBase=xyzBaseMol?display:IO.stateToXYZText(state);
        xyzDisplayBase=display;
        if(el.value!==display)el.value=display;
      }else text=currentDraftBase();
    }catch(error){byId('xyzEditStatus').textContent=error.message;return;}
    byId('xyzEditStatus').textContent=xyzDirty?(text!==xyzBase?'編集中に構造が変更されました。「現在の構造を再表示」で更新してから編集してください。':'未適用の編集があります。'):'表示中の構造と同期しています。';
  }
  function applyXYZEditor(){
    if(renderer?.previewOnly)throw Error('プレビュー中の座標は参照用です。入力へ反映するには計算結果を適用してください。');
    if(xyzDirty&&currentDraftBase()!==xyzBase)throw Error('構造が変更されています。編集内容を控え、「現在の構造を再表示」で更新してください。');
    const input=byId('dataText').value,format=byId('inputFormat').value||'auto';
    if(!xyzDirty&&format==='auto'&&input===xyzDisplayBase){
      setStatus('座標欄に変更はありません。');
      return;
    }
    const editLargeXYZ=largeMacromolecule(state)&&(format==='xyz'||(format==='auto'&&MV.Formats.detect(input)==='xyz'));
    const parsed=editLargeXYZ?parseEditorXYZ(input):IO.parseAuto(input,format);
    const isMol=['mol','sdf'].includes(parsed.metadata.sourceFormat);
    const projectView=IO.projectViewSettings(parsed);
    if(projectView||parsed.metadata.trajectory||parsed.metadata.sourceFormat!=='xyz'){
      pushHistory('structure import');xyzDirty=false;parsed.viewSettings={...state.viewSettings,...projectView};
      byId('coordinateFormat').value=isMol&&!parsed.metadata.cell?'mol3000':'xyz';byId('inputFormat').value='auto';
      setState(parsed,false);setStatus(`${parsed.atoms.length}原子 / ${parsed.metadata.trajectory?.length||1}構造を読み込みました。`+(parsed.metadata.importWarnings||[]).join(' '));return;
    }
    const same=state.atoms.length===parsed.atoms.length&&state.atoms.every((a,i)=>a.element===parsed.atoms[i].element);
    if(largeMacromolecule(state)&&!same)throw Error('大きなPDB・mmCIF構造では原子数と元素順を保って座標を編集してください。別の構造は「ファイルを開く」から読み込めます。');
    const next=same?Model.cloneEditableState(state):parsed;
    if(same)next.atoms.forEach((a,i)=>{const b=parsed.atoms[i];Object.assign(a,{x:b.x,y:b.y,z:b.z});if(Object.keys(b.xyzExtras||{}).length)a.xyzExtras=b.xyzExtras;});
    else next.viewSettings={...state.viewSettings};
    // For a coordinate-only paste keep the project's atom IDs and restraints.
    // Explicit extended XYZ masks replace these restraints, even when all axes are mobile.
    const comment=input.trimStart().split(/\r\n|[\r\n\u0085\u2028\u2029]/)[1]||'';
    const fields=comment.match(/\bProperties=([^\s]+)/i)?.[1].split(':')||[];
    if(same&&fields.some((key,i)=>i%3===0 && ['move_mask','mv_fractional_move'].includes(key))){
      const ids=new Map(parsed.atoms.map((a,i)=>[a.id,next.atoms[i].id]));
      next.metadata.constraints=MV.Constraints.defaults();
      if(parsed.metadata.constraints)next.metadata.constraints={...parsed.metadata.constraints,
        fixedAtomIds:parsed.metadata.constraints.fixedAtomIds.map(id=>ids.get(id))};
      next.metadata.optimization={...next.metadata.optimization,fixedComponents:
        (parsed.metadata.optimization?.fixedComponents||[]).map(row=>({...row,atomId:ids.get(row.atomId)}))};
      next.metadata.selectiveImported=true;
    }
    const xyzHeader=IO.normalizeXYZInput(input).match(/^\s*\d+[ \t]*\n([^\n]*)/);
    if(xyzHeader)next.metadata.title=parsed.metadata.title;
    else next.metadata.title=state.metadata.title;
    const previousCell=state.metadata.cell;
    if(parsed.metadata.cell){
      if(previousCell&&!/\b(?:Lattice|pbc)="/i.test(xyzHeader?.[1]||''))parsed.metadata.cell.pbc=previousCell.pbc.slice();
      next.metadata.cell=parsed.metadata.cell;
    }else if(!same&&previousCell)next.metadata.cell=JSON.parse(JSON.stringify(previousCell));
    if(!same)Bonding.refreshInferredBonds(next);
    else {
      const geometryChanged=!MV.Periodic.sameCell(previousCell,next.metadata.cell)||
        state.atoms.some((a,i)=>a.x!==next.atoms[i].x||a.y!==next.atoms[i].y||a.z!==next.atoms[i].z);
      if(geometryChanged)for(const key of ['externalCalculation','afirCalculation','trajectoryExtraction','modeDisplacement'])delete next.metadata[key];
      if(next.metadata.trajectory)next.metadata.trajectory[next.metadata.frameIndex||0]=MV.Periodic.snapshot(next);
    }
    pushHistory('structure text');xyzDirty=false;byId('inputFormat').value='auto';setState(next,true);setStatus('座標・構造データを適用しました。「戻す」で復元できます。');
  }
  function removeCell(){
    if(!getDisplayedState().metadata.cell)return false;
    if(xyzDirty)throw Error('編集中の座標を適用するか、現在の構造を再表示してからセルを削除してください。');
    if(MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy()||!byId('cancelAdvanced').disabled)throw Error('計算を終了または中止してからセルを削除してください。');
    const next=Model.cloneEditableState(freezeDisplayedStructure());
    if(renderer.previewOnly){delete next.metadata.trajectory;delete next.metadata.frameIndex;}
    next.metadata.cell=null;
    delete next.metadata.externalCalculation;delete next.metadata.afirCalculation;
    if(next.metadata.trajectory)next.metadata.trajectory[next.metadata.frameIndex||0]=MV.Periodic.snapshot(next);
    pushHistory('remove cell');setState(next,true);
    setStatus('表示中の構造のセルを削除し、非周期構造にしました。原子座標と結合は保持しています。「戻す」で復元できます。');
    return true;
  }
  function setMeasure(msg) { const el = byId("measureBadge"); if (el) el.textContent = msg; }
  function pushHistory(label,refit=false) { finishBondKeyEdit(); history.push(label,state,refit); }

  function setMode(mode) {
    editMode = mode;
    moveMode = mode === "move";
    [["toolSelect", "select"], ["toolBond", "bond"], ["toolMove", "move"], ["toolBox", "box"], ["toolFreeze", mode === "unfreeze" ? "unfreeze" : "freeze"], ["constraintBoxAdd","freeze"], ["constraintBoxRemove","unfreeze"]].forEach(item => {
      const el = byId(item[0]);
      if (el) { el.classList.toggle("active", item[1] === mode); el.setAttribute("aria-pressed",String(item[1]===mode)); }
    });
    const modeBadge = byId("modeBadge");
    if (modeBadge) modeBadge.textContent = ({select:"選択モード",move:"原子移動モード",bond:"結合モード",box:"範囲選択モード",freeze:"矩形で固定",unfreeze:"矩形で解除"})[mode];
    const gestures = {
      select:"左ドラッグ：表示回転 · 右ドラッグ：範囲選択",
      freeze:"左ドラッグ：矩形内の原子を固定", unfreeze:"左ドラッグ：矩形内の固定を解除",
      box:"左ドラッグ：矩形内の原子を追加選択（奥の原子を含む）",
      move:"原子を左ドラッグ：座標を移動 · 右ドラッグ：範囲選択",
      bond:"2原子を順にクリック：結合を作成 · 左ドラッグ：表示回転"
    };
    const hint = byId("gestureHint");
    if (hint) hint.textContent = gestures[mode];
    if (modeBadge) MV.Activity?.showEditor(modeBadge.textContent);
    if (renderer && typeof renderer.setInteractionMode === "function") renderer.setInteractionMode(mode);
    const btn = byId("btnToggleMove");
    if (btn) btn.textContent = `移動モード: ${moveMode ? "ON" : "OFF"}`;
    setStatus(({select:"クリックで選択。ドラッグで回転します。",move:"原子をドラッグして移動。ZキーでZ方向への移動を拘束できます。",bond:"原子を2つ順にクリックして結合します。",box:"ドラッグした範囲の原子を選択します。",freeze:"矩形をドラッグすると範囲内の原子を固定します。",unfreeze:"矩形をドラッグすると範囲内の原子の固定を解除します。"})[mode]);
  }

  function atomLabel(atom) {
    const idx = state.atoms.findIndex(a => a.id === atom.id);
    return `${idx + 1}:${atom.element}`;
  }

  function selectedAtoms() {
    const byId = new Map(state.atoms.map(atom => [atom.id, atom]));
    return Array.from(state.selectedAtomIds)
      .map(id => byId.get(id))
      .filter(Boolean);
  }

  function render(preserveCamera, persist=true) {
    MV.StructureAnalysisUI?.restore(false);
    MV.VibrationUI?.restore(false);
    MV.EnergyProfile?.onStateChange();
    MV.Measurements?.bind(state);
    renderer.renderState(state, Boolean(preserveCamera));
    if(persist)saveLocal();
    MV.EngineUI?.syncEndpoints?.();
    if(byId('engineDialog').open&&byId('engineMode').value==='md')MV.MDUI?.sync();
    updateAtomTable();
    updateBondTable();
    syncUI(false); // renderState already synchronized coordinates.
    MV.Studio?.sync();
    MV.MeasurementUI?.sync();
    MV.AFIRUI?.sync();
    MV.ConstraintUI?.sync();MV.GroupConstraintUI?.sync();MV.OptimizationUI?.sync();
  }

  function setState(nextState, preserveCamera, navigation=false) {
    finishBondKeyEdit();
    state = nextState;
    Model.sanitizeSelection(state);
    render(preserveCamera,!navigation);
  }

  function rerenderSelectionOnly() {
    MV.StructureAnalysisUI?.restore(false);
    MV.VibrationUI?.restore(false);
    MV.EnergyProfile?.onStateChange();
    finishBondKeyEdit();
    renderer.updateSelection(state);
    updateAtomTable();
    updateBondTable();
    syncUI(Boolean(xyzPreviewDraft)); // Selection alone does not change the coordinate text.
    MV.Studio?.sync();
    MV.MeasurementUI?.sync();
    MV.AFIRUI?.sync();
    MV.ConstraintUI?.sync();MV.GroupConstraintUI?.sync();MV.OptimizationUI?.sync();
  }

  function renderAfterEdit(preserveCamera) {
    render(preserveCamera);
  }

  function loadText(text) { loadImportedState(IO.parseAuto(text)); }
  function loadImportedState(nextState) {
    preserveCoordinateDraft();
    MV.VibrationUI?.clear?.();
    pushHistory("load");nextState.viewSettings={...state.viewSettings,...IO.projectViewSettings(nextState)};
    setState(nextState,false);setStatus(`${state.atoms.length} 原子 / ${state.metadata.trajectory?.length||1}構造を読み込みました。`+(state.metadata.importWarnings||[]).join(" "));
    byId("importError").textContent="";byId("importDialog").close();
  }
  function loadFromTextarea(){loadText(byId("xyz_input").value);}
  function loadMolFromTextarea(){loadFromTextarea();}

  function toggleMoveMode() {
    setMode(moveMode ? "select" : "move");
  }

  function setViewSettings(values, scheduleDraw=false) {
    Object.assign(state.viewSettings, values);
    // Display controls also work during a calculation or vibration preview.
    if(renderer.previewOnly)Object.assign(renderer.state.viewSettings, values);
    if(scheduleDraw&&renderer.requestDraw)renderer.requestDraw();
    else renderer.draw();
    syncViewControls();
    saveLocal();
  }

  function onStyleChange() {
    setViewSettings({style:byId("styleSelect").value});
  }

  function copyText(text, okMessage) {
    if (!navigator.clipboard) {
      byId("exportText").value=text;
      setStatus("コピー機能を利用できません。下のテキスト欄から手動でコピーしてください。");
      return;
    }
    navigator.clipboard.writeText(text).then(() => setStatus(okMessage)).catch(() => {byId("exportText").value=text;setStatus("コピーできませんでした。下の欄から手動でコピーしてください。");});
  }

  function copyXYZ() { copyText(IO.stateToXYZText(getDisplayedState()), "XYZをコピーしました。"); }
  function copyMol() { copyText(IO.stateToMolText(getDisplayedState()), "MOLをコピーしました。"); }

  // Keep an exact, page-local fallback; never persist clipboard contents in a project.
  let copiedFragment=null,copiedFragmentText='',clipboardPending=false;
  function selectionCopy(){
    const fragment=MV.FragmentClipboard.extract(getDisplayedState(),state.selectedAtomIds);
    const text=IO.stateToMolV3000Text(fragment);
    copiedFragment=fragment;copiedFragmentText=text;
    return {fragment,text};
  }
  async function copySelection(){
    const {fragment,text}=selectionCopy();
    // Return keyboard shortcuts to the molecule before the clipboard request can yield.
    renderer.canvas?.focus({preventScroll:true});
    try{
      if(!navigator.clipboard?.writeText)throw Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setStatus(`${fragment.atoms.length}原子と内部の結合をコピーしました。`);
    }catch(error){setStatus(`${fragment.atoms.length}原子をページ内にコピーしました。「原子団を貼付」で貼り付けられます（このページを閉じるまで）。`);}
  }
  function checkPaste(){
    if(xyzDirty)throw Error('未適用の座標編集があります。適用または破棄してから原子団を貼り付けてください。');
    if(MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy())throw Error('計算の完了または中止後に原子団を貼り付けてください。');
  }
  function pasteFragment(fragment,localOnly=false){
    checkPaste();
    const next=MV.FragmentClipboard.append(getDisplayedState(),fragment);
    if(renderer.previewOnly){delete next.metadata.trajectory;delete next.metadata.frameIndex;}
    freezeDisplayedStructure();
    pushHistory('paste selected atoms');setState(next,false);setMode('move');
    renderer.canvas?.focus();
    setStatus(`${fragment.atoms.length}原子を貼り付けました。選択原子をドラッグして移動できます。「戻す」で取り消せます。${localOnly?'（ページ内のコピーを使用）':''}`);
  }
  function fragmentFromText(text){return copiedFragment&&text===copiedFragmentText?copiedFragment:MV.FragmentClipboard.parse(text);}
  async function pasteSelection(){
    if(clipboardPending)return;
    checkPaste();
    // A permission prompt must not paste into a document that changed while awaiting it.
    const displayed=getDisplayedState(),before=IO.stateToProjectText(displayed);
    clipboardPending=true;
    try{
      let text,localOnly=false;
      try{
        if(!navigator.clipboard?.readText)throw Error('clipboard unavailable');
        text=await navigator.clipboard.readText();
      }catch(error){
        if(!copiedFragment)throw Error('クリップボードを読み取れません。分子ビューをクリックして Ctrl / ⌘ V を押すか、このページで原子を選択してコピーしてください。');
        localOnly=true;
      }
      if(displayed!==getDisplayedState()||before!==IO.stateToProjectText(getDisplayedState()))throw Error('貼り付け待機中に構造が変更されました。貼り付けをもう一度実行してください。');
      pasteFragment(localOnly?copiedFragment:fragmentFromText(text),localOnly);
    }finally{clipboardPending=false;}
  }
  function onFragmentClipboard(event){
    const tag=event.target?.tagName?.toLowerCase();
    if(event.defaultPrevented||!canvasHasFocus()||['input','textarea','select'].includes(tag)||event.target?.isContentEditable||document.querySelector('dialog[open]')||!event.clipboardData)return;
    event.preventDefault();
    try{
      if(event.type==='copy'){
        const {fragment,text}=selectionCopy();event.clipboardData.setData('text/plain',text);
        setStatus(`${fragment.atoms.length}原子と内部の結合をコピーしました。`);
      }else{
        if(clipboardPending)return;
        checkPaste();pasteFragment(fragmentFromText(event.clipboardData.getData('text/plain')));
      }
    }catch(error){report(error);}
  }

  function downloadText(text, filename) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function downloadXYZ() {
    downloadText(IO.stateToXYZText(getDisplayedState()), safeFilename()+".xyz");
    setStatus("XYZを保存しました。");
  }

  function downloadSDF() {
    downloadText(IO.stateToSDFText(getDisplayedState()), safeFilename()+".sdf");
    setStatus("SDFを保存しました。");
  }

  function clearSelection() {
    Model.setSelectedAtoms(state, []);
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
    setStatus("選択を解除しました。");
  }

  function deleteSelected() {
    if (state.selectedAtomIds.size === 0) return;
    pushHistory("deleteAtoms");
    Model.removeSelectedAtoms(state);
    renderAfterEdit(true);
    setStatus("選択原子を削除しました。");
  }

  function changeSelectedElement() {
    if (state.selectedAtomIds.size === 0) return;
    const newElem = byId("editElem").value.trim();
    if (!newElem) return;
    pushHistory("changeElem");
    state.atoms.forEach(atom => {
      if (state.selectedAtomIds.has(atom.id)) atom.element = newElem;
    });
    renderAfterEdit(true);
    setStatus(`Element changed to ${newElem}`);
  }

  function selectAll() {
    Model.selectAllAtoms(state);
    rerenderSelectionOnly();
    setStatus("全原子を選択しました。");
  }

  function selectNone() { clearSelection(); }

  function selectInvert() {
    Model.invertAtomSelection(state);
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
    setStatus("選択を反転しました。");
  }

  function selectByElement() {
    const element = byId("selByElem").value.trim();
    if (!element) return;
    Model.setSelectedAtoms(state, state.atoms.filter(atom => atom.element === element).map(atom => atom.id));
    rerenderSelectionOnly();
    setStatus(`Selected element: ${element}`);
  }

  function canvasHasFocus() {
    return Boolean(renderer && typeof renderer.hasKeyboardFocus === "function" && renderer.hasKeyboardFocus());
  }

  function consumeShortcut(event) {
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  }

  function nearbyAtoms(radius) {
    const seeds = [], others = [], matches = new Set();
    for (const atom of state.atoms) (state.selectedAtomIds.has(atom.id) ? seeds : others).push(atom);
    if (!seeds.length || !others.length) return [];
    const cell = state.metadata.cell;
    const mic = cell?.pbc.some(Boolean) ? MV.Periodic.prepareMinimumImage(cell) : null;
    // Place the smaller group first. The spatial index only returns j > i.
    const findSeeds = seeds.length > others.length;
    const atoms = findSeeds ? others.concat(seeds) : seeds.concat(others);
    const split = Math.min(seeds.length, others.length);
    const nearby = split > 4 && Bonding.spatialCandidates(atoms.length, i => {
      const a = atoms[i]; return [a.x, a.y, a.z];
    }, radius * (1 + 1e-12), mic, cell?.pbc);
    for (let i = 0; i < split && matches.size < others.length; i++) {
      const a = atoms[i], candidates = nearby ? nearby(i) : null;
      for (let k = candidates ? 0 : split; k < (candidates || atoms).length; k++) {
        const j = candidates ? candidates[k] : k;
        if (j < split) continue;
        const b = atoms[j], id = findSeeds ? a.id : b.id;
        if (matches.has(id)) continue;
        const d = mic ? mic([b.x-a.x, b.y-a.y, b.z-a.z]).distance : Bonding.distance(a, b);
        if (d <= radius) {
          matches.add(id);
          if (findSeeds) break;
        }
      }
    }
    // A new neighbor never seeds a second shell in the same operation.
    return others.filter(atom => matches.has(atom.id)).map(atom => atom.id);
  }

  function selectFromList(mode) {
    const note = byId('selectionNote');
    if (renderer.previewOnly) return;
    try {
      let ids;
      if (mode === 'radius') {
        if (!state.selectedAtomIds.size) throw Error('基準となる原子を選択してください。');
        const radius = Number(byId('selectionRadius').value);
        if (!(radius >= .01 && radius <= 100)) throw Error('距離は0.01〜100 Åで指定してください。');
        ids = nearbyAtoms(radius);
      } else {
        ids = MV.Constraints.parse(byId('atomNumberList').value, state.atoms);
        if (!ids.length) throw Error('原子番号を入力してください。');
      }
      const next = new Set(mode === 'replace' ? [] : state.selectedAtomIds);
      const before = next.size;
      for (const id of ids) next.add(id);
      Model.setSelectedAtoms(state, [...next]);
      Model.setSelectedBonds(state, []);
      rerenderSelectionOnly();
      note.textContent = (mode === 'replace' ? '' : (next.size-before)+'原子を追加しました。') +
        '選択中の原子は計'+next.size+'個です。';
    } catch (error) {
      note.textContent = error.message;
    }
  }

  function extendByBonds(selected, connected) {
    const adjacency = new Map(state.atoms.map(atom => [atom.id, []]));
    for (const bond of state.bonds) {
      if (!adjacency.has(bond.atom1) || !adjacency.has(bond.atom2)) continue;
      adjacency.get(bond.atom1).push(bond.atom2);
      adjacency.get(bond.atom2).push(bond.atom1);
    }
    const next = new Set(selected);
    // Iterating the growing set visits each component once, even for cyclic graphs.
    for (const id of (connected ? next : selected)) {
      for (const neighbor of adjacency.get(id) ?? []) next.add(neighbor);
    }
    return next;
  }

  function expandBondSelection(connected) {
    const selected = state.selectedAtomIds;
    if (!selected.size || renderer?.previewOnly) return;
    const next = extendByBonds(selected, connected);
    Model.setSelectedAtoms(state, [...next]);
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
    const added = next.size - selected.size;
    setStatus(added ? `${connected?'連結した原子':'隣接原子'}${added}個を追加しました（選択 ${next.size}原子）。` :
      `追加できる${connected?'連結原子':'隣接原子'}はありません（選択 ${next.size}原子）。`);
  }

  function editBondSide(kind, amount, event) {
    const keyId=bondKeyId(event);
    // A repeat after blur, selection changes, undo or rejection must not restart editing.
    if(event.repeat&&(!bondKeyEdit||bondKeyEdit.keyId!==keyId))return;
    if(xyzDirty)throw Error('座標欄の編集中の内容を適用するか、「現在の構造を再表示」で戻してから操作してください。');
    const ids=[...state.selectedAtomIds], positions=Geometry.bondSideTransform(state,ids,kind,amount);
    if(event.repeat&&ids.join('\0')!==bondKeyEdit.ids){finishBondKeyEdit();return;}
    if(!event.repeat){
      pushHistory(kind==='rotate'?'rotate bond side':'translate bond side');
      bondKeyEdit={keyId,ids:ids.join('\0')};
    }
    const byId=new Map(state.atoms.map(a=>[a.id,a]));
    positions.forEach(({id,...p})=>Object.assign(byId.get(id),p));
    // Preserve the explicit cut and the complete bond table while editing its geometry.
    render(true);
    setStatus(kind==='rotate'
      ?`B側の原子団を、AからBを見る向きで${amount<0?'左':'右'}へ5°回転しました。`
      :`B側の原子団を結合方向に0.1 Å移動し、A–B間を${amount<0?'短く':'長く'}しました。`);
  }

  function addAtom() {
    const element = byId("addElem").value.trim() || "C";
    const mode = byId("addMode").value;
    const dist = numberInput("addDist",0.01,100);
    let x = numberInput("addX");
    let y = numberInput("addY");
    let z = numberInput("addZ");

    if(state.atoms.length>=2000)throw Error("原子数の上限は2000です。");
    if(mode==="nearSelected"&&state.selectedAtomIds.size!==1)throw Error("追加位置の基準となる原子を1つ選択してください。");
    if (mode === "nearSelected" && state.selectedAtomIds.size > 0) {
      const base = selectedAtoms()[0];
      if (base) { x = base.x; y = base.y; z = base.z + (Number.isFinite(dist) ? dist : 1.1); }
    } else if (mode === "origin") {
      x = 0; y = 0; z = 0;
    }

    pushHistory("addAtom");
    const atom = Model.createAtom({ element, x, y, z });
    state.atoms.push(atom);
    Model.setSelectedAtoms(state, [atom.id]);
    renderAfterEdit(true);
    setStatus(`Added atom: ${element}`);
  }

  function openFragmentDialog() {
    const dlg = byId("fragDialog");
    if (dlg) { byId("fragmentError").textContent=""; dlg.showModal(); }
  }

  function centroid(atoms) {
    if (atoms.length === 0) return { x: 0, y: 0, z: 0 };
    return atoms.reduce((acc, atom) => ({
      x: acc.x + atom.x / atoms.length,
      y: acc.y + atom.y / atoms.length,
      z: acc.z + atom.z / atoms.length
    }), { x: 0, y: 0, z: 0 });
  }

  function applyFragment() {
    const parsed = IO.parseXYZAtoms(byId("fragText").value);
    if (parsed.atoms.length === 0) {
      throw Error("原子団の座標を読み取れません。");
    }

    const place = byId("fragPlace").value;
    const scale = numberInput("fragScale",.01,100);
    const ox = numberInput("fragOX");
    const oy = numberInput("fragOY");
    const oz = numberInput("fragOZ");
    const jitter = numberInput("fragJitter");
    const anchorIndex = Math.max(1, Number(byId("fragAnchorIndex").value || "1")) - 1;
    const bondDistance = numberInput("fragBondDistance");
    const bondOrder = Number(byId("fragBondOrder").value || "1");
    if(state.atoms.length+parsed.atoms.length>2000)throw Error("原子数の上限は2000です。");
    if(!Number.isInteger(anchorIndex)||!parsed.atoms[anchorIndex])throw Error("アンカー番号が範囲外です。");
    if((place==="anchorBond"||place==="nearSelected")&&state.selectedAtomIds.size!==1)throw Error("接続先の原子を1つ選んでください。");
    if(bondDistance<=0||jitter<0)throw Error("距離は正、ずらし幅は0以上にしてください。");
    const hostAnchor = selectedAtoms()[0] || null;
    const fragAnchor = parsed.atoms[anchorIndex] || parsed.atoms[0];

    let bx = 0, by = 0, bz = 0;
    if ((place === "nearSelected" || place === "anchorBond") && hostAnchor) {
      bx = hostAnchor.x;
      by = hostAnchor.y;
      bz = hostAnchor.z + 1.2;
    }
    if (place === "anchorBond" && hostAnchor && fragAnchor) {
      bx = hostAnchor.x - fragAnchor.x * scale;
      by = hostAnchor.y - fragAnchor.y * scale;
      bz = hostAnchor.z + bondDistance - fragAnchor.z * scale;
    }

    pushHistory("addFragment");
    const addedIds = [];
    let newAnchorId = null;
    parsed.atoms.forEach((atom, i) => {
      const jx = jitter ? (Math.random() - 0.5) * jitter : 0;
      const jy = jitter ? (Math.random() - 0.5) * jitter : 0;
      const jz = jitter ? (Math.random() - 0.5) * jitter : 0;
      const newAtom = Model.createAtom({
        element: atom.element,
        x: bx + ox + atom.x * scale + jx,
        y: by + oy + atom.y * scale + jy,
        z: bz + oz + atom.z * scale + jz
      });
      state.atoms.push(newAtom);
      addedIds.push(newAtom.id);
      if (i === anchorIndex) newAnchorId = newAtom.id;
    });

    const fragmentIds=new Map(parsed.atoms.map((a,i)=>[a.id,addedIds[i]]));
    for(const b of parsed.bonds)Model.addOrUpdateBond(state,fragmentIds.get(b.atom1),fragmentIds.get(b.atom2),b.order,b.type,b.source);
    if (place === "anchorBond" && hostAnchor && newAnchorId) {
      Model.addOrUpdateBond(state, hostAnchor.id, newAnchorId, bondOrder, "covalent", "manual");
    }
    Model.setSelectedAtoms(state, addedIds);
    renderAfterEdit(true);
    setStatus(`Fragment added: +${addedIds.length} atoms${place === "anchorBond" ? ", anchored" : ""}`);
  }

  function addBondFromSelection() {
    const atoms = selectedAtoms();
    if (atoms.length !== 2) {
      setStatus("Select exactly 2 atoms to add a bond");
      return;
    }
    pushHistory("addBond");
    const bond = Model.addOrUpdateBond(state, atoms[0].id, atoms[1].id, byId("bondOrder").value, byId("bondType").value, "manual");
    Model.setSelectedBonds(state, bond ? [bond.id] : []);
    render(true);
    setStatus("結合を作成・更新しました。");
  }

  function handleAtomClick(atomId, event) {
    const isAdditive = additive(event);
    if (editMode === "bond") {
      const next = new Set(state.selectedAtomIds.size===2 ? [] : state.selectedAtomIds);
      if (next.has(atomId)) next.delete(atomId);
      else next.add(atomId);
      if (next.size > 2) {
        const ids = Array.from(next);
        next.clear();
        next.add(ids[ids.length - 2]);
        next.add(ids[ids.length - 1]);
      }
      Model.setSelectedAtoms(state, Array.from(next));
      if (state.selectedAtomIds.size === 2) {
        pushHistory("quickBond");
        const atoms = selectedAtoms();
        const bond = Model.addOrUpdateBond(state, atoms[0].id, atoms[1].id, byId("bondOrder").value, byId("bondType").value, "manual");
        Model.setSelectedBonds(state, bond ? [bond.id] : []);
        render(true);
        setStatus("2原子を結合しました。");
      } else {
        rerenderSelectionOnly();
        setStatus("2つ目の原子を選択してください。");
      }
      return;
    }

    Model.toggleAtomSelection(state, atomId, isAdditive);
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
    setStatus(`Selected atoms: ${state.selectedAtomIds.size}`);
  }

  function handleBondClick(bondId, event) {
    const isAdditive = additive(event);
    Model.toggleBondSelection(state, bondId, isAdditive);
    const bond = state.bonds.find(item => item.id === bondId);
    if (bond) {
      Model.setSelectedAtoms(state, [bond.atom1, bond.atom2]);
      byId("bondOrder").value = String(bond.order || 1);
      byId("bondType").value = bond.type || "covalent";
    }
    rerenderSelectionOnly();
    setStatus("結合を選択しました。");
  }

  function selectDragAtom(atomId) {
    if (state.selectedAtomIds.has(atomId)) return;
    Model.setSelectedAtoms(state, [atomId]);
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
  }

  function handleAtomDragStart(atomId) {
    selectDragAtom(atomId);
    pushHistory("dragAtoms");
    dragMoved = false;
    setStatus(`Dragging ${state.selectedAtomIds.size} atom(s)`);
  }

  function handleAtomsDrag(atomId, delta) {
    selectDragAtom(atomId);
    const selected = state.selectedAtomIds;
    state.atoms.forEach(atom => {
      if (!selected.has(atom.id)) return;
      atom.x += delta.x;
      atom.y += delta.y;
      atom.z += delta.z;
    });
    dragMoved = true;
    MV.BuriedVolumeUI?.sync();
    renderer.updateSelection(state);
  }

  let groupDrag = null;
  function startGroupDrag(atomId){
    let ids = state.selectedAtomIds;
    if (!ids.size && atomId) ids = extendByBonds(new Set([atomId]), true);
    if (!ids.size) { setStatus('原子・結合からドラッグするか、対象原子を選択してください。'); return false; }
    groupDrag = {state, atoms: state.atoms.filter(a => ids.has(a.id))};
    pushHistory('transform group');dragMoved=false;return true;
  }
  function transformGroup(action,dx,dy){
    if (groupDrag?.state !== state) return;
    const atoms = groupDrag.atoms;
    if(action==='groupMove'){
      const delta=renderer.screenDeltaToWorld(dx,dy,false);atoms.forEach(a=>{a.x+=delta.x;a.y+=delta.y;a.z+=delta.z;});
    }else{
      const center=['x','y','z'].map(k=>atoms.reduce((v,a)=>v+a[k],0)/atoms.length);
      const rotate=(axis,angle)=>{const c=Math.cos(angle),sin=Math.sin(angle);atoms.forEach(a=>{const v=[a.x-center[0],a.y-center[1],a.z-center[2]],dot=v.reduce((sum,x,i)=>sum+x*axis[i],0),cross=[axis[1]*v[2]-axis[2]*v[1],axis[2]*v[0]-axis[0]*v[2],axis[0]*v[1]-axis[1]*v[0]];[a.x,a.y,a.z]=v.map((x,i)=>center[i]+x*c+cross[i]*sin+axis[i]*dot*(1-c));});};
      rotate(renderer.viewVectorToWorld([0,1,0]),dx*.008);rotate(renderer.viewVectorToWorld([1,0,0]),dy*.008);
    }
    dragMoved=true;MV.BuriedVolumeUI?.sync();renderer.updateSelection(state);
  }
  function handleCanvasDragEnd() {
    groupDrag = null;
    if (!dragMoved) return;
    dragMoved = false;
    render(true);
    setStatus("構造の移動・回転を確定しました。");
  }

  function handleBoxSelect(atomIds) {
    if(editMode==="freeze"||editMode==="unfreeze"){
      MV.ConstraintUI.applyBox(atomIds,editMode==="freeze");
      return;
    }
    const next = new Set(state.selectedAtomIds);
    atomIds.forEach(id => next.add(id));
    const added = next.size - state.selectedAtomIds.size;
    Model.setSelectedAtoms(state, Array.from(next));
    Model.setSelectedBonds(state, []);
    rerenderSelectionOnly();
    setStatus(`矩形選択で${added}原子を追加しました。合計${next.size}原子を選択中です。`);
  }

  function setSelectedBondOrder(order) {
    const normalized = Number(order);
    if (![1, 2, 3].includes(normalized)) return;
    byId("bondOrder").value = String(normalized);
    if (state.selectedBondIds.size > 0) {
      pushHistory("shortcutBondOrder");
      Model.updateSelectedBonds(state, { order: normalized, source: "manual" });
      render(true);
      setStatus(`Bond order: ${normalized}`);
      return;
    }
    if (state.selectedAtomIds.size === 2) {
      pushHistory("shortcutBondCreate");
      const atoms = selectedAtoms();
      const bond = Model.addOrUpdateBond(state, atoms[0].id, atoms[1].id, normalized, byId("bondType").value, "manual");
      Model.setSelectedBonds(state, bond ? [bond.id] : []);
      render(true);
      setStatus(`Bond order: ${normalized}`);
    }
  }

  function updateSelectedBonds() {
    if (state.selectedBondIds.size === 0) return;
    pushHistory("updateBond");
    Model.updateSelectedBonds(state, {
      order: byId("bondOrder").value,
      type: byId("bondType").value,
      source: "manual"
    });
    render(true);
    setStatus("結合を更新しました。");
  }

  function editSelectedAtomBonds(create) {
    if(xyzDirty)throw Error('座標欄の編集中の内容を適用するか、「現在の構造を再表示」で戻してから操作してください。');
    if(MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy())throw Error('計算の完了または中止後に結合を編集してください。');
    const base=getDisplayedState(),valid=new Set(base.atoms.map(a=>a.id));
    const ids=[...state.selectedAtomIds].filter(id=>valid.has(id)),selected=new Set(ids);
    if(ids.length<2){setStatus('結合を編集する原子を2個以上選択してください。');return;}
    const targets=base.bonds.filter(b=>selected.has(b.atom1)&&selected.has(b.atom2));
    let additions=[],keys=new Set(),order,type;
    if(create){
      order=Number(byId('bondOrder').value);type=byId('bondType').value;
      if(![1,2,3,4].includes(order)||!['covalent','coordination_candidate','hydrogen'].includes(type))throw Error('結合次数・種類を確認してください。');
      const existing=new Set(targets.map(b=>Model.normalizeBondKey(b.atom1,b.atom2)));
      for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){
        const key=Model.normalizeBondKey(ids[i],ids[j]);if(existing.has(key))continue;
        if(additions.length===10000)throw Error('一度に生成できる結合は10000本までです。選択原子を減らしてください。');
        additions.push([ids[i],ids[j]]);keys.add(key);
      }
    }else keys=new Set(targets.map(b=>Model.normalizeBondKey(b.atom1,b.atom2)));
    const count=create?additions.length:targets.length;
    if(!count){setStatus(create?'選択原子同士はすべて接続済みです。':'選択原子同士をつなぐ結合はありません。');return;}
    freezeDisplayedStructure();
    pushHistory(create?'create selected atom bonds':'delete selected atom bonds');
    // Adopting a displayed result and editing its bonds form one undo operation.
    if(renderer.previewOnly){
      state=Model.cloneEditableState(base);state.selectedAtomIds=new Set(ids);
      delete state.metadata.trajectory;delete state.metadata.frameIndex;
      delete state.metadata.externalCalculation;delete state.metadata.afirCalculation;
    }
    if(create){
      state.bonds.push(...additions.map(([atom1,atom2])=>Model.createBond({atom1,atom2,order,type,source:'manual'})));
      state.metadata.suppressedBondKeys=(state.metadata.suppressedBondKeys||[]).filter(key=>!keys.has(key));
    }else{
      const removed=new Set(targets.map(b=>b.id));
      state.bonds=state.bonds.filter(b=>!removed.has(b.id));
      state.selectedBondIds=new Set([...state.selectedBondIds].filter(id=>!removed.has(id)));
      state.metadata.suppressedBondKeys=[...new Set([...(state.metadata.suppressedBondKeys||[]),...keys])];
    }
    state.metadata.manualBondIds=state.bonds.filter(b=>b.source!=='inferred').map(b=>b.id);
    render(true);
    setStatus('選択'+ids.length+'原子の間の結合を'+count+'本'+(create?'生成':'削除')+'しました。「戻す」で取り消せます。');
  }

  function deleteSelectedBonds() {
    if (state.selectedBondIds.size === 0) return;
    pushHistory("deleteBond");
    Model.removeSelectedBonds(state);
    render(true);
    setStatus("結合を削除しました。");
  }

  function reinferBonds() {
    pushHistory("reinferBonds");
    state.metadata.suppressedBondKeys=[];
    Bonding.refreshInferredBonds(state);
    renderAfterEdit(true);
    setStatus("推定結合を再計算しました。手動の結合は保持しています。");
  }

  function applyDistance() {
    const atoms = selectedAtoms();
    if (atoms.length !== 2) { setStatus("Select exactly 2 atoms for distance"); return; }
    const target = numberInput("targetDistance",0.001,1e5);
    if (!Number.isFinite(target) || target <= 0) return;
    pushHistory("setDistance");
    const moved = Geometry.setDistance(atoms[0], atoms[1], target);
    Object.assign(atoms[1], moved);
    renderAfterEdit(true);
    setMeasure(`d=${Geometry.distance(atoms[0], atoms[1]).toFixed(3)} A`);
    setStatus("距離を変更しました。");
  }

  function measureDistance() {
    const atoms = selectedAtoms();
    if (atoms.length !== 2) { setStatus("Select exactly 2 atoms for distance"); return; }
    const value = Geometry.distance(atoms[0], atoms[1]);
    byId("targetDistance").value = value.toFixed(3);
    setMeasure(`d=${value.toFixed(3)} A`);
  }

  function applyAngle() {
    const atoms = selectedAtoms();
    if (atoms.length !== 3) { setStatus("Select exactly 3 atoms for angle A-B-C"); return; }
    const target = numberInput("targetAngle",0,180);
    if (!Number.isFinite(target)) return;
    const result=Geometry.setAngle(atoms[0], atoms[1], atoms[2], target);
    pushHistory("setAngle");
    Object.assign(atoms[2], result);
    renderAfterEdit(true);
    setMeasure(`angle=${Geometry.angle(atoms[0], atoms[1], atoms[2]).toFixed(2)} deg`);
    setStatus("角度を変更しました。");
  }

  function measureAngle() {
    const atoms = selectedAtoms();
    if (atoms.length !== 3) { setStatus("Select exactly 3 atoms for angle A-B-C"); return; }
    const value = Geometry.angle(atoms[0], atoms[1], atoms[2]);
    byId("targetAngle").value = value.toFixed(2);
    setMeasure(`angle=${value.toFixed(2)} deg`);
  }

  function applyDihedral() {
    const atoms = selectedAtoms();
    if (atoms.length !== 4) { setStatus("Select exactly 4 atoms for dihedral A-B-C-D"); return; }
    const target = numberInput("targetDihedral",-180,180);
    if (!Number.isFinite(target)) return;
    const result=Geometry.setDihedral(atoms[0], atoms[1], atoms[2], atoms[3], target);
    pushHistory("setDihedral");
    Object.assign(atoms[3], result);
    renderAfterEdit(true);
    setMeasure(`dihedral=${Geometry.dihedral(atoms[0], atoms[1], atoms[2], atoms[3]).toFixed(2)} deg`);
    setStatus("二面角を変更しました。");
  }

  function measureDihedral() {
    const atoms = selectedAtoms();
    if (atoms.length !== 4) { setStatus("Select exactly 4 atoms for dihedral A-B-C-D"); return; }
    const value = Geometry.dihedral(atoms[0], atoms[1], atoms[2], atoms[3]);
    byId("targetDihedral").value = value.toFixed(2);
    setMeasure(`dihedral=${value.toFixed(2)} deg`);
    if(MV.Measurements){MV.Measurements.config(state,true).type="dihedral";render(true);}
  }

  function undo() {
    finishBondKeyEdit();
    const refit=history.undoStack.at(-1)?.refit;
    const previous = history.undo(state);
    if (!previous) return;
    setState(previous,!refit);
    setStatus("1つ前の編集に戻しました。");
  }

  function redo() {
    finishBondKeyEdit();
    const refit=history.redoStack.at(-1)?.refit;
    const next = history.redo(state);
    if (!next) return;
    setState(next,!refit);
    setStatus("編集をやり直しました。");
  }

  // Keep rows and their handlers while coordinates or selection change. A row
  // reads its current item, so undo/frame changes cannot retain stale objects.
  const tableCaches = new WeakMap();
  function syncStructureTable(selector, items, selection, valuesFor, atomTable, firstIndex=0) {
    const tbody = document.querySelector(selector);
    if (!tbody) return;
    const previous = tableCaches.get(tbody) || new Map(), next = new Map();
    let reordered = previous.size !== items.length, index = firstIndex;
    const oldOrder = previous.keys();
    for (const item of items) {
      const values = valuesFor(item, index), selected = selection.has(item.id);
      if (oldOrder.next().value !== item.id) reordered = true;
      let row = previous.get(item.id);
      if (!row) {
        const tr = document.createElement('tr'), cb = document.createElement('input');
        const cells = values.map(() => {const td=document.createElement('td');tr.appendChild(td);return td;});
        const td = document.createElement('td');cb.type='checkbox';td.appendChild(cb);tr.appendChild(td);
        row = {tr, cb, cells, values:[], item, selected:null, index:-1};
        cb.addEventListener('click', ev => ev.stopPropagation());
        cb.addEventListener('change', ev => {
          ev.stopPropagation();
          const ids = new Set(atomTable ? state.selectedAtomIds : state.selectedBondIds);
          if(cb.checked)ids.add(row.item.id);else ids.delete(row.item.id);
          (atomTable ? Model.setSelectedAtoms : Model.setSelectedBonds)(state, Array.from(ids));
          rerenderSelectionOnly();
        });
        tr.addEventListener('click', ev => {
          const current = row.item;
          if(atomTable)Model.toggleAtomSelection(state,current.id,additive(ev));
          else {
            Model.toggleBondSelection(state,current.id,additive(ev));
            Model.setSelectedAtoms(state,[current.atom1,current.atom2]);
            byId('bondOrder').value=String(current.order||1);byId('bondType').value=current.type||'covalent';
          }
          rerenderSelectionOnly();
        });
      }
      row.item = item;
      values.forEach((value,i)=>{if(row.values[i]!==value)row.cells[i].textContent=value;});
      if(row.selected!==selected){row.tr.classList.toggle('selected',selected);row.cb.checked=selected;}
      if(row.index!==index)row.cb.setAttribute('aria-label',`${index+1}番を選択`);
      row.values=values;row.selected=selected;row.index=index++;
      next.set(item.id,row);
    }
    if(reordered){tbody.innerHTML='';for(const row of next.values())tbody.appendChild(row.tr);}
    tableCaches.set(tbody,next);
  }

  const tablePageSize = 300;
  const tablePages = {atom:0,bond:0};

  function tablePage(kind, items) {
    const nav=byId(kind+"TablePages");
    const pageCount=items.length>2000?Math.ceil(items.length/tablePageSize):1;
    const page=Math.min(Math.max(0,tablePages[kind]),pageCount-1);
    tablePages[kind]=page;
    const first=page*tablePageSize;
    const last=pageCount===1?items.length:Math.min(first+tablePageSize,items.length);
    if(nav){
      nav.hidden=pageCount===1;
      if(!nav.hidden){
        byId(kind+"TablePageStatus").textContent=`${first+1}–${last} / ${items.length}`;
        byId(kind+"TablePrev").disabled=page===0;
        byId(kind+"TableNext").disabled=page===pageCount-1;
      }
    }
    return {rows:pageCount===1?items:items.slice(first,last),first};
  }

  function updateAtomTable() {
    const {rows,first}=tablePage("atom",state.atoms);
    syncStructureTable('#atomTable tbody',rows,state.selectedAtomIds,
      (atom,i)=>[String(i+1),atom.element,atom.x.toFixed(3),atom.y.toFixed(3),atom.z.toFixed(3)],true,first);
  }

  function updateBondTable() {
    const {rows,first}=tablePage("bond",state.bonds);
    const labels = new Map(state.atoms.map((atom,i)=>[atom.id,`${i+1}:${atom.element}`]));
    syncStructureTable('#bondTable tbody',rows,state.selectedBondIds,
      (bond,i)=>[String(i+1),labels.get(bond.atom1)||'?',labels.get(bond.atom2)||'?',String(bond.order),bond.type,bond.source],false,first);
  }

  function onKeyDown(e) {
    if (e.defaultPrevented) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : "";
    const editingText = tag === "textarea" || tag === "input" || tag === "select" || e.target?.isContentEditable;
    const inCanvas = canvasHasFocus();
    const key = e.key.toLowerCase();

    if(editingText || !inCanvas || e.isComposing || e.altKey || document.querySelector("dialog[open]")){finishBondKeyEdit();return;}
    if(bondKeyEdit&&(!e.repeat||bondKeyId(e)!==bondKeyEdit.keyId||e.ctrlKey||e.metaKey))finishBondKeyEdit();
    if(!e.shiftKey&&!e.ctrlKey&&!e.metaKey&&(key==="e"||key==="w")){
      consumeShortcut(e);
      if(!e.repeat)expandBondSelection(key==="w");
      return;
    }
    if(e.ctrlKey||e.metaKey){
      if(key==="a"){consumeShortcut(e);selectAll();return;}
      if(key==="r"){consumeShortcut(e);if(!e.repeat)selectInvert();return;}
      if(key==="z"){consumeShortcut(e);e.shiftKey?redo():undo();return;}
      if(key==="y"){consumeShortcut(e);redo();return;}
      return;
    }
    if(['[',']',',','.','<','>'].includes(key)){
      consumeShortcut(e);
      try{
        if(key==='['||key===']')editBondSide('rotate',key==='['?-5:5,e);
        else editBondSide('translate',key===','||key==='<'?-.1:.1,e);
      }catch(error){finishBondKeyEdit();throw error;}
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && !editingText) {
      consumeShortcut(e);
      if (state.selectedBondIds.size > 0) deleteSelectedBonds();
      else deleteSelected();
      return;
    }
    if (editingText && !inCanvas) return;
    if (key === "v" || key === "s") { consumeShortcut(e); setMode("select"); return; }
    if (key === "b") {
      consumeShortcut(e);if(e.repeat)return;
      if(state.selectedAtomIds.size>=2||e.shiftKey)editSelectedAtomBonds(Boolean(e.shiftKey));
      else setMode("bond");
      return;
    }
    if (key === "m") { consumeShortcut(e); setMode("move"); return; }
    if (key === "escape") { consumeShortcut(e); MV.Studio?.clearAxis(); clearSelection(); return; }
    if (key === "a" && !(e.ctrlKey || e.metaKey)) { consumeShortcut(e); selectAll(); return; }
    if (key === "1" || key === "2" || key === "3") { consumeShortcut(e); setSelectedBondOrder(Number(key)); return; }
    if (key === "r") {
      consumeShortcut(e);
      renderer.resetCamera();
      setStatus("表示をリセットしました。");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      consumeShortcut(e);
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      consumeShortcut(e);
      redo();
      return;
    }
  }

  function bind(id, event, handler) {
    const el = byId(id);
    if (el) el.addEventListener(event, ev=>{try{if(event==='click'&&['toolSelect','toolBond','toolMove','btnToggleMove','btnAddAtom','btnAddFragment','btnDeleteSel','btnChangeElem','btnAddBond','btnUpdateBond','btnDeleteBond','btnReinferBonds','btnApplyDistance','btnApplyAngle','btnApplyDihedral','btnApplyCharge','btnTranslate','btnCenterOrigin','cellLowerTriangular','btnSelectAll','btnSelectNone','btnSelectInvert','btnSelectByElem'].includes(id))useDisplayedStructure();const result=handler(ev);if(result?.catch)result.catch(report);}catch(error){report(error);}});
  }

  function wireUI() {
    bind("btnRender", "click", loadFromTextarea);
    bind("btnImportMol", "click", loadMolFromTextarea);
    bind("btnToggleMove", "click", toggleMoveMode);
    bind("toolSelect", "click", () => setMode("select"));
    bind("toolBond", "click", () => setMode("bond"));
    bind("toolMove", "click", () => setMode("move"));
    for(const [id,key,label] of viewToggles)bind(id,"click",()=>{
      const value=!state.viewSettings[key];
      setViewSettings({[key]:value});
      if(!value&&key!=="showAxes"&&getDisplayedState().viewSettings.afirOverlay){
        setStatus(`AFIR編集中は原子番号と元素記号を表示します。編集を終えると${label}が非表示になります。`);
      }else setStatus(label+(value?"を表示しました。":"を非表示にしました。"));
    });
    bind("btnCopyXYZ", "click", copyXYZ);
    bind("btnDownloadXYZ", "click", downloadXYZ);
    bind("btnCopyMol", "click", copyMol);
    bind('btnCopySelection','click',copySelection);
    bind('btnPasteSelection','click',pasteSelection);
    bind("btnDownloadSdf", "click", downloadSDF);
    bind("btnUndo", "click", undo);
    bind("btnRedo", "click", redo);
    bind("btnClearSel", "click", clearSelection);
    bind("btnDeleteSel", "click", deleteSelected);
    bind("btnChangeElem", "click", changeSelectedElement);
    bind("btnAddAtom", "click", addAtom);
    bind("btnAddFragment", "click", openFragmentDialog);
    bind("btnSelectAll", "click", selectAll);
    bind("btnSelectNone", "click", selectNone);
    bind("btnSelectInvert", "click", selectInvert);
    bind("btnSelectByElem", "click", selectByElement);
    for(const [id,mode] of [['selectByNumber','replace'],['addByNumber','append'],['addByRadius','radius']])
      bind(id, 'click', () => selectFromList(mode));
    for(const [id,mode] of [['atomNumberList','replace'],['selectionRadius','radius']])
      bind(id, 'keydown', ev => {if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();selectFromList(mode);}});
    bind("styleSelect", "change", onStyleChange);
    for(const [kind,refresh] of [["atom",updateAtomTable],["bond",updateBondTable]]){
      bind(kind+"TablePrev","click",()=>{tablePages[kind]--;refresh();});
      bind(kind+"TableNext","click",()=>{tablePages[kind]++;refresh();});
    }
    bind("cartoonMode","change",event=>setViewSettings({cartoonMode:event.target.value}));
    for(const [id,key] of transparencyControls)bind(id,"input",event=>{
      setViewSettings({[key]:1-Number(event.target.value)/100},true);
    });
    bind("btnAddBond", "click", addBondFromSelection);
    bind("btnUpdateBond", "click", updateSelectedBonds);
    bind("btnDeleteBond", "click", deleteSelectedBonds);
    bind("btnReinferBonds", "click", reinferBonds);
    bind("btnApplyDistance", "click", applyDistance);
    bind("btnMeasureDistance", "click", measureDistance);
    bind("btnApplyAngle", "click", applyAngle);
    bind("btnMeasureAngle", "click", measureAngle);
    bind("btnApplyDihedral", "click", applyDihedral);
    bind("btnMeasureDihedral", "click", measureDihedral);
    bind("btnFragApply", "click", ev => {
      ev.preventDefault();
      if(applyFragment()!==false) byId("fragDialog").close();
    });
    document.addEventListener("keydown", e=>{try{onKeyDown(e);}catch(error){report(error);}}, true);
    document.addEventListener('copy',onFragmentClipboard);
    document.addEventListener('paste',onFragmentClipboard);
    document.addEventListener('keyup',e=>{if(bondKeyEdit&&bondKeyId(e)===bondKeyEdit.keyId)finishBondKeyEdit();},true);
    document.addEventListener('pointerdown',finishBondKeyEdit,true);
    document.addEventListener('focusout',finishBondKeyEdit,true);
    document.addEventListener('visibilitychange',()=>{if(document.hidden){finishBondKeyEdit();flushSave();}});
    global.addEventListener('blur',finishBondKeyEdit);
  }

  function safeFilename(){return String(state.metadata.title||'structure').replace(/[\\/:*?"<>|\r\n]/g,'_').slice(0,80)||'structure';}
  function exampleState(name){
    const xyz={water:'3\nWater\nO 0 0 0\nH 0.9572 0 0\nH -0.239987 0.926627 0',methane:'5\nMethane\nC 0 0 0\nH .629 .629 .629\nH -.629 -.629 .629\nH -.629 .629 -.629\nH .629 -.629 -.629',ethanol:'9\nEthanol\nC -0.75 0 0\nC .75 0 0\nO 1.35 1.20 0\nH -1.13 .51 .89\nH -1.13 .51 -.89\nH -1.13 -1.02 0\nH 1.13 -.51 .89\nH 1.13 -.51 -.89\nH 2.30 1.10 0'};
    if(name!=='benzene')return IO.parseXYZToState(xyz[name]);
    const atoms=[];for(const [element,r] of [['C',1.397],['H',2.48]])for(let i=0;i<6;i++)atoms.push(Model.createAtom({element,x:r*Math.cos(i*Math.PI/3),y:r*Math.sin(i*Math.PI/3),z:0}));
    const result=Model.createState({atoms,metadata:{title:'Benzene',sourceFormat:'sample'}});
    for(let i=0;i<6;i++){Model.addOrUpdateBond(result,atoms[i].id,atoms[(i+1)%6].id,i%2?1:2,'covalent','manual');Model.addOrUpdateBond(result,atoms[i].id,atoms[i+6].id,1,'covalent','manual');}return result;
  }
  function setupStudio(){
    restoreDisplayPreferences();
    ['addElem','editElem','selByElem'].forEach(id=>{const el=byId(id);el.replaceChildren(...IO.ELEMENTS.map(e=>{const o=document.createElement('option');o.value=e;o.textContent=e;return o;}));});
    byId('addElem').value='C';byId('editElem').value='C';byId('addMode').value='custom';
    const aromatic=document.createElement('option');aromatic.value='4';aromatic.textContent='芳香族';byId('bondOrder').append(aromatic);
    document.querySelectorAll('[data-close]').forEach(el=>el.addEventListener('click',()=>byId(el.dataset.close).close()));
    document.querySelectorAll('dialog').forEach(dialog=>{
      let backdropDown=false;
      const outside=e=>{const r=dialog.getBoundingClientRect();return e.target===dialog&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom);};
      dialog.addEventListener('pointerdown',e=>{backdropDown=e.button===0&&e.isPrimary!==false&&outside(e);});
      dialog.addEventListener('pointercancel',()=>{backdropDown=false;});
      dialog.addEventListener('close',()=>{backdropDown=false;});
      dialog.addEventListener('click',e=>{
        const dismiss=backdropDown&&outside(e);backdropDown=false;
        // Match the Close button: do not submit settings or cancel an engine job.
        if(dismiss)dialog.close();
      });
    });
    bind('toolBox','click',()=>setMode('box'));
    function rectangleConstraintMode(mode) {
      if (editMode===mode) {setMode('select');return;}
      if (MV.EngineUI?.isBusy()||MV.AFIRUI?.isBusy()) throw Error('計算中は原子固定を変更できません。');
      MV.App.useDisplayedStructure();
      MV.ConstraintUI.flush();
      setMode(mode);
      renderer.canvas.focus({preventScroll:true});
      byId('viewer').scrollIntoView({block:'nearest'});
    }
    bind('constraintBoxAdd','click',()=>rectangleConstraintMode('freeze'));
    bind('constraintBoxRemove','click',()=>rectangleConstraintMode('unfreeze'));
    bind('toolFreeze','click',()=>editMode==='unfreeze'?setMode('select'):rectangleConstraintMode('freeze'));
    bind('btnOpen','click',()=>byId('fileInput').click());
    bind('btnDataFile','click',()=>byId('dataFile').click());
    let importRequest=0,draftRequest=0;
    bind('dataFile','change',async e=>{try{
      const f=e.target.files[0];if(!f)return;const request=++draftRequest,before=byId('dataText').value,base=state;
      const record=await MV.Formats.readText(f),format=MV.Formats.detect(record.text,f.name);
      if(request!==draftRequest||state!==base||renderer.previewOnly||byId('dataText').value!==before)throw Error('読み込み中に編集が変わったため、ファイルの適用を中止しました。');
      preserveCoordinateDraft();
      byId('dataText').value=record.text;xyzDirty=true;byId('inputFormat').value=format;syncXYZEditor();setStatus('ファイルを編集欄に読み込みました。「構造へ適用」で読み取ります。');
    }finally{e.target.value='';}});
    bind('btnPaste','click',()=>{byId('importError').textContent='';byId('importDialog').showModal();byId('xyz_input').focus();});
    bind('btnHelp','click',()=>byId('helpDialog').showModal());
    bind('btnExport','click',()=>{byId('exportText').value=IO.stateToXYZText(freezeDisplayedStructure());byId('exportMessage').textContent='';byId('exportDialog').showModal();});
    bind('btnDownloadMol3000','click',()=>downloadText(IO.stateToMolV3000Text(getDisplayedState()),'structure.mol'));
    bind('btnExportText','click',()=>byId('exportText').value=IO.stateToXYZText(freezeDisplayedStructure()));
    bind('btnSaveProject','click',()=>{downloadText(IO.stateToProjectText(getDisplayedState()),safeFilename()+'.json');setStatus('プロジェクトを保存しました。');});
    bind('btnNew','click',()=>{preserveCoordinateDraft();pushHistory('new');state=Model.createState({viewSettings:state.viewSettings});setMode('select');render(false);setStatus('新規構造です。原子追加またはサンプルから始めてください。');});
    bind('structureTitle','change',()=>{pushHistory('rename');state.metadata.title=byId('structureTitle').value.trim()||'無題の構造';saveLocal();syncUI();});
    const readFiles=async files=>{
      if(!files?.length)return;
      const request=++importRequest;
      if(files.length===1&&MV.OrbitalsUI?.canOpen(files[0]))return MV.OrbitalsUI.openFile(files[0]);
      if(files.length===1&&/\.cdxml$/i.test(files[0].name))return MV.Studio.openDrawingFile(files[0]);
      const before=IO.stateToProjectText(state),draft=coordinateDraftText();
      setStatus('構造ファイルを読み込んでいます…');
      let next, vibration, tensorRecords=[];
      const analysisWarnings=[];
      const file=files[0];
      if(files.length===1&&/\.(?:log|out|txt|hess|json)$/i.test(file.name)&&(MV.VibrationImport||MV.Polarizability)){
        const record=await MV.Formats.readText(file);
        if(request!==importRequest)return;
        if(/\.json$/i.test(file.name)&&MV.ResultLibrary?.isArchive(record.text)){
          await MV.ResultLibrary.importText(record.text);
          setStatus('計算結果一覧を開きました。');return;
        }
        try{vibration=MV.VibrationImport?.parse(record.text,record.name);}
        catch(error){analysisWarnings.push('振動解析: '+error.message);}
        if(/\.(?:log|out|txt)$/i.test(file.name)){
          try{tensorRecords=MV.Polarizability?.parseGaussianLog(record.text)??[];}
          catch(error){analysisWarnings.push('分極率: '+error.message);}
        }
        if(!vibration&&!tensorRecords.length&&analysisWarnings.length)throw Error(analysisWarnings.join(' / '));
        if(vibration)next=vibration.state;
        else if(tensorRecords.length){
          const geometry=tensorRecords.findLast(tensor=>tensor.geometry)?.geometry;
          if(geometry){
            try{next=MV.Formats.parse(record.text,'auto',{filename:record.name});}
            catch{
              const atoms=geometry.symbols.map((element,i)=>{const [x,y,z]=geometry.positions[i];return {element,x,y,z};});
              next=Model.createState({atoms,metadata:{title:record.name,sourceFile:record.name,sourceFormat:'gaussian-log'}});
              Bonding.refreshInferredBonds(next);
            }
          }
        }else next=MV.Formats.parse(record.text,'auto',{filename:record.name});
      }else next=await MV.Formats.readFiles(files);
      if(request!==importRequest)return;
      if(IO.stateToProjectText(state)!==before||coordinateDraftText()!==draft)throw Error('読み込み中に構造・編集が変わったため、適用を中止しました。再度ファイルを開いてください。');
      if(next)loadImportedState(next);
      if(tensorRecords.length)MV.PolarizabilityUI?.setRecords(tensorRecords,file.name,{show:!vibration});
      if(vibration){
        MV.VibrationUI.set(vibration.vibrations,state,vibration.summary);
        MV.VibrationUI.show();
      }else if(tensorRecords.length&&!next)setStatus('分極率テンソルを読み込みました。');
      if(analysisWarnings.length){
        setStatus(analysisWarnings.join(' / '),true);
        if(!vibration)byId('polarizabilityStatus').textContent+=' '+analysisWarnings.join(' / ');
      }
    };
    bind('fileInput','change',async e=>{try{await readFiles(e.target.files);}catch(error){report(error);}finally{e.target.value='';}});
    const app=document.querySelector('.mv-app');
    app.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files')){e.preventDefault();app.classList.add('drag-over');}});
    app.addEventListener('dragleave',e=>{if(!app.contains(e.relatedTarget))app.classList.remove('drag-over');});
    app.addEventListener('drop',async e=>{e.preventDefault();app.classList.remove('drag-over');try{await readFiles(e.dataTransfer.files);}catch(error){report(error);}});
    document.querySelectorAll('[data-example]').forEach(el=>el.addEventListener('click',()=>{
      const sample=exampleState(el.dataset.example);
      sample.viewSettings={...state.viewSettings};
      preserveCoordinateDraft();
      pushHistory('sample');setState(sample,false);
      setStatus('サンプルを読み込みました。以前の構造は「戻す」で復元できます。');
    }));
    const tabs=[...document.querySelectorAll('[data-tab]')];
    function activate(tab){tabs.forEach(t=>{const active=t===tab;t.setAttribute('aria-selected',String(active));t.tabIndex=active?0:-1;byId('pane-'+t.dataset.tab).hidden=!active;});}
    tabs.forEach((tab,i)=>{tab.tabIndex=i===0?0:-1;tab.addEventListener('click',()=>activate(tab));tab.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;activate(tabs[next]);tabs[next].focus();});});
    bind('btnApplyCharge','click',()=>{const atoms=selectedAtoms();if(atoms.length!==1)return;const charge=numberInput('atomCharge',-15,15);if(!Number.isInteger(charge))throw Error('形式電荷は整数にしてください。');pushHistory('charge');atoms[0].charge=charge;render(true);setStatus('形式電荷を変更しました。');});
    bind('dataText','input',()=>{
      if(renderer.previewOnly)return;
      const dirty=byId('dataText').value!==xyzDisplayBase;
      // While typing, only a change of dirty state requires UI synchronization.
      if(dirty!==xyzDirty){xyzDirty=dirty;syncXYZEditor();}
    });
    bind('coordinateFormat','change',()=>{
      const select=byId('coordinateFormat'),target=select.value;
      if(renderer.previewOnly){syncXYZEditor();return;}
      try{if(xyzDirty)applyXYZEditor();select.value=target;if(target==='mol3000'&&(state.metadata.cell||largeMacromolecule(state)))throw Error('周期セルや大きなPDB・mmCIF構造の座標欄にはXYZを使います。');syncXYZEditor();}
      catch(error){select.value=/V3000/.test(byId('dataText').value)?'mol3000':'xyz';report(error);}
    });
    bind('xyzHeader','change',()=>{
      if(renderer.previewOnly){syncXYZEditor();saveDisplayPreference('xyzHeader');return;}
      try{
        if(xyzDirty){const draft=parseEditorXYZ(byId('dataText').value);if(draft.metadata.trajectory)throw Error('1フレームのみ入力してください。');
          const schema=IO.normalizeXYZInput(byId('dataText').value).trimStart().split('\n',2)[1]?.match(/\bProperties=(\S+)/i)?.[1].split(':')||[];
          // move_mask columns become restraints during parsing and are omitted by editorXYZ.
          const mask=schema.some((field,i)=>i%3===0&&['move_mask','mv_fractional_move'].includes(field));
          if(mask||(!byId('xyzHeader').checked&&draft.atoms.some(a=>Object.keys(a.xyzExtras||{}).length)))
            throw Error('拡張XYZの追加列を保持するには、先に「構造へ適用」を押してください。');
          if(!/^\s*\d+\s*\n/.test(IO.normalizeXYZInput(byId('dataText').value)))draft.metadata={...state.metadata,...draft.metadata,title:state.metadata.title,cell:draft.metadata.cell||state.metadata.cell};
          byId('dataText').value=editorXYZ(draft);
        }
        syncXYZEditor();
        saveDisplayPreference('xyzHeader');
      }catch(error){byId('xyzHeader').checked=!byId('xyzHeader').checked;byId('xyzEditStatus').textContent='ヘッダーを切り替えられません。'+error.message;}
    });
    bind('dataReset' ,'click',()=>{if(renderer.previewOnly){MV.VibrationUI?.restore();byId('profileRestore').click();}else{preserveCoordinateDraft();byId('inputFormat').value='auto';}syncXYZEditor();});
    bind('cellLowerTriangular','click',()=>{try{if(xyzDirty)applyXYZEditor();MV.App.change('lower triangular cell',s=>{MV.Periodic.lowerTriangular(s);},true);setStatus('原子と格子を一緒に回転し、TVを下三角化しました。');}catch(error){report(error);}});
    bind('dataApply','click',()=>{try{applyXYZEditor();}catch(error){byId('xyzEditStatus').textContent=error.message;report(error);}});
    bind('btnDataDock','click',()=>{
      MV.PanelLayout?.showInspector('coordinates');
      const editor=byId('dataText');
      editor.focus({preventScroll:true});
      editor.scrollIntoView?.({block:'nearest'});
    });
    bind('btnTranslate','click',()=>{const delta=['translateX','translateY','translateZ'].map(id=>numberInput(id));if(!state.selectedAtomIds.size)return;pushHistory('translate');selectedAtoms().forEach(a=>['x','y','z'].forEach((k,i)=>a[k]+=delta[i]));renderAfterEdit(true);setStatus('選択原子を平行移動しました。');});
    bind('btnFit','click',()=>renderer.fit());
    bind('btnResetCamera','click',()=>{renderer.resetCamera();setStatus('カメラの向き・拡大率・表示位置をリセットしました。');});
    bind('btnCenterOrigin','click',()=>{try{MV.App.change('center of mass to origin',s=>{const c=Geometry.centerOfMass(s.atoms);s.atoms.forEach(a=>{a.x-=c.x;a.y-=c.y;a.z-=c.z;});},true);setStatus('全原子の質量重心を原点へ移動しました。格子ベクトルは維持されます。「戻す」で復元できます。');}catch(error){report(error);}});
    bind('btnZoomIn','click',()=>{renderer.zoom=Math.min(12,renderer.zoom*1.2);renderer.draw();});
    bind('btnZoomOut','click',()=>{renderer.zoom=Math.max(.1,renderer.zoom/1.2);renderer.draw();});
    [['XY',0,0],['XZ',Math.PI/2,0],['YZ',0,Math.PI/2]].forEach(([name,x,y])=>bind('btnView'+name,'click',()=>{renderer.setViewAngles(x,y);renderer.draw();}));
    bind('btnPNG','click',()=>{const a=document.createElement('a');a.download=safeFilename()+'.png';a.href=renderer.canvas.toDataURL('image/png');a.click();setStatus('表示画像を保存しました。');});
    bind('btnExpandSelection','click',()=>{expandBondSelection(false);renderer.focusCanvas();});
    bind('btnSelectConnected','click',()=>{expandBondSelection(true);renderer.focusCanvas();});
    global.addEventListener('pagehide',()=>flushSave());
    global.addEventListener('storage',event=>{
      if((event.key===projectKey||event.key===null)&&event.newValue!==lastSavedProject)warnSaveConflict();
    });
  }

  function init() {
    renderer = new Renderer3DMol("viewer");
    renderer.onStateRendered=()=>{syncXYZEditor();syncPDBSequence();MV.OrbitalsUI?.sync?.();MV.BuriedVolumeUI?.sync();};
    renderer.ensureViewer();
    renderer.onAtomContextSelect = atomId => {
      const wasSelected=state.selectedAtomIds.has(atomId);
      Model.toggleAtomSelection(state,atomId,true);Model.setSelectedBonds(state,[]);
      rerenderSelectionOnly();setStatus(wasSelected?'原子の選択を解除しました。':'原子を追加選択しました。Altドラッグで選択原子群を操作できます。');
    };
    // Both handlers synchronously repaint the selection or the edited structure.
    renderer.onAtomClick = handleAtomClick;
    renderer.onBondClick = handleBondClick;
    renderer.onGroupDragStart = startGroupDrag;
    renderer.onGroupDrag = transformGroup;
    renderer.onAtomDragStart = handleAtomDragStart;
    renderer.onAtomsDrag = handleAtomsDrag;
    renderer.onDragEnd = handleCanvasDragEnd;
    renderer.onBoxSelect = handleBoxSelect;
    renderer.onBlankClick = () => clearSelection();
    renderer.onKeyDown = e=>{try{onKeyDown(e);}catch(error){report(error);}};
    wireUI();
    MV.PDBSequenceUI?.wire(selectPDBResidue,syncPDBSequence);
    setupStudio();
    setMode("select");
    const styleSelect = byId("styleSelect");
    if (styleSelect) styleSelect.value = state.viewSettings.style;
    const initial = byId("xyz_input").value.trim();
    if (initial) loadFromTextarea(); else {
      try{
        lastSavedProject=localStorage.getItem(projectKey);
        if(lastSavedProject!==null){
          state=IO.parseProject(lastSavedProject);
          setStatus('前回の編集を復元しました。');
        }else state=exampleState('water');
      }catch(error){
        state=exampleState('water');
        if(lastSavedProject!==null){restoreFailed=true;warnSaveConflict();}
        else byId('saveState').textContent='自動保存を利用できません。';
        setStatus('前回の編集を復元できませんでした。水のサンプルを表示しています。',true);
      }
      // Merely opening a tab must not write a project, especially after a failed restore.
      render(false,false);
    }
  }

  MV.App = {
    init,
    getState: function () { return state; },
    getDisplayedState, freezeDisplayedStructure, useDisplayedStructure, removeCell,
    hasCoordinateDraft: () => xyzDirty, preserveCoordinateDraft,
    save: saveLocal,
    setState, setViewSettings, loadImportedState,
    renderer: () => renderer,
    change(label, fn, fit=false) { const next=Model.cloneEditableState(state); const result=fn(next)||next; pushHistory(label,fit); setState(result,!fit); },
    setStatus, loadText
  };
})(window);

