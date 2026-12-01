/* Cleave a three-dimensional bulk cell in the basis supplied by the user. */
(function(global) {
  'use strict';
  const MV = global.MoleculeVisualizer, P = MV.Periodic, M = MV.Model;
  const dot = (u,v) => u.reduce((s,x,i) => s+x*v[i],0);
  const cross = (u,v) => [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  const unit = v => v.map(x=>x/Math.hypot(...v));
  const fold = x => x-Math.floor(x+1e-10);

  // g >= 0, a*x+b*y=g; integer coefficients also give a primitive surface repeat.
  function bezout(a,b) {
    if (!b) return [Math.abs(a),Math.sign(a),0];
    const q=Math.trunc(a/b), [g,x,y]=bezout(b,a-q*b);
    return [g,y,x-q*y];
  }
  function surfaceBasis(indices,bulk) {
    const gcd=bezout(bezout(indices[0],indices[1])[0],indices[2])[0];
    const [h,k,l]=indices.map(i=>i/gcd);
    let u,v,w;
    if (!h && !k) {
      u=[1,0,0]; v=[0,l,0]; w=[0,0,l];
    } else {
      const [g,a,b]=bezout(h,k), [,m,n]=bezout(g,l);
      u=[k/g,-h/g,0]; v=[a*l,b*l,-g]; w=[a*m,b*m,n];
    }
    // u × v = (h,k,l), (h,k,l) · w = 1. Shorten the two planar
    // vectors by integer row operations that preserve the 2D lattice.
    let first=P.cartesian(u,bulk),second=P.cartesian(v,bulk);
    for (;;) {
      if (dot(second,second)<dot(first,first)) [first,second]=[second,first];
      const q=Math.round(dot(first,second)/dot(first,first));
      if (!q) break;
      second=second.map((x,i)=>x-q*first[i]);
    }
    const third=P.cartesian(w,bulk);
    if (dot(cross(first,second),third)<0) second=second.map(x=>-x);
    return P.cell([first,second,third]);
  }
  function build(state,indices,layers,vacuum,periodicNormal=false) {
    const bulk=state.metadata.cell;
    if (!bulk?.pbc.every(Boolean)||!state.atoms.length) throw Error('原子を含む3方向周期のバルク構造を読み込んでください。');
    if (!Array.isArray(indices)||indices.length!==3||indices.some(i=>!Number.isInteger(i)||Math.abs(i)>32)||indices.every(i=>i===0)) throw Error('面指数は−32〜32の整数を3個入力してください。(0 0 0) は指定できません。');
    if (!Number.isInteger(layers)||layers<1||state.atoms.length*layers>2000) throw Error('厚さは1以上の整数、作成後の構造は2000原子以内で指定してください。');
    if (!Number.isFinite(vacuum)||vacuum<=0||vacuum>1000) throw Error('片側の真空幅は0より大きく1000 Å以下で指定してください。');
    if (state.bonds.some(b=>b.source!=='inferred')) throw Error('明示した結合を含む結晶の自動切断には対応していません。分子やポリマーを切断する場合は終端と結合次数を指定したスラブを読み込んでください。');
    if ((state.metadata.multiplicity??1)!==1) throw Error('バルクのスピン多重度からスラブの多重度を決められません。目的のスピン状態を指定したスラブを用意してください。');
    const opt=state.metadata.optimization;
    if (state.metadata.groupConstraints?.enabled||opt?.fixedComponents?.some(r=>r.enabled!==false)||opt?.rigidGroups?.some(r=>r.enabled!==false)||opt?.internalEnabled||(!state.metadata.selectiveImported && !opt && state.atoms.some(a=>a.selective && new Set(a.selective.map(x=>x.toUpperCase())).size>1)))
      throw Error('結晶面に合わせて座標軸が変わります。方向固定・原子団・内部座標の拘束を外した構造を使用してください。');
    const basis=surfaceBasis(indices,bulk), [a,b,c]=basis.vectors;
    const ex=unit(a), ez=unit(cross(a,b)), ey=cross(ez,ex);
    const flat=P.cell([[Math.hypot(...a),0,0],[dot(b,ex),dot(b,ey),0],[0,0,dot(c,ez)]],[true,true,false]);
    const atoms=[], fixed=[], old=state.metadata.constraints, frozen=new Set(old?.fixedAtomIds||[]);
    if (frozen.size && [...frozen].some(id=>!state.atoms.some(a=>a.id===id))) throw Error('削除済みの固定原子があります。固定対象を修正してください。');
    const sites=state.atoms.map(atom=>P.fractional(P.xyz(atom),basis).map(fold));
    for(let layer=0;layer<layers;layer++) state.atoms.forEach((original,i)=>{
      const f=sites[i].slice(); f[2]+=layer;
      const r=P.cartesian(f,basis), oriented=[dot(r,ex),dot(r,ey),dot(r,ez)];
      const projected=P.fractional(oriented,flat);
      const [x,y,z]=P.cartesian([fold(projected[0]),fold(projected[1]),projected[2]],flat);
      const atom=M.createAtom({id:layer?undefined:original.id, element:original.element,
        charge:original.charge, mol:original.mol, x,y,z,
        xyzExtras:Object.fromEntries(Object.entries(original.xyzExtras||{}).filter(([,attribute])=>attribute.values?.length===1))});
      atoms.push(atom);
      if(frozen.has(original.id)) fixed.push(atom.id);
    });
    const zs=atoms.map(a=>a.z), bottom=Math.min(...zs), top=Math.max(...zs);
    atoms.forEach(a=>a.z+=vacuum-bottom);
    const cell=P.cell([flat.vectors[0],flat.vectors[1],[0,0,top-bottom+2*vacuum]],[true,true,periodicNormal]);
    const metadata={cell,title:(state.metadata.title||'Bulk')+' ('+indices.join(' ')+')',sourceFormat:'slab'};
    if (Number.isFinite(state.metadata.totalCharge)) metadata.totalCharge=layers*state.metadata.totalCharge;
    if (old) metadata.constraints={...old,fixedAtomIds:fixed};
    const slab=M.createState({atoms,metadata,viewSettings:state.viewSettings});
    MV.Bonding.refreshInferredBonds(slab);
    return slab;
  }
  MV.SurfaceBuilder={build};
})(window);
