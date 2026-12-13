/* Keep measured structures only. A result may also carry an optimization
 * trajectory, engine provenance and credentials in the enclosing job. None of
 * those objects should become part of an exported structure. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  const bands=['neb','cineb','lup','perpendicular'];
  const modes=[...bands,'optimize','ts','afir','dsafir','irc','scan','evaluate','vibrations','md'];
  const text=(s,max)=>typeof s==='string'?s.replace(/\u0000/g,'').trim().slice(0,max):'';
  const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);

  function select(r,endpointMode,pathMethod){
    const n=r.images.length,last=n-1;
    if(bands.includes(r.mode)||r.mode==='dsafir'){
      const ds=r.mode==='dsafir';
      if(n<(ds?2:3))throw Error('経路に必要な構造が不足しています。');
      const suffix=ds?'':endpointMode==='relax'?'・緩和':'・固定';
      const rows=[[0,'start','始点'+suffix]];
      if(r.climbingImage!=null){
        const i=r.climbingImage;
        if(!['cineb','lup'].includes(r.mode)||pathMethod==='string'||!Number.isInteger(i)||i<1||i>=last)
          throw Error('登坂ノードの位置または計算法が不正です。');
        rows.push([i,'ci',r.diagnostics?.climbingBracketed===false?'登坂点（極大未確認）':'登坂点（TS候補）']);
      }else if(n>2&&(!ds||r.dsafir?.connected)){
        // A monotone band still has a highest interior node, but it may be
        // lower than an endpoint. Never infer a transition state from rank.
        let best=1;
        for(let k=2;k<last;k++)if(r.energies[k]>r.energies[best])best=k;
        rows.push([best,'peak','中間最高点']);
      }
      rows.push([last,'end','終点'+suffix]);
      return rows;
    }
    if(r.mode==='irc'){
      // For one-sided paths the starting saddle is itself an end of the array.
      const i=r.tsIndex;
      if(!Number.isInteger(i)||i<0||i>last)throw Error('IRCの起点が不正です。');
      const rows=[[i,'origin','IRC起点（TS候補）']];
      if(i>0)rows.unshift([0,'start','IRC逆方向端点']);
      if(i<last)rows.push([last,'end','IRC順方向端点']);
      return rows;
    }
    if(r.mode==='scan'||r.mode==='evaluate'){
      if(n>400||n*r.symbols.length>250000)throw Error('スキャンまたは評価の構造数・合計原子数が上限を超えています。');
      return r.images.map((_,i)=>[i,'frame',r.mode==='scan'?'スキャン点':'エネルギー評価']);
    }
    const [role,label]={
      optimize:['minimum','構造最適化'],ts:['ts','TS最適化'],afir:['final','人工力下の最終構造'],
      md:['final','MD最終構造'],vibrations:['frame','振動解析']
    }[r.mode];
    return [[last,role,label]];
  }

  // Older jobs may only have editor atom IDs. A node inserted during a
  // relaxation inherits the input frame on its left, just as in EngineUI.
  function inputFrame(r,j,index){
    const frames=j.frames;
    if(!frames?.length)return j.original;
    if(r.mode==='evaluate')return frames[index];
    if(!bands.includes(r.mode))return frames[0];
    if(frames.length===r.images.length)return frames[index];
    if(r.nodeIds){
      const ids=j.data?.nodeIds??frames.map((_,k)=>'node-'+k);
      for(let i=index;i>=0;i--){
        const frame=frames[ids.indexOf(r.nodeIds[i])];
        if(frame)return frame;
      }
    }
    return index===r.images.length-1?frames.at(-1):frames[0];
  }

  function extract(r,j={}){
    const d=j.data||{},mode=r?.mode;
    if(!modes.includes(mode)||(d.mode!=null&&d.mode!==mode))throw Error('計算法が不明または入力と一致しません。');
    if(r.units?.energy!=='eV'||r.units?.length!=='angstrom'||(r.units.force!=null&&r.units.force!=='eV/angstrom'))
      throw Error('計算結果にはeVとÅ単位のデータが必要です。');
    const symbols=r.symbols;
    if(!Array.isArray(symbols)||!symbols.length||symbols.length>2000||!symbols.every(s=>typeof s==='string'&&/^[A-Z][a-z]?$/.test(s))||
       (d.symbols!=null&&!same(symbols,d.symbols)))throw Error('計算結果の元素または原子順が不正です。');
    const n=r.images?.length;
    if(!Array.isArray(r.images)||!n||n>40001||!Array.isArray(r.energies)||r.energies.length!==n||
       !r.energies.every(Number.isFinite))throw Error('構造数と有限なエネルギーの数が一致しません。');
    if(r.atomIds!=null&&d.atomIds!=null&&!same(r.atomIds,d.atomIds))throw Error('計算結果の原子IDが入力と一致しません。');
    const charge=r.charge??d.charge??d.config?.charge??0,multiplicity=r.multiplicity??d.multiplicity??d.config?.multiplicity??1;
    if(!Number.isInteger(charge)||!Number.isInteger(multiplicity)||multiplicity<1||
       (d.charge!=null&&d.charge!==charge)||(d.multiplicity!=null&&d.multiplicity!==multiplicity))
      throw Error('計算結果の電荷または多重度が不正です。');
    const endpointMode=r.endpointMode??d.endpointMode??'fixed';
    if(bands.includes(mode)&&(!['fixed','relax'].includes(endpointMode)||(d.endpointMode!=null&&d.endpointMode!==endpointMode)))
      throw Error('経路の端点条件が不正です。');
    if(r.nodeIds!=null&&(!Array.isArray(r.nodeIds)||r.nodeIds.length!==n||new Set(r.nodeIds).size!==n||
       !r.nodeIds.every(id=>typeof id==='string'&&id.length&&id.length<=200)))
      throw Error('経路のノードIDが不正です。');
    const engine=text(r.engine,80)||'不明';
    let method=text(r.method,512)||engine;
    if(d.modelF&&MV.ModelF)method=(method+' · '+MV.ModelF.label(MV.ModelF.normalize(d.modelF))).slice(0,512);
    const bonds=d.forceField?.bonds??r.forceField?.bonds;
    if(bonds!=null&&(!Array.isArray(bonds)||bonds.length>symbols.length*16||bonds.length>symbols.length*(symbols.length-1)/2||
      !bonds.every(b=>Array.isArray(b)&&b.length===3&&b[0]!==b[1]&&[1,1.5,2,3].includes(b[2])&&
        b.slice(0,2).every(k=>Number.isInteger(k)&&k>=0&&k<symbols.length))))throw Error('力場の結合情報が不正です。');
    const pathMethod=mode==='lup'?(r.pathMethod??(d.lup?.climbing===false?'string':'lup-ci-string')):null;
    if(mode==='lup'&&(!['string','lup-ci-string'].includes(pathMethod)||
       (d.lup?.climbing!=null&&d.lup.climbing!==(pathMethod==='lup-ci-string'))))
      throw Error('String法の登坂条件が不正です。');
    return select(r,endpointMode,pathMethod).map(([index,role,roleLabel])=>{
      const p=r.images[index],c=r.cells?.[index]??r.cell??d.cell;
      if(!Array.isArray(p)||p.length!==symbols.length||!p.every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)))
        throw Error('計算結果の座標が不正です。');
      const frame=inputFrame(r,j,index);
      const ids=r.atomIds??d.atomIds??frame?.atoms?.map(a=>a.id)??symbols.map((_,i)=>'a'+(i+1));
      if(!Array.isArray(ids)||ids.length!==symbols.length||new Set(ids).size!==ids.length||
         !ids.every(v=>typeof v==='string'&&v.length&&v.length<=200))throw Error('計算結果の原子IDが不正です。');
      const title=text(frame?.metadata?.title,1024)||text(j.original?.metadata?.title,1024)||'構造';
      const outcome=mode==='scan'?r.scan?.nodes?.[index]??r:r;
      const converged=['md','evaluate','vibrations'].includes(mode)||typeof outcome.converged!=='boolean'?null:outcome.converged;
      const reason=mode==='vibrations'&&r.vibrations?.status==='failed'?'failed':text(outcome.reason,512)||'unknown';
      const rec={mode,role,roleLabel,title,engine,method,energyEV:r.energies[index],charge,multiplicity,
        symbols:symbols.slice(),atomIds:ids.slice(),positions:p.map(v=>v.slice()),
        cell:c==null?null:MV.Periodic.cell(c.vectors,c.pbc),converged,reason,
        steps:Number.isInteger(outcome.steps)?outcome.steps:null,index,count:n};
      if(bonds)rec.bonds=bonds.map(b=>b.slice());
      const formal=d.forceField?.formalCharges??r.forceField?.formalCharges;
      if(formal!=null){
        if(!Array.isArray(formal)||formal.length!==symbols.length||!formal.every(Number.isInteger)||
           formal.reduce((a,b)=>a+b,0)!==charge)throw Error('力場の形式電荷が不正です。');
        rec.formalCharges=formal.slice();
      }
      if(bands.includes(mode))rec.endpointMode=endpointMode;
      if(pathMethod)rec.pathMethod=pathMethod;
      if(r.nodeIds?.[index]!=null)rec.nodeId=r.nodeIds[index];
      if(Number.isFinite(r.imageFmax?.[index])&&(!bands.includes(mode)||role==='ci'||role==='peak'||endpointMode==='relax'))
        rec.fmax=r.imageFmax[index];
      if(r.vibrations?.status==='completed'&&Number.isInteger(r.vibrations.significantImaginaryCount))
        rec.imaginaryCount=r.vibrations.significantImaginaryCount;
      if(mode==='afir'){
        rec.biasEV=r.biasEnergies?.[index];rec.totalEV=r.biasedEnergies?.[index];
        if(!Number.isFinite(rec.biasEV)||!Number.isFinite(rec.totalEV)||Math.abs(rec.energyEV+rec.biasEV-rec.totalEV)>1e-7)
          throw Error('AFIRの物理エネルギー・人工項・合計の対応が不正です。');
      }
      return rec;
    });
  }
  function relaxation(s,r){
    const atomIds=s.atoms.map(a=>a.id),ids=new Map(atomIds.map((id,i)=>[id,i])),bonds=[];
    if(!Array.isArray(r.coordinates)||r.coordinates.length!==atomIds.length||
       !r.coordinates.every(p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite)))
      throw Error('構造緩和の座標が不正です。');
    // Match the covalent topology used by the worker. Aromatic bonds use 4
    // in the editor and 1.5 in the portable topology.
    for(const b of s.bonds){
      if(b.type&&b.type!=='covalent')continue;
      const i=ids.get(b.atom1),j=ids.get(b.atom2),order=Number(b.order)||1;
      if(i!=null&&j!=null&&i!==j)bonds.push([i,j,order===4?1.5:order]);
    }
    const m=s.metadata||{},c=m.cell;
    return {mode:'relax',role:'final',roleLabel:'構造を整える',title:text(m.title,1024)||'構造',
      engine:'ブラウザ',method:'幾何ひずみの緩和',energyEV:null,
      charge:m.totalCharge??s.atoms.reduce((v,a)=>v+(a.charge||0),0),multiplicity:m.multiplicity??1,
      symbols:s.atoms.map(a=>a.element),atomIds,bonds,formalCharges:s.atoms.map(a=>a.charge||0),positions:r.coordinates.map(p=>p.slice()),
      cell:c==null?null:MV.Periodic.cell(c.vectors,c.pbc),
      converged:r.reason==='converged',reason:r.reason,steps:r.steps,index:0,count:1};
  }
  MV.ResultExtract={extract,relaxation};
})(window);
