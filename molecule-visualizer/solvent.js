/* Geometry-only packing of rigid solvent replicas. No minimization or dynamics. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer, M=MV.Model, P=MV.Periodic;
  const xyz=P.xyz, axes=[0,1,2], sub=(a,b)=>a.map((x,i)=>x-b[i]);
  const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
  const invalidCoordinates=a=>xyz(a).some(x=>!Number.isFinite(x)||Math.abs(x)>1e7);
  const MAX_ATOMS=2000, MAX_TEMPLATE=200, MAX_PAIR_CHECKS=12500000;
  // Mulberry32 with explicit 32-bit wrap and a uniform random unit quaternion.
  function randomSource(seed){
    let a=seed>>>0;
    return ()=>{a=(a+0x6d2b79f5)|0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;};
  }
  function rotation(rng){
    const u=rng(), a=rng()*2*Math.PI,b=rng()*2*Math.PI;
    const x=Math.sqrt(1-u)*Math.sin(a),y=Math.sqrt(1-u)*Math.cos(a),z=Math.sqrt(u)*Math.sin(b),w=Math.sqrt(u)*Math.cos(b);
    return p=>{
      const t=[2*(y*p[2]-z*p[1]),2*(z*p[0]-x*p[2]),2*(x*p[1]-y*p[0])];
      return [p[0]+w*t[0]+y*t[2]-z*t[1],p[1]+w*t[1]+z*t[0]-x*t[2],p[2]+w*t[2]+x*t[1]-y*t[0]];
    };
  }
  function checkTemplate(template){
    const {atoms,bonds,metadata}=template;
    if(atoms.length<1||atoms.length>MAX_TEMPLATE||atoms.some(invalidCoordinates))throw Error('溶媒は有限な座標を持つ1〜200原子の分子を指定してください。');
    if(metadata.cell||metadata.trajectory?.length>1)throw Error('溶媒には周期セルを持たない1構造を指定してください。');
    const adj=new Map(atoms.map(a=>[a.id,[]]));
    if(adj.size!==atoms.length)throw Error('溶媒の原子IDが重複しています。');
    for(const b of bonds){
      if(!adj.has(b.atom1)||!adj.has(b.atom2)||b.atom1===b.atom2)throw Error('溶媒の結合が不正です。');
      if(b.type==='covalent'){adj.get(b.atom1).push(b.atom2);adj.get(b.atom2).push(b.atom1);}
    }
    const queue=[atoms[0].id], seen=new Set(queue);
    for(let i=0;i<queue.length;i++)for(const j of adj.get(queue[i]))if(!seen.has(j)){seen.add(j);queue.push(j);}
    if(queue.length!==atoms.length)throw Error('溶媒は結合でつながった1分子を指定してください。XYZで結合を認識できない場合はMOL/SDFを使用してください。');
    for(let i=0;i<atoms.length;i++)for(let j=0;j<i;j++)if(Math.hypot(...sub(xyz(atoms[i]),xyz(atoms[j])))<0.05)throw Error('溶媒内に重なっている原子があります。');
  }
  function pack(solute,template,{count,seed,clearance,boxMode,edge},progress=()=>{}){
    checkTemplate(template);
    M.requireFullOccupancy(template.atoms);
    M.requireFullOccupancy(solute.atoms);
    if(!Number.isInteger(count)||count<1||count>500)throw Error('溶媒分子数は1〜500の整数にしてください。');
    if(!Number.isInteger(seed)||seed<0||seed>4294967295)throw Error('乱数シードは0〜4294967295の整数にしてください。');
    if(!Number.isFinite(clearance)||clearance<0.5||clearance>10)throw Error('異なる分子間の最小原子間距離は0.5〜10 Åにしてください。');
    if(solute.atoms.length+count*template.atoms.length>MAX_ATOMS)throw Error('生成後は2,000原子以下にしてください。');
    if(solute.atoms.some(invalidCoordinates))throw Error('現在の構造の座標が範囲外です。');
    if(!['finite','periodic','existing'].includes(boxMode))throw Error('配置領域の指定が不正です。');
    let c,origin;
    if(boxMode==='existing'){
      if(!solute.metadata.cell)throw Error('現在の構造にセルがありません。');
      c=P.cell(solute.metadata.cell.vectors,solute.metadata.cell.pbc);origin=[0,0,0];
    } else {
      if(solute.metadata.cell)throw Error('セルを持つ構造には「現在のセル」を使うか、先にセルを解除してください。');
      if(!Number.isFinite(edge)||edge<1||edge>500)throw Error('箱の一辺は1〜500 Åにしてください。');
      c=P.cell(axes.map(i=>axes.map(j=>i===j?edge:0)),axes.map(()=>boxMode==='periodic'));
      const positions=solute.atoms.map(xyz);
      origin=axes.map(i=>boxMode==='finite'&&positions.length?(Math.min(...positions.map(p=>p[i]))+Math.max(...positions.map(p=>p[i]))-edge)/2:0);
    }
    // Fractional distance to each pair of faces equals Cartesian plane
    // distance divided by the corresponding perpendicular cell height.
    const reciprocal=axes.map(i=>axes.map(j=>P.fractional(axes.map(k=>+(k===j)),c)[i]));
    const margin=reciprocal.map((row,i)=>c.pbc[i]?0.5*clearance*Math.hypot(...row):0);
    const periodic=c.pbc.some(Boolean),mic=periodic?P.prepareMinimumImage(c):null;
    const original=solute.atoms.map(xyz);
    if(boxMode==='finite'&&original.some(p=>P.fractional(sub(p,origin),c).some(f=>f<-1e-9||f>1+1e-9)))throw Error('箱に現在の構造が収まりません。辺長を増やしてください。');
    if(boxMode==='periodic'&&original.length&&axes.some(i=>Math.max(...original.map(p=>p[i]))-Math.min(...original.map(p=>p[i]))>=edge))throw Error('元の構造の座標幅が周期箱の辺長以上です。辺長を増やしてください。');
    const center=axes.map(i=>template.atoms.reduce((sum,a)=>sum+xyz(a)[i],0)/template.atoms.length);
    const displacements=template.atoms.map(a=>sub(xyz(a),center)), rng=randomSource(seed);
    const placed=original.slice(), buckets=new Map();
    const bin=p=>p.map(x=>Math.floor(x/clearance));
    function index(p){
      if(periodic)return;
      const key=bin(p).join(','), group=buckets.get(key)||[];
      group.push(p);buckets.set(key,group);
    }
    placed.forEach(index);
    let comparisons=0;
    function near(p,q){
      if(++comparisons>MAX_PAIR_CHECKS)throw Error('探索上限に達しました。箱を広げるか、分子数・最小距離を減らしてください。');
      const d=sub(p,q);
      return periodic?mic(d).distance<clearance:dot(d,d)<clearance*clearance;
    }
    function overlaps(p){
      if(periodic)return placed.some(q=>near(p,q));
      const [i,j,k]=bin(p);
      for(let x=i-1;x<=i+1;x++)for(let y=j-1;y<=j+1;y++)for(let z=k-1;z<=k+1;z++)if(buckets.get([x,y,z].join(','))?.some(q=>near(p,q)))return true;
      return false;
    }
    const replicas=[];
    for(let n=0;n<count;n++){
      let accepted=false;
      for(let attempt=0;attempt<350;attempt++){
        const rotate=rotation(rng), offsets=displacements.map(rotate);
        const frac=offsets.map(p=>reciprocal.map(row=>dot(row,p)));
        const low=axes.map(i=>margin[i]-Math.min(...frac.map(f=>f[i])));
        const high=axes.map(i=>1-margin[i]-Math.max(...frac.map(f=>f[i])));
        // In periodic axes a half-clearance margin at each face also rejects
        // close contacts with any periodic self image without moving atoms.
        if(low.some((x,i)=>x>=high[i]))continue;
        const t=P.cartesian(axes.map(i=>low[i]+rng()*(high[i]-low[i])),c).map((x,i)=>x+origin[i]);
        const positions=offsets.map(p=>p.map((x,i)=>x+t[i]));
        if(positions.some(overlaps))continue;
        for(const p of positions){placed.push(p);index(p);}
        replicas.push(positions);accepted=true;progress(n+1);break;
      }
      if(!accepted)throw Error(`${count}分子を重ならずに配置できませんでした（${n}分子まで配置可能）。箱を広げるか、分子数・最小距離を減らしてください。`);
    }
    const next=M.cloneState(solute), meta=next.metadata;
    const formalCharge=s=>s.atoms.reduce((sum,a)=>sum+(a.charge||0),0);
    const soluteCharge=Number.isSafeInteger(meta.totalCharge)?meta.totalCharge:formalCharge(solute);
    const solventCharge=Number.isSafeInteger(template.metadata.totalCharge)?template.metadata.totalCharge:formalCharge(template);
    const totalCharge=soluteCharge+count*solventCharge;
    for(const key of ['trajectory','frameIndex','externalCalculation','afirCalculation','trajectoryExtraction','modeDisplacement','orbitalDocumentId','alignment','pathNodeId','pathInsertion','modelF','generation','sourceSmiles','molSource','sdfProperties','totalCharge','multiplicity'])delete meta[key];
    if(Number.isSafeInteger(totalCharge))meta.totalCharge=totalCharge;
    const droppedExtras=next.atoms.some(a=>Object.keys(a.xyzExtras||{}).length);
    if(droppedExtras)next.atoms.forEach(a=>{delete a.xyzExtras;});
    if(boxMode==='periodic'){meta.cell=c;delete meta.crystalCell;}
    const solventName=template.metadata.title||'溶媒';
    meta.title=meta.title?`${meta.title} + ${solventName} ×${count}`:`${solventName} ×${count}`;
    meta.generation={kind:'solvent',count,seed,clearance,boxMode,box:{origin,vectors:c.vectors}};
    const stereo=[], byType=new Map(),newBondIds=[];
    const addStereo=(type,atomIds)=>{
      if(!atomIds.length)return;
      if(type==='MDLV30/STEABS'&&byType.has(type)){
        const group=byType.get(type);
        group.atomIds=[...new Set([...group.atomIds,...atomIds])];
      }else{
        const group={type,atomIds:[...new Set(atomIds)]};
        byType.set(type,group);stereo.push(group);
      }
    };
    for(const g of meta.stereoGroups||[])addStereo(g.type,g.atomIds);
    function allocate(records,prefix){
      const used=new Set(records.map(record=>record.id));
      let i=0;
      return ()=>{let id;do{id=prefix+(++i);}while(used.has(id));used.add(id);return id;};
    }
    // Preserve imported identities, even when their ID scheme differs from the
    // local or worker model's counters. Generated IDs live in their own namespace.
    const atomId=allocate(next.atoms,'solvent-a'),bondId=allocate(next.bonds,'solvent-b');
    for(const positions of replicas){
      const ids=new Map();
      template.atoms.forEach((a,i)=>{
        const mol=a.mol?{...a.mol}:undefined;if(mol){delete mol.index;mol.map=0;}
        const [x,y,z]=positions[i], atom=M.createAtom({id:atomId(),element:a.element,charge:a.charge,x,y,z,mol});
        ids.set(a.id,atom.id);next.atoms.push(atom);
      });
      for(const b of template.bonds){
        const bond=M.createBond({...b,id:bondId(),atom1:ids.get(b.atom1),atom2:ids.get(b.atom2),source:'manual'});
        next.bonds.push(bond);newBondIds.push(bond.id);
      }
      for(const g of template.metadata.stereoGroups||[]){
        let type=g.type;
        const prefix=type.match(/^MDLV30\/(STEREL|STERAC)/)?.[0];
        if(prefix){let i=1;while(byType.has(prefix+i))i++;type=prefix+i;}
        addStereo(type,g.atomIds.map(id=>ids.get(id)).filter(Boolean));
      }
    }
    if(stereo.length)meta.stereoGroups=stereo;
    meta.manualBondIds=[...(meta.manualBondIds||[]),...newBondIds];
    return {state:next,droppedExtras};
  }
  MV.Solvent={pack};
})(window);
