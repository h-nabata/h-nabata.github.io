/* Cache ribbon geometry in Cartesian coordinates; camera motion only projects
 * and paints the existing strips. Type labels come from the input structure. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  const cache=new WeakMap();
  const backboneHeavy=new Set(['N','CA','C','O','OXT']);
  const backboneHydrogen=new Set(['H','HN','H1','H2','H3','1H','2H','3H','HA','HA2','HA3','1HA','2HA','3HA']);
  const types={coil:0,helix:1,sheet:2},halfWidths=[.2,.72,.74];
  const colors=[['#6e8092','#8da3b5'],['#197b80','#369fa3'],['#b1692c','#d08e45']];
  const axis=[[1,0,0],[0,1,0],[0,0,1]];
  const subtract=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const xyz=a=>[a.x,a.y,a.z];
  const normalize=v=>{const n=Math.hypot(...v);return n>1e-9?v.map(x=>x/n):null;};
  function perpendicular(vector,tangent){
    const along=dot(vector,tangent);
    return normalize(vector.map((x,k)=>x-along*tangent[k]));
  }
  function fallbackSide(tangent){
    const [x,y,z]=tangent.map(Math.abs);
    return perpendicular(axis[x<=y&&x<=z?0:y<=z?1:2],tangent);
  }

  function proteinChains(atoms){
    const chains=new Map();
    for(let i=0;i<atoms.length;i++){
      const atom=atoms[i],protein=atom.protein;
      if(!protein||!Number.isSafeInteger(protein.sequence))continue;
      const {chain,segment,sequence,insertion='',kind,name}=protein;
      const chainKey=JSON.stringify([chain,segment]);
      let residues=chains.get(chainKey);
      if(!residues){residues=new Map();chains.set(chainKey,residues);}
      const key=sequence+':'+insertion;
      let res=residues.get(key);
      if(!res){
        res={sequence,insertion,kind:Object.hasOwn(types,kind)?kind:'coil',indices:[],c:null,o:null,ca:null};
        residues.set(key,res);
      }
      if(backboneHeavy.has(name)||(atom.element==='H'&&backboneHydrogen.has(name)))res.indices.push(i);
      if(name==='CA'&&atom.element==='C')res.ca=i;
      if(name==='C'&&atom.element==='C')res.c=i;
      if(name==='O'&&atom.element==='O')res.o=i;
    }
    return chains;
  }
  function runs(atoms){
    const result=[];
    for(const residues of proteinChains(atoms).values()){
      let run=[];
      const ordered=[...residues.values()].sort((a,b)=>a.sequence-b.sequence||
        (a.insertion<b.insertion?-1:a.insertion>b.insertion?1:0));
      for(const res of ordered){
        const prev=run.at(-1),ca=res.ca===null?null:atoms[res.ca];
        const a=prev?atoms[prev.ca]:null;
        const distance=a&&ca?Math.hypot(ca.x-a.x,ca.y-a.y,ca.z-a.z):Infinity;
        if(!ca||(prev&&(res.sequence-prev.sequence>1||distance<.8||distance>5))){
          if(run.length>1)result.push(run);
          run=[];
        }
        if(ca)run.push(res);
      }
      if(run.length>1)result.push(run);
    }
    return result;
  }
  function crossSections(run,atoms){
    const sections=[];
    for(let i=0;i<run.length;i++){
      const a=run[i],center=xyz(atoms[a.ca]);
      const previous=xyz(atoms[run[Math.max(0,i-1)].ca]),next=xyz(atoms[run[Math.min(run.length-1,i+1)].ca]);
      const tangent=normalize(subtract(next,previous))||normalize(subtract(next,center))||normalize(subtract(center,previous))||axis[0];
      const priorSide=sections.at(-1)?.side;
      const carbonyl=a.c!==null&&a.o!==null?subtract(xyz(atoms[a.o]),xyz(atoms[a.c])):null;
      let side=(carbonyl&&perpendicular(carbonyl,tangent))||(priorSide&&perpendicular(priorSide,tangent))||fallbackSide(tangent);
      if(priorSide&&dot(priorSide,side)<0)side=side.map(x=>-x);
      sections.push({center,side,tangent,type:types[a.kind]});
    }
    return sections;
  }
  function addSection(vertices,center,side,halfWidth){
    vertices.push(
      center[0]-side[0]*halfWidth,center[1]-side[1]*halfWidth,center[2]-side[2]*halfWidth,
      center[0]+side[0]*halfWidth,center[1]+side[1]*halfWidth,center[2]+side[2]*halfWidth);
  }
  function addStrip(sections,vertices,faces){
    const first=sections[0],last=sections.length-1;
    addSection(vertices,first.center,first.side,halfWidths[first.type]);
    for(let i=0;i<last;i++){
      const a=sections[i],b=sections[i+1];
      const p=sections[Math.max(0,i-1)].center,q=sections[Math.min(last,i+2)].center;
      const cubic=p.map((x,k)=>.5*(-x+3*a.center[k]-3*b.center[k]+q[k]));
      const quadratic=p.map((x,k)=>.5*(2*x-5*a.center[k]+4*b.center[k]-q[k]));
      const linear=p.map((x,k)=>.5*(b.center[k]-x));
      const sheetEnd=b.type===types.sheet&&sections[i+2]?.type!==types.sheet;
      const afterTip=a.type===types.sheet&&b.type!==types.sheet&&i>0;
      for(let sample=1;sample<=4;sample++){
        const t=sample/4;
        const point=a.center.map((x,k)=>((cubic[k]*t+quadratic[k])*t+linear[k])*t+x);
        const tangent=normalize(linear.map((x,k)=>(3*cubic[k]*t+2*quadratic[k])*t+x))||a.tangent;
        const side=perpendicular(a.side.map((x,k)=>x*(1-t)+b.side[k]*t),tangent)||fallbackSide(tangent);
        let halfWidth=halfWidths[a.type]*(1-t)+halfWidths[b.type]*t;
        if(sheetEnd&&t>=.5)halfWidth=.035+2*(1-t)*1.04;
        if(afterTip)halfWidth=.035*(1-t)+halfWidths[b.type]*t;
        faces.push({start:vertices.length/3-2,type:sheetEnd?types.sheet:t<.5?a.type:b.type});
        addSection(vertices,point,side,halfWidth);
      }
    }
  }
  function build(atoms){
    const vertices=[],faces=[],backboneIds=new Set(),residueCounts={helix:0,sheet:0,coil:0};
    const chains=runs(atoms);
    if(!chains.length)return null;
    for(const run of chains){
      addStrip(crossSections(run,atoms),vertices,faces);
      for(const residue of run){
        residueCounts[residue.kind]++;
        for(const i of residue.indices)backboneIds.add(atoms[i].id);
      }
    }
    return {backboneIds,residueCounts,chainRuns:chains.length,vertices:new Float64Array(vertices),faces,
      projected:new Float64Array(vertices.length),depths:new Float64Array(faces.length),order:[]};
  }
  function prepare(atoms){
    if(!atoms?.length)return null;
    const current=cache.get(atoms);
    if(current&&current.count===atoms.length&&current.coordinates.every(({i,x,y,z,id,element})=>{
      const a=atoms[i];return a.id===id&&a.element===element&&a.x===x&&a.y===y&&a.z===z;
    }))return current.geometry;
    const geometry=build(atoms),coordinates=[];
    for(let i=0;i<atoms.length;i++){
      const {protein,x,y,z,id,element}=atoms[i];
      if(protein&&['CA','C','O'].includes(protein.name))coordinates.push({i,x,y,z,id,element});
    }
    cache.set(atoms,{count:atoms.length,coordinates,geometry});
    return geometry;
  }

  function draw(renderer,cartoon,center,scale,width,height,mode){
    const {ctx}=renderer,{vertices,projected,faces,depths,order}=cartoon;
    const [right,up,forward]=axis.map(p=>renderer.rotate({x:p[0],y:p[1],z:p[2]}));
    const perspective=renderer.state.viewSettings.projection==='perspective';
    const clip=perspective ? .98*renderer.cameraDistance : Infinity;
    const cx=width/2+renderer.panX,cy=height/2+renderer.panY;
    for(let i=0;i<vertices.length;i+=3){
      const x=vertices[i]-center.x,y=vertices[i+1]-center.y,z=vertices[i+2]-center.z;
      const depth=right.z*x+up.z*y+forward.z*z;
      projected[i+2]=depth;
      if(depth>=clip)continue;
      const factor=perspective?renderer.perspectiveFactor(depth):1;
      projected[i]=cx+scale*factor*(right.x*x+up.x*y+forward.x*z);
      projected[i+1]=cy-scale*factor*(right.y*x+up.y*y+forward.y*z);
    }
    order.length=0;
    for(let i=0;i<faces.length;i++){
      const k=3*faces[i].start;
      const a=projected[k+2],b=projected[k+5],c=projected[k+8],d=projected[k+11];
      if(Math.max(a,b,c,d)>=clip)continue;
      depths[i]=a+b+c+d;order.push(i);
    }
    order.sort((a,b)=>depths[a]-depths[b]);
    ctx.save();
    ctx.globalAlpha=mode==='overlay' ? .68 : .95;
    for(const i of order){
      const {start,type}=faces[i],a=start*3,b=a+3,c=a+9,d=a+6;
      const front=(projected[b]-projected[a])*(projected[d+1]-projected[a+1])>
        (projected[b+1]-projected[a+1])*(projected[d]-projected[a]);
      ctx.fillStyle=colors[type][front?1:0];
      ctx.beginPath();
      ctx.moveTo(projected[a],projected[a+1]);
      ctx.lineTo(projected[b],projected[b+1]);
      ctx.lineTo(projected[c],projected[c+1]);
      ctx.lineTo(projected[d],projected[d+1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  MV.Cartoon={prepare,draw};
})(window);
