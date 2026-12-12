/* Fast geometric relaxation, not a parameterized molecular force field.
 * Pair springs implement bond lengths and ideal 1–3 distances; a soft
 * nonbonded core prevents overlap. Only coordinates change, never topology.
 */
(function(root){
  'use strict';
  const commonJS=typeof module==='object'&&module.exports;
  const {spatialCandidates}=commonJS?require('./bonding.js'):root.MoleculeVisualizer.Bonding;
  const Constraints=commonJS?require('./constraints.js'):root.MoleculeVisualizer.Constraints;
  const Optimization=commonJS?require('./optimization.js'):root.MoleculeVisualizer.Optimization;

  // Freeze Cartesian components directly. For a fractional lock, the free
  // subspace is the span of the remaining lattice vectors, even in skew cells.
  function motion(state){
    const config=Optimization.config(state);
    if(state.metadata?.groupConstraints?.enabled||config.rigidGroups.some(row=>row.enabled!==false)||
       (config.internalEnabled&&config.coordinates.some(row=>row.enabled!==false)))
      throw Error('重心・剛体・内部座標の拘束を使用する場合は、外部エンジンで最適化してください。');
    const fixedAtoms=Constraints.indices(state);
    const data={mode:'optimize',cell:state.metadata?.cell,fixedAtoms};
    Optimization.forJob(state,data,null);
    const locks=new Map(),frozen=fixedAtoms.flatMap(i=>[3*i,3*i+1,3*i+2]),projections=[];
    for(const {atom,axes,basis='cartesian'} of data.fixedComponents||[]){
      const previous=locks.get(atom);
      if(previous&&previous.basis!==basis)throw Error('同じ原子の方向固定は一つの座標系で指定してください。');
      locks.set(atom,{basis,axes:axes.map((lock,k)=>lock||!!previous?.axes[k])});
    }
    let dimensions=3*(state.atoms.length-fixedAtoms.length);
    for(const [atom,{basis,axes}] of locks){
      dimensions-=axes.filter(Boolean).length;
      if(basis==='cartesian'||axes.every(Boolean)){
        axes.forEach((lock,k)=>{if(lock)frozen.push(3*atom+k);});
      }else{
        const [a,b]=data.cell.vectors.filter((_,k)=>!axes[k]);
        const vector=b?[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]:a;
        const norm=Math.hypot(...vector);
        if(!Number.isFinite(norm)||!norm)throw Error('方向固定に使用するセルが不正です。');
        projections.push({offset:3*atom,axis:vector.map(v=>v/norm),plane:!!b});
      }
    }
    if(!dimensions)throw Error('全方向が固定されています。可動方向を1つ以上残してください。');
    function project(g){
      for(const index of frozen)g[index]=0;
      for(const {offset,axis,plane} of projections){
        const dot=axis[0]*g[offset]+axis[1]*g[offset+1]+axis[2]*g[offset+2];
        for(let k=0;k<3;k++)g[offset+k]=plane?g[offset+k]-dot*axis[k]:dot*axis[k];
      }
    }
    function check(coordinates){
      if(!fixedAtoms.length&&!locks.size)return;
      const original=state.atoms.map(a=>[a.x,a.y,a.z]);
      Constraints.checkPositions([coordinates],original,fixedAtoms);
      Optimization.checkPositions([coordinates],{...data,images:[original]});
    }
    return {project,check,fixedCount:fixedAtoms.length,directionalCount:locks.size};
  }

  function relax(state,radii,minimumImage,options={}){
    const atoms=state.atoms,n=atoms.length;
    if(!n||n>500)throw Error('構造緩和は1〜500原子に対応しています。');
    const supported=new Set(['H','B','C','N','O','F','Si','P','S','Cl','Br','I']);
    if(atoms.some(a=>!supported.has(a.element)))throw Error('簡易緩和は H/B/C/N/O/F/Si/P/S/Cl/Br/I に対応します。金属・イオン結晶には適用できません。');
    if(atoms.some(a=>![a.x,a.y,a.z].every(Number.isFinite)))throw Error('座標が不正です。');
    const id=new Map(atoms.map((a,i)=>[a.id,i])),adj=Array.from({length:n},()=>[]),springs=[],excluded=new Set();
    const {project,check,fixedCount,directionalCount}=motion(state);
    const key=(i,j)=>i<j?i*n+j:j*n+i;
    for(const b of state.bonds){
      if(b.type&&b.type!=='covalent')continue;
      const i=id.get(b.atom1),j=id.get(b.atom2);if(i===undefined||j===undefined||i===j)continue;
      const order=Number(b.order)||1,factor=order===3?.82:order===2?.88:order===4?.92:1;
      const length=(radii[atoms[i].element]+radii[atoms[j].element])*factor;
      springs.push([i,j,length,20]);adj[i].push({i:j,length,order});adj[j].push({i,length,order});excluded.add(key(i,j));
    }
    for(let c=0;c<n;c++){
      const a=adj[c],el=atoms[c].element;
      const angle=a.some(b=>b.order===3)||a.filter(b=>b.order===2).length===2?180:a.some(b=>b.order===2||b.order===4)?120:el==='O'&&a.length===2?104.5:el==='N'&&a.length===3?107:109.471;
      for(let j=0;j<a.length;j++)for(let k=j+1;k<a.length;k++){
        const u=a[j],v=a[k],pair=key(u.i,v.i);excluded.add(pair);
        // Small-ring closure is stronger than the angle preference.
        const target=Math.sqrt(u.length**2+v.length**2-2*u.length*v.length*Math.cos(angle*Math.PI/180));
        springs.push([u.i,v.i,target,1.2]);
      }
    }
    const vdw={H:1.2,B:1.92,C:1.7,N:1.55,O:1.52,F:1.47,Si:2.1,P:1.8,S:1.8,Cl:1.75,Br:1.85,I:1.98};
    const cell=state.metadata?.cell,sizes=atoms.map(a=>vdw[a.element]),skin=.5;
    const cutoff=(1.5*Math.max(...sizes)+skin)*(1+1e-12);
    const useList=options.neighborList!==false&&n*(n-1)/2-excluded.size>=128;
    let neighbors=[],neighborOrigin=null;
    // Build only the pairs in the Verlet shell, never a complete N² table
    // up front. Each trial uses an independent reference for the skin check.
    function nearby(x){
      if(neighborOrigin){
        if(!useList)return neighbors;
        let rebuild=false;
        for(let k=0;k<x.length;k+=3){
          if((x[k]-neighborOrigin[k])**2+(x[k+1]-neighborOrigin[k+1])**2+(x[k+2]-neighborOrigin[k+2])**2>(skin/2)**2){rebuild=true;break;}
        }
        if(!rebuild)return neighbors;
      }
      neighborOrigin=x.slice();
      neighbors=[];
      const candidates=useList&&spatialCandidates(n,i=>[x[3*i],x[3*i+1],x[3*i+2]],cutoff,cell?minimumImage:null,cell?.pbc);
      function consider(i,j){
        if(excluded.has(i*n+j))return;
        const target=.75*(sizes[i]+sizes[j]);
        if(useList){
          const u=3*i,v=3*j,limit=target+skin+1e-12;
          let dx=x[u]-x[v],dy=x[u+1]-x[v+1],dz=x[u+2]-x[v+2];
          if(cell)[dx,dy,dz]=minimumImage([dx,dy,dz],cell).vector;
          if(dx*dx+dy*dy+dz*dz>limit*limit)return;
        }
        neighbors.push([i,j,target]);
      }
      for(let i=0;i<n;i++){
        if(candidates){for(const j of candidates(i))consider(i,j);}
        else for(let j=i+1;j<n;j++)consider(i,j);
      }
      return neighbors;
    }
    function evaluate(x,g){
      g.fill(0);
      let energy=0;
      function pair(i,j,target,k,repulsion){
        const u=3*i,v=3*j;
        let dx=x[u]-x[v],dy=x[u+1]-x[v+1],dz=x[u+2]-x[v+2];
        if(cell)[dx,dy,dz]=minimumImage([dx,dy,dz],cell).vector;
        // Reject outside the finite soft core before allocating/normalizing.
        if(repulsion&&(Math.abs(dx)>=target||Math.abs(dy)>=target||Math.abs(dz)>=target))return;
        let r=Math.hypot(dx,dy,dz);if(repulsion&&r>=target)return;
        if(r<1e-10){
          dx=Math.sin((i+1)*17+j);dy=Math.cos((j+1)*13+i);dz=Math.sin((i+j+1)*7);
          const norm=Math.hypot(dx,dy,dz);dx/=norm;dy/=norm;dz/=norm;r=0;
        }else {dx/=r;dy/=r;dz/=r;}
        const error=r-target;energy+=.5*k*error*error;
        const f=k*error;g[u]+=f*dx;g[u+1]+=f*dy;g[u+2]+=f*dz;g[v]-=f*dx;g[v+1]-=f*dy;g[v+2]-=f*dz;
      }
      for(const p of springs)pair(p[0],p[1],p[2],p[3],false);
      for(const p of nearby(x))pair(p[0],p[1],p[2],2,true);
      project(g);
      return energy;
    }
    let x=new Float64Array(atoms.flatMap(a=>[a.x,a.y,a.z])),trialX=new Float64Array(3*n);
    let g=new Float64Array(3*n),trialG=new Float64Array(3*n);
    const initial=evaluate(x,g),start=Date.now(),maxSteps=options.maxSteps??300,timeLimit=options.timeLimit??1800;
    let energy=initial,steps=0,maxGradient,reason,scale=.025;
    for(;;){
      maxGradient=0;
      for(let k=0;k<g.length;k++)maxGradient=Math.max(maxGradient,Math.abs(g[k]));
      if(!Number.isFinite(energy)||!Number.isFinite(maxGradient))throw Error('幾何ひずみまたは勾配が数値範囲を超えました。座標と結合を確認してください。');
      if(maxGradient<1e-4){reason='converged';break;}
      if(steps>=maxSteps){reason='maxSteps';break;}
      if(Date.now()-start>=timeLimit){reason='timeLimit';break;}
      let step=Math.min(scale,.08/maxGradient),accepted=false;
      for(let trial=0;trial<12;trial++){
        for(let i=0;i<x.length;i++)trialX[i]=x[i]-step*g[i];
        const e=evaluate(trialX,trialG);
        if(Number.isFinite(e)&&e<energy){
          // A fixed anchor can leave a much softer free direction than the bond
          // stretching mode. Estimate inverse curvature in that subspace
          // (Barzilai–Borwein), still backtracking and limiting each displacement.
          if(fixedCount||directionalCount){
            let ss=0,sy=0;
            for(let i=0;i<x.length;i++){
              const dx=trialX[i]-x[i];
              ss+=dx*dx;sy+=dx*(trialG[i]-g[i]);
            }
            scale=sy>0?Math.min(1,Math.max(.001,ss/sy)):.025;
          }
          [x,trialX]=[trialX,x];[g,trialG]=[trialG,g];
          energy=e;steps++;accepted=true;break;
        }
        step*=.5;
      }
      if(!accepted){reason='stalled';break;}
    }
    const coordinates=atoms.map((_,i)=>[x[3*i],x[3*i+1],x[3*i+2]]);
    check(coordinates);
    return {coordinates,initial,final:energy,steps,reason,maxGradient,fixedCount,directionalCount};
  }
  if(commonJS)module.exports=relax;else root.MoleculeRelax=relax;
})(typeof self==='undefined'?globalThis:self);
