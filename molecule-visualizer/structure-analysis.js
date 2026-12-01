/* Proper rigid alignment. No reflections, atom permutations or input mutation. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else(root.MoleculeVisualizer=root.MoleculeVisualizer||{}).StructureAnalysis=api;})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const MAX_FIT_ATOMS=12000,MAX_CLUSTER_ATOMS=500;
  function coordinates(values,limit=MAX_FIT_ATOMS){
    if(!Array.isArray(values)||!values.length||values.length>limit||values.some(p=>!Array.isArray(p)||p.length!==3||p.some(x=>!Number.isFinite(x)||Math.abs(x)>10000)))throw Error(`各構造は1〜${limit}原子、±10000 Å以内の有限なXYZ座標にしてください。`);
    return values;
  }
  function correspondence(n,options){
    const {referenceSymbols,mobileSymbols,referenceIds,mobileIds,correspondence='auto',mapping:explicit}=options;
    for(const values of [referenceSymbols,mobileSymbols])if(values&&(!Array.isArray(values)||values.length!==n||values.some(x=>typeof x!=='string')))throw Error('元素と座標の数が一致しません。');
    for(const values of [referenceIds,mobileIds])if(values&&(!Array.isArray(values)||values.length!==n||new Set(values).size!==n))throw Error('原子IDが重複しているか、座標の数と一致しません。');
    if(!['auto','fileOrder','stableIds','explicit'].includes(correspondence))throw Error('原子の対応方法を選択してください。');
    const lookup=mobileIds?new Map(mobileIds.map((id,i)=>[id,i])):null;
    const sameIds=referenceIds&&lookup&&referenceIds.every(id=>lookup.has(id));
    const kind=correspondence==='auto'?(sameIds?'stableIds':'fileOrder'):correspondence;
    let mapping;
    if(kind==='explicit'){
      if(!Array.isArray(explicit)||explicit.length!==n||new Set(explicit).size!==n||explicit.some(i=>!Number.isInteger(i)||i<0||i>=n))
        throw Error(`比較構造の原子番号1〜${n}を、基準構造の原子順に重複なく指定してください。`);
      mapping=explicit.slice();
    }else if(kind==='stableIds'){
      if(!sameIds)throw Error('両構造に同じ原子IDがそろっていません。記載順または番号指定を選んでください。');
      mapping=referenceIds.map(id=>lookup.get(id));
    }else mapping=Array.from({length:n},(_,i)=>i);
    if(referenceSymbols&&mobileSymbols){
      const i=mapping.findIndex((j,i)=>referenceSymbols[i]!==mobileSymbols[j]);
      if(i>=0)throw Error(`原子の対応先で元素が異なります。基準 ${i+1}（${referenceSymbols[i]}）、比較 ${mapping[i]+1}（${mobileSymbols[mapping[i]]}）。`);
    }
    return {mapping,correspondence:kind};
  }
  // Horn's quaternion solution minimizes the same proper-rotation objective
  // as Kabsch without requiring an SVD. Jacobi also handles repeated roots.
  function largestEigenvector(matrix){
    const scale=Math.max(...matrix.flat().map(Math.abs));
    if(scale===0)return {quaternion:[1,0,0,0],underdetermined:true};
    const a=matrix.map(row=>row.map(value=>value/scale)),v=Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>Number(i===j)));
    for(let iteration=0;iteration<80;iteration++){
      let p=0,q=1,off=0;
      for(let i=0;i<4;i++)for(let j=i+1;j<4;j++)if(Math.abs(a[i][j])>off){off=Math.abs(a[i][j]);p=i;q=j;}
      if(off<1e-14*Math.max(1,...a.map((r,i)=>Math.abs(r[i]))))break;
      const theta=.5*Math.atan2(2*a[p][q],a[q][q]-a[p][p]),c=Math.cos(theta),s=Math.sin(theta),pp=a[p][p],qq=a[q][q],pq=a[p][q];
      for(let k=0;k<4;k++)if(k!==p&&k!==q){const kp=a[k][p],kq=a[k][q];a[k][p]=a[p][k]=c*kp-s*kq;a[k][q]=a[q][k]=s*kp+c*kq;}
      a[p][p]=c*c*pp-2*s*c*pq+s*s*qq;a[q][q]=s*s*pp+2*s*c*pq+c*c*qq;a[p][q]=a[q][p]=0;
      for(let k=0;k<4;k++){const kp=v[k][p],kq=v[k][q];v[k][p]=c*kp-s*kq;v[k][q]=s*kp+c*kq;}
    }
    const [first,second]=[0,1,2,3].sort((i,j)=>a[j][j]-a[i][i]);
    const out=v.map(r=>r[first]),norm=Math.hypot(...out);
    return {quaternion:out.map(x=>x/norm),underdetermined:a[first][first]-a[second][second]<=1e-12};
  }
  function align(reference,mobile,options={}){
    coordinates(reference);coordinates(mobile);if(reference.length!==mobile.length)throw Error('比較する構造の原子数が一致しません。');
    const n=reference.length,{mapping,correspondence:kind}=correspondence(n,options);
    const indices=options.indices||Array.from({length:n},(_,i)=>i).filter(i=>options.selection!=='heavy'||options.referenceSymbols?.[i]!=='H');
    if(!indices.length||new Set(indices).size!==indices.length||indices.some(i=>!Number.isInteger(i)||i<0||i>=n))throw Error('重ね合わせる原子を1個以上選択してください。');
    if(options.selection==='heavy'&&!options.referenceSymbols)throw Error('重原子の選択には元素情報が必要です。');
    const a=[0,0,0],b=[0,0,0];
    for(const i of indices)for(let k=0;k<3;k++){a[k]+=reference[i][k]/indices.length;b[k]+=mobile[mapping[i]][k]/indices.length;}
    const s=Array.from({length:3},()=>[0,0,0]);
    for(const i of indices)for(let j=0;j<3;j++)for(let k=0;k<3;k++)s[j][k]+=(mobile[mapping[i]][j]-b[j])*(reference[i][k]-a[k]);
    const [[xx,xy,xz],[yx,yy,yz],[zx,zy,zz]]=s;
    const {quaternion:q,underdetermined}=largestEigenvector([[xx+yy+zz,yz-zy,zx-xz,xy-yx],[yz-zy,xx-yy-zz,xy+yx,zx+xz],[zx-xz,xy+yx,-xx+yy-zz,yz+zy],[xy-yx,zx+xz,yz+zy,-xx-yy+zz]]);
    const [w,x,y,z]=q,rotation=[[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]];
    const translation=a.map((value,k)=>value-rotation[k].reduce((sum,r,j)=>sum+r*b[j],0));
    const positions=mobile.map(p=>rotation.map((row,k)=>translation[k]+row.reduce((sum,r,j)=>sum+r*p[j],0)));
    const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
    const deviations=reference.map((p,i)=>distance(p,positions[mapping[i]]));
    const originalDeviations=reference.map((p,i)=>distance(p,mobile[mapping[i]]));
    const rmsd=distances=>Math.sqrt(indices.reduce((sum,i)=>sum+distances[i]**2,0)/indices.length);
    const allAtomRmsd=distances=>Math.sqrt(distances.reduce((sum,x)=>sum+x*x,0)/n);
    return {positions,rotation,translation,quaternion:q,underdetermined,mapping,correspondence:kind,indices:indices.slice(),
      beforeRMSD:rmsd(originalDeviations),beforeAllAtomRMSD:allAtomRmsd(originalDeviations),
      rmsd:rmsd(deviations),allAtomRMSD:allAtomRmsd(deviations),maxDeviation:deviations.reduce((max,x)=>Math.max(max,x),0),deviations};
  }
  // A collinear path cannot change atom order without a collision. Axis
  // reversal is a rigid rotation, so either common ordering is admissible.
  function hasLinearOrderChange(a,b){
    if(a.length<3||a.length!==b.length)return false;
    function orderOnLine(points){
      const origin=points[0];
      const axis=points[1].map((x,k)=>x-origin[k]);
      const length=Math.hypot(...axis);
      if(length<1e-7)return null;
      const [ux,uy,uz]=axis.map(x=>x/length);
      const projection=[];
      for(const point of points){
        const x=point[0]-origin[0],y=point[1]-origin[1],z=point[2]-origin[2];
        const t=x*ux+y*uy+z*uz;
        if(Math.hypot(x-t*ux,y-t*uy,z-t*uz)>1e-7)return null;
        projection.push(t);
      }
      const order=points.map((_,i)=>i).sort((i,j)=>projection[i]-projection[j]);
      return order.some((id,i)=>i>0&&projection[id]-projection[order[i-1]]<1e-7)?null:order;
    }
    const left=orderOnLine(a);
    if(!left)return false;
    const right=orderOnLine(b);
    return !!right&&!left.every((id,i)=>id===right[i])&&!left.every((id,i)=>id===right[right.length-1-i]);
  }
  function deduplicate(images,options={}){
    if(!Array.isArray(images)||!images.length||images.length>500)throw Error('重複判定は1〜500構造にしてください。');
    const threshold=options.threshold??.1;if(!Number.isFinite(threshold)||threshold<0||threshold>10)throw Error('RMSD閾値は0〜10 Åにしてください。');
    const n=images.length,energies=options.energies||[],keys=options.conditionKeys||[];
    if(energies.length&&energies.length!==n||keys.length&&keys.length!==n||options.energyComparable&&options.energyComparable.length!==n)throw Error('エネルギー・計算条件と構造数が一致しません。');
    for(const frame of images)coordinates(frame,MAX_CLUSTER_ATOMS);
    const groups=new Map();for(let i=0;i<n;i++){const key=keys[i]??null;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(i);}
    const clusters=[];
    for(const [conditionKey,ids] of groups){
      const energyComparable=conditionKey!==null&&ids.every(i=>Number.isFinite(energies[i])&&options.energyComparable?.[i]!==false);
      if(energyComparable)ids.sort((a,b)=>energies[a]-energies[b]||a-b);
      const local=[];
      for(const i of ids){
        let match=null,rmsd=0;
        for(const cluster of local){
          const r=cluster.representative;
          const aligned=align(images[r],images[i],{referenceSymbols:options.symbolsByFrame?.[r]||options.symbols,mobileSymbols:options.symbolsByFrame?.[i]||options.symbols,referenceIds:options.atomIdsByFrame?.[r],mobileIds:options.atomIdsByFrame?.[i],selection:options.selection,indices:options.indices});
          if(aligned.rmsd<=threshold+1e-10){match=cluster;rmsd=aligned.rmsd;break;}
        }
        if(match){match.members.push(i);match.rmsds.push(rmsd);}else{const cluster={representative:i,members:[i],rmsds:[0],conditionKey,energyComparable};local.push(cluster);clusters.push(cluster);}
      }
    }
    clusters.sort((a,b)=>Math.min(...a.members)-Math.min(...b.members));
    return {clusters,representatives:clusters.map(c=>c.representative),threshold,selection:options.selection||'all',algorithm:'energy-ordered-leader',count:n};
  }
  return {align,deduplicate,hasLinearOrderChange};
});
