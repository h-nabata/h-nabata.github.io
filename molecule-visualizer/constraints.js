/* Fixed Cartesian coordinates: stable IDs in projects, zero-based indices on the wire. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MoleculeVisualizer.Constraints=api;})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const defaults=()=>({schema:'molecule-fixed-atoms/1',enabled:false,fixedAtomIds:[]});
  function config(state){
    const c=state.metadata?.constraints||defaults();
    if(c.schema!=='molecule-fixed-atoms/1'||typeof c.enabled!=='boolean'||!Array.isArray(c.fixedAtomIds)||c.fixedAtomIds.some(id=>typeof id!=='string')||new Set(c.fixedAtomIds).size!==c.fixedAtomIds.length)throw Error('原子固定の設定が不正です。「すべて解除」で指定し直してください。');
    return c;
  }
  function indices(state){
    const c=config(state);if(!c.enabled)return [];
    const selected=new Set(c.fixedAtomIds);
    const fixed=state.atoms.flatMap((a,i)=>selected.has(a.id)?[i]:[]);
    if(fixed.length!==selected.size)throw Error('固定対象に削除済みの原子があります。原子固定を指定し直してください。');
    if(fixed.length&&fixed.length===state.atoms.length)throw Error('全原子は固定できません。可動原子を1個以上残してください。');
    return fixed;
  }
  function parse(text,atoms){
    const set=new Set();
    for(const token of text.trim().split(/[\s,、]+/).filter(Boolean)){
      const match=/^(\d+)(?:-(\d+))?$/.exec(token);if(!match)throw Error('原子番号は「1, 4-8」の形式で指定してください。');
      const a=Number(match[1]),b=Number(match[2]||match[1]);
      if(a<1||b<a||b>atoms.length)throw Error(`原子番号は1〜${atoms.length}の範囲で指定してください。`);
      for(let n=a;n<=b;n++)set.add(atoms[n-1].id);
    }
    return [...set];
  }
  function forJob(state,data,info){
    if(data.mode==='evaluate')return [];
    const fixed=indices(state);if(!fixed.length)return [];
    const path=['perpendicular','neb','cineb','lup'].includes(data.mode);
    if((!path&&!['optimize','afir','scan','md'].includes(data.mode))||data.vibrations)throw Error('原子固定はMIN・AFIR・緩和スキャン・経路緩和・固定体積MD専用です。TS・IRC・振動解析で使用するには解除してください。');
    if(path&&!info?.pathFixedAtoms)throw Error('経路専用の原子固定に対応するbridge.pyへ更新して再接続してください。');
    if(path){
      for(const image of data.images)for(const i of fixed){
        const anchor=data.images[0][i];
        if(image[i].some((value,axis)=>Math.abs(value-anchor[axis])>1e-8))throw Error('経路の固定原子には全ノードで同じCartesian座標を指定してください。');
        image[i]=anchor.slice();
      }
    }
    if(data.mode==='md'){
      if(!info?.molecularDynamics?.fixedAtoms)throw Error('原子固定MDに対応するbridge.pyへ更新して再接続してください。');
      if(data.md.ensemble==='npt'||data.md.recordPressure)throw Error('原子固定には圧力記録を使わないNVE・NVTを指定してください。');
    }else if(info&&!info.fixedAtoms)throw Error('原子固定を使うには、最新のbridge.pyに差し替えて再起動・再接続してください。');
    if(JSON.stringify(state.atoms.map(a=>a.element))!==JSON.stringify(data.symbols))throw Error('原子固定を一括計算へ適用するには、現在の構造と入力全構造の元素・File-orderを一致させてください。');
    return fixed;
  }
  function attach(frame,fixed){frame.metadata.constraints={schema:'molecule-fixed-atoms/1',enabled:fixed.length>0,fixedAtomIds:fixed.map(i=>frame.atoms[i].id)};return frame;}
  function checkPositions(images,initial,fixed){
    for(const p of images)for(const i of fixed)for(let k=0;k<3;k++)if(p?.[i]?.[k]!==initial[i][k])throw Error('固定原子の座標が変化した結果は使用できません。');
  }
  function validateResult(r,data){
    const fixed=data.fixedAtoms||[];if(!fixed.length)return;
    if(JSON.stringify(r.fixedAtoms)!==JSON.stringify(fixed))throw Error('結果の原子固定条件が入力と一致しません。');
    checkPositions(r.images,data.images[0],fixed);
    if(r.trajectory)checkPositions(r.trajectory.images,data.images[0],fixed);
  }
  return {defaults,config,indices,parse,forJob,attach,checkPositions,validateResult};
});
