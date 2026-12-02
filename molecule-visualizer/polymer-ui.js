(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,$=id=>document.getElementById(id),app=()=>MV.App;
  let job=null,dialogEpoch=0;
  function message(text){$('polymerMessage').textContent=text;}
  function example(label,branch){
    const template=MV.Model.createState({atoms:[
      {id:'a1',element:'C',x:0,y:0,z:0},{id:'a2',element:'X1',x:-1,y:-1,z:1},
      {id:'a3',element:'X2',x:1,y:-1,z:-1},{id:'a4',element:'H',x:-0.63,y:0.63,z:-0.63},
      {id:'a5',element:branch,x:0.8,y:0.8,z:0.8}
    ],bonds:[2,3,4,5].map(n=>({atom1:'a1',atom2:'a'+n,order:1})),metadata:{title:label}});
    return MV.IO.stateToMolV3000Text(template);
  }
  function rows(){return [...$('polymerTemplates').querySelectorAll('fieldset')];}
  function counts(){
    const fields=rows();fields.forEach((field,i)=>{field.querySelector('legend').textContent='コモノマー '+(i+1);field.querySelector('[data-remove]').disabled=!!job||fields.length<=2;});
    $('polymerAdd').disabled=!!job||fields.length>=12;
  }
  function add(label='',text=''){
    const row=$('polymerTemplate').content.firstElementChild.cloneNode(true);
    const name=row.querySelector('[data-label]'),input=row.querySelector('textarea'),file=row.querySelector('input[type=file]');
    name.value=label;input.value=text;
    row.querySelector('[data-remove]').onclick=()=>{row.remove();counts();};
    let loadEpoch=0;
    file.onchange=async()=>{
      const f=file.files[0];
      if(!f)return;
      const oldText=input.value,request=++loadEpoch,epoch=dialogEpoch;
      try {
        if(f.size>1024*1024)throw Error('ファイルは1 MB以下にしてください。');
        const value=await f.text();
        if(!job&&request===loadEpoch&&epoch===dialogEpoch&&oldText===input.value&&$('polymerDialog').open&&row.isConnected)input.value=value;
      }catch(error){message(error.message);}
      finally{if(request===loadEpoch)file.value='';}
    };
    $('polymerTemplates').append(row);counts();return name;
  }
  function finish(j){
    if(job!==j)return;
    clearTimeout(j.timer);j.worker.terminate();job=null;
    $('polymerFields').disabled=false;$('polymerRun').disabled=false;$('polymerCancel').disabled=true;counts();
  }
  function cancel(){if(job){finish(job);message('生成を中止しました。構造は変更していません。');}}
  const field=(value,defaultValue=NaN)=>value.trim()===''?defaultValue:Number(value);
  function run(){
    if(job)return;
    try {
      if(app().hasCoordinateDraft())throw Error('座標欄の編集中の内容を適用するか、「現在の構造を再表示」で戻してから操作してください。');
      const items=rows().map(row=>({label:row.querySelector('[data-label]').value,weight:field(row.querySelector('[data-weight]').value),
        center:row.querySelector('[data-center]').value,reference:row.querySelector('[data-reference]').value,text:row.querySelector('textarea').value}));
      if(items.some(t=>!t.text.trim()||t.text.length>1024*1024))throw Error('各コモノマーの3D MOL/SDFデータを1 MB以下で入力してください。');
      const options={count:field($('polymerCount').value),seed:field($('polymerSeed').value),
        orientation:$('polymerOrientation').value,tacticity:$('polymerTacticity').value,sequence:$('polymerSequence').value,
        retention:field($('polymerRetention').value)/100,bondLength:field($('polymerBondLength').value,0)};
      const j={worker:new Worker('./polymer-worker.js?v=20261202'),signature:MV.IO.stateToProjectText(app().getState())};job=j;
      j.timer=setTimeout(()=>{if(job===j){finish(j);message('生成が30秒を超えました。重合度やテンプレート原子数を減らしてください。');}},30000);
      $('polymerFields').disabled=true;$('polymerRun').disabled=true;$('polymerCancel').disabled=false;
      message('共重合体を生成しています…');
      j.worker.onmessage=({data})=>{
        if(job!==j)return;
        finish(j);
        if(data.error){message(data.error);return;}
        try {
          if(!$('polymerDialog').open||app().hasCoordinateDraft()||MV.IO.stateToProjectText(app().getState())!==j.signature)
            throw Error('生成中に構造が変更されたため、結果は適用していません。');
          const next=MV.Model.createState(data.state);
          next.viewSettings={...app().getState().viewSettings};delete next.viewSettings.afirOverlay;
          app().change('generated copolymer',()=>next,true);
          $('polymerDialog').close();
          const units=next.metadata.polymer.units,detail=new Map();
          units.forEach(u=>detail.set(u.label,(detail.get(u.label)||0)+1));
          app().setStatus('共重合体を生成しました（'+[...detail].map(([label,n])=>label+' × '+n).join('、')+'）。「戻す」で前の構造に戻れます。');
          $('viewer').scrollIntoView({block:'center'});
        }catch(error){message(error.message);}
      };
      j.worker.onerror=()=>{if(job===j){finish(j);message('生成を実行できませんでした。構造は変更していません。');}};
      j.worker.postMessage({items,options});
    }catch(error){if(job)finish(job);message(error.message);}
  }
  document.addEventListener('DOMContentLoaded',()=>{
    if(!$('polymerDialog'))return;
    $('btnPolymer').onclick=()=>{app().freezeDisplayedStructure();if(!rows().length){add();add();}message('');$('polymerDialog').showModal();};
    $('polymerAdd').onclick=()=>add().focus();
    $('polymerExample').onclick=()=>{
      $('polymerTemplates').replaceChildren();
      add('A',example('フッ素置換単位','F'));add('B',example('塩素置換単位','Cl'));
      $('polymerCount').value=12;$('polymerSeed').value=1;$('polymerOrientation').value='head-tail';
      $('polymerSequence').value='random';$('polymerTacticity').value='as-drawn';
      $('polymerRetention').value=0;$('polymerBondLength').value='';
    };
    $('polymerRun').onclick=run;$('polymerCancel').onclick=cancel;$('polymerDialog').addEventListener('close',()=>{dialogEpoch++;cancel();});
  });
})(window);
