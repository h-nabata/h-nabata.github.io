/* Seeded linear repeat-unit assembly from explicitly bonded 3D templates. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,M=MV.Model;
  const R=MV.Bonding.COVALENT_RADII;
  const xyz=a=>[a.x,a.y,a.z], add=(a,b)=>a.map((n,i)=>n+b[i]), sub=(a,b)=>a.map((n,i)=>n-b[i]);
  const mul=(a,k)=>a.map(x=>x*k), dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
  function unit(v){const d=Math.hypot(...v);if(d<1e-6)throw Error('接続方向を決められません。ダミー原子と結合相手の座標を離してください。');return mul(v,1/d);}
  function frame(x){const ref=Math.abs(x[2])<0.8?[0,0,1]:[0,1,0];const y=unit(cross(ref,x));return [x,y,cross(x,y)];}
  function orientRows(from,to,angle){
    const f=frame(from),[x,y,z]=frame(to),c=Math.cos(angle),s=Math.sin(angle);
    return [x,add(mul(y,c),mul(z,s)),add(mul(y,-s),mul(z,c))].map((v,i)=>[f[i],v]);
  }
  const vec=(rows,v)=>rows.reduce((a,[from,to])=>add(a,mul(to,dot(from,v))),[0,0,0]);
  const reflect=(v,flip)=>flip?[v[0],v[1],-v[2]]:v;
  function rng(seed){let t=seed;return ()=>{t=(t+0x6d2b79f5)>>>0;let z=Math.imul(t^(t>>>15),1|t);z^=z+Math.imul(z^(z>>>7),61|z);return ((z^(z>>>14))>>>0)/4294967296;};}
  const single=b=>b.order===1&&b.type==='covalent';
  const cfg=a=>['1','2'].includes(String(a.mol?.props?.CFG));
  const bondCfg=b=>Boolean(Number(b.mol?.v2000Stereo)||Number(b.mol?.props?.CFG));
  function template(item,i,tacticity){
    if(!item||typeof item.text!=='string'||item.text.length>1024*1024)throw Error('3D MOL/SDFは1 MB以下で入力してください。');
    const label=String(item.label||'').trim().slice(0,40)||String.fromCharCode(65+i);
    const s=MV.IO.parseMolToState(item.text,{allowPolymerDummies:true});
    if(s.atoms.length>250)throw Error('テンプレートは250原子以下にしてください。');
    if(s.atoms.some(a=>xyz(a).some(x=>Math.abs(x)>1e4)))throw Error('テンプレートの座標は各軸 ±10000 Å 以内にしてください。');
    const ids=new Map(s.atoms.map((a,n)=>[a.id,n])),graph=s.atoms.map(()=>[]);
    const allBonds=s.bonds.map(b=>{const a=ids.get(b.atom1),c=ids.get(b.atom2);graph[a].push({n:c,b});graph[c].push({n:a,b});return {a,c,b};});
    const sites=['X1','X2'].map(mark=>{
      const matches=s.atoms.map((a,n)=>a.element===mark?n:-1).filter(n=>n>=0);
      if(matches.length!==1)throw Error(mark+' を1個指定してください。');
      const marker=matches[0],atom=s.atoms[marker],links=graph[marker];
      if(atom.charge||atom.mol?.map||Object.keys(atom.mol?.props||{}).length||links.length!==1||!single(links[0].b))
        throw Error(mark+' は無電荷・無属性で実原子と単結合1本だけにしてください。');
      const anchor=links[0].n;
      if(!R[s.atoms[anchor].element])throw Error(mark+' の結合相手の共有結合半径が不明です。');
      return {marker,anchor,axis:unit(sub(xyz(atom),xyz(s.atoms[anchor])))};
    });
    if(sites[0].anchor===sites[1].anchor&&dot(sites[0].axis,sites[1].axis)>0.98)
      throw Error('同じ原子のX1とX2は異なる方向に配置してください。');
    const markers=new Set(sites.map(p=>p.marker)),real=s.atoms.map((atom,n)=>({atom,n})).filter(a=>!markers.has(a.n));
    const seen=new Set(),stack=[real[0].n];
    while(stack.length){const n=stack.pop();if(seen.has(n)||markers.has(n))continue;seen.add(n);for(const edge of graph[n])if(edge.b.type==='covalent')stack.push(edge.n);}
    if(seen.size!==real.length)throw Error('X1/X2を除いた各テンプレートは共有結合で連結した1分子にしてください。');
    const raw=String(item.center??'').trim(),center=raw?Number(raw)-1:null;
    let chirality=null;
    if(center!==null){
      if(!Number.isInteger(center)||!seen.has(center))throw Error('立体中心を入力MOLの行順（1始まり）で指定してください。');
      const links=graph[center].filter(e=>single(e.b)).sort((a,b)=>a.n-b.n);
      if(links.length!==4||graph[center].length!==4)throw Error('立体中心には4本の明示的な単結合（H、X1/X2を含む）が必要です。');
      const portNeighbor=({marker})=>{
        const distance=new Map([[marker,0]]),queue=[marker];
        for(let i=0;i<queue.length;i++){
          const n=queue[i];
          for(const {n:next,b} of graph[n])if(next!==center&&b.type==='covalent'&&!distance.has(next)){
            distance.set(next,distance.get(n)+1);queue.push(next);
          }
        }
        const steps=links.map(({n})=>({n,d:distance.get(n)??Infinity})).sort((a,b)=>a.d-b.d);
        if(!Number.isFinite(steps[0].d)||steps[0].d===steps[1].d)throw Error('立体中心からX1/X2への主鎖の向きを一意に特定できません。');
        return steps[0].n;
      };
      const ports=sites.map(portNeighbor);
      if(ports[0]===ports[1])throw Error('指定した立体中心はX1側とX2側を結ぶ主鎖上に置いてください。');
      const side=links.map(e=>e.n).filter(n=>!ports.includes(n));
      const ref=String(item.reference??'').trim();
      if(ref){
        const r=Number(ref)-1;
        if(!side.includes(r))throw Error('側鎖の基準原子には指定中心の主鎖外の結合相手を指定してください。');
        if(side[1]===r)side.reverse();
      }
      const vectors=[...ports,...side].map(n=>unit(sub(xyz(s.atoms[n]),xyz(s.atoms[center]))));
      const v=vectors.slice(1).map(p=>sub(p,vectors[0]));
      const determinant=dot(v[0],cross(v[1],v[2]));
      if(Math.abs(determinant)<0.05)throw Error('立体中心が平面に近すぎます。3D座標を指定してください。');
      chirality=Math.sign(determinant);
    }else if(String(item.reference??'').trim())throw Error('側鎖の基準原子を使うには立体中心も指定してください。');
    const changed=new Set(sites.map(p=>p.anchor));
    if(tacticity!=='as-drawn'&&center!==null){
      if(real.some(({atom,n})=>n!==center&&cfg(atom))||
         s.bonds.some(b=>{const a=ids.get(b.atom1),c=ids.get(b.atom2);return bondCfg(b)&&!markers.has(a)&&!markers.has(c)&&a!==center&&c!==center&&b.order===1;})||
         s.metadata.stereoGroups?.some(g=>g.atomIds.some(id=>ids.get(id)!==center)))
        throw Error('立体規則性を変更できるのは指定した1中心だけのテンプレートです。他の立体中心の指定があります。');
      changed.add(center);
    }
    const weight=Number(item.weight);
    if(!(weight>0&&weight<=1e6))throw Error('組成の重みは0より大きく1000000以下にしてください。');
    const copyAtom=({atom,n})=>{
      const base={...atom,id:undefined};
      if(atom.mol){
        const props={...atom.mol.props};
        if(changed.has(n))delete props.CFG; // input atom parity encodes original CTfile neighbor order
        base.mol={props,map:0};
      }
      return {base,n};
    };
    return {label,weight,center,chirality,atomCount:real.length,atoms:real.map(copyAtom),sites,
      bonds:allBonds.filter(({a,c})=>!markers.has(a)&&!markers.has(c)).map(({a,c,b})=>{
        if((changed.has(a)||changed.has(c))&&b.order===1&&bondCfg(b)){
          const props={...b.mol?.props};delete props.CFG;
          return {a,c,b:{...b,mol:{props}}}; // keep bond chemistry, not coordinates-dependent wedge
        }
        return {a,c,b};
      }),groups:s.metadata.stereoGroups.map(g=>({type:g.type,indices:g.atomIds.map(id=>ids.get(id)).filter(n=>seen.has(n)&&!changed.has(n))})).filter(g=>g.indices.length)};
  }
  function lattice(){
    const cells=new Map(),key=(i,j,k)=>i+','+j+','+k,bin=p=>p.map(x=>Math.floor(x/1.8));
    function clash(p,element,exempt){
      const [i,j,k]=bin(p);
      for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++)for(const a of cells.get(key(i+x,j+y,k+z))||[]){
        if(a===exempt)continue;
        const cut=Math.min(1.8,0.75*((R[element]||0.77)+(R[a.element]||0.77)));
        const d=sub(a.p,p);if(dot(d,d)<cut*cut)return true;
      }return false;
    }
    function insert(a){const k=key(...bin(a.p));let cell=cells.get(k);if(!cell)cells.set(k,cell=[]);cell.push(a);}
    return {clash,insert};
  }
  function build(items,{count=12,seed=1,orientation='head-tail',tacticity='as-drawn',sequence='random',retention=0,bondLength=0}={}){
    if(!Array.isArray(items)||items.length<2||items.length>12)throw Error('コモノマーは2〜12種類指定してください。');
    if(!Number.isInteger(count)||count<2||count>200)throw Error('重合度は2〜200の整数にしてください。');
    if(!Number.isInteger(seed)||seed<0||seed>4294967295)throw Error('シードは0〜4294967295の整数にしてください。');
    if(!['head-tail','alternating','random'].includes(orientation)||!['as-drawn','isotactic','syndiotactic','atactic'].includes(tacticity)||!['random','alternating'].includes(sequence))throw Error('生成オプションが不正です。');
    if(!Number.isFinite(retention)||retention<0||retention>0.95)throw Error('連続付加の確率は0〜95%にしてください。');
    if(!Number.isFinite(bondLength)||bondLength<0||(bondLength>0&&(bondLength<0.7||bondLength>4)))throw Error('結合長は自動、または0.7〜4.0 Åにしてください。');
    const templates=items.map((item,i)=>{try{return template(item,i,tacticity);}catch(error){throw Error('コモノマー '+(i+1)+': '+error.message);}});
    if(tacticity!=='as-drawn'&&!templates.some(t=>t.center!==null))throw Error('立体規則性を指定する場合は、少なくとも1つのコモノマーで立体中心を入力してください。');
    if(sequence==='alternating'&&templates.length!==2)throw Error('AB交互配列には2種類のコモノマーが必要です。');
    const random=rng(seed),weight=templates.reduce((sum,t)=>sum+t.weight,0);
    function pick(){let q=random()*weight;return templates.find(t=>(q-=t.weight)<0)||templates.at(-1);}
    // Condition independent weighted draws on incorporating at least two comonomers.
    let chain;
    for(let k=0;k<64;k++){
      chain=[];
      for(let i=0;i<count;i++)chain.push(sequence==='alternating'?templates[i%2]:i&&retention>0&&random()<retention?chain[i-1]:pick());
      if(chain.some(t=>t!==chain[0]))break;
    }
    if(!chain.some(t=>t!==chain[0]))throw Error('2種類以上を配置できません。重みの差を小さくするか重合度を増やしてください。');
    if(chain.reduce((sum,t)=>sum+t.atomCount,2)>2000)throw Error('生成構造は2000原子以下になるようにしてください。');
    let centerCount=0,firstParity=null;
    const plan=chain.map((t,i)=>{
      const rev=orientation==='alternating'?!!(i%2):orientation==='random'&&i>0&&random()<0.5;
      const inputParity=t.chirality===null?null:t.chirality*(rev?-1:1);
      let parity=inputParity;
      if(inputParity!==null&&tacticity!=='as-drawn'){
        if(firstParity===null)firstParity=inputParity;
        if(tacticity==='isotactic')parity=firstParity;
        if(tacticity==='syndiotactic')parity=firstParity*(centerCount%2?-1:1);
        if(tacticity==='atactic')parity=random()<0.5?-1:1;
        centerCount++;
      }
      return {t,rev,parity,flip:parity!==inputParity};
    });
    // Geometry retries do not resample composition or stereochemistry.
    for(let retry=0;retry<16;retry++){
      const placed=lattice(),atoms=[],bonds=[],groups=[],repeatUnits=[],joins=[];
      let outgoing,failed=false;
      function append(base,p){
        const atom=M.createAtom({...base,x:p[0],y:p[1],z:p[2]});atoms.push(atom);
        const record={id:atom.id,element:atom.element,p};placed.insert(record);return record;
      }
      const link=(a,b)=>{const bnd=M.createBond({atom1:a.id,atom2:b.id,source:'manual',order:1});bonds.push(bnd);return bnd;};
      const cap=(anchor,axis,test=true)=>{
        const p=add(anchor.p,mul(axis,R[anchor.element]+R.H));
        if(test&&placed.clash(p,'H',anchor))return false;
        link(anchor,append({element:'H'},p));return true;
      };
      for(const {t,rev,parity,flip} of plan){
        const [inSite,outSite]=rev?[t.sites[1],t.sites[0]]:t.sites;
        const inAnchor=t.atoms.find(a=>a.n===inSite.anchor).base,origin=reflect(xyz(inAnchor),flip);
        const inAxis=reflect(inSite.axis,flip),outAxis=reflect(outSite.axis,flip);
        const start=outgoing?add(outgoing.anchor.p,mul(outgoing.axis,bondLength||R[outgoing.anchor.element]+R[inAnchor.element])):[0,0,0];
        const phase=random()*2*Math.PI;
        let chosen;
        for(let a=0;a<(outgoing?24:1);a++){
          const matrix=outgoing?orientRows(inAxis,mul(outgoing.axis,-1),phase+a*2*Math.PI/24):null;
          const rot=v=>matrix?vec(matrix,v):v;
          const candidate=t.atoms.map(({base,n})=>({base,n,p:add(start,rot(sub(reflect(xyz(base),flip),origin)))}));
          if(candidate.some(p=>placed.clash(p.p,p.base.element,p.n===inSite.anchor?outgoing?.anchor:null)))continue;
          chosen={candidate,axis:rot(outAxis),entry:rot(inAxis)};break;
        }
        if(!chosen){failed=true;break;}
        const ids=new Map(chosen.candidate.map(p=>[p.n,append(p.base,p.p)]));
        for(const {a,c,b} of t.bonds)bonds.push(M.createBond({...b,id:undefined,atom1:ids.get(a).id,atom2:ids.get(c).id,source:'manual'}));
        for(const {type,indices} of t.groups){
          // Separate relative/racemic stereogroups belonging to different copies.
          const kind=type.replace(/\d+$/,'');groups.push({type:kind.endsWith('STEABS')?kind:kind+String(groups.length+1),atomIds:indices.map(n=>ids.get(n).id)});
        }
        const anchor=ids.get(inSite.anchor);
        if(outgoing){
          const bnd=link(outgoing.anchor,anchor),rightUnit=repeatUnits.length;
          joins.push({bondId:bnd.id,leftUnit:rightUnit-1,rightUnit,leftPort:repeatUnits.at(-1).exit,rightPort:rev?'X2':'X1',
            leftAtomId:outgoing.anchor.id,rightAtomId:anchor.id});
        }
        else if(!cap(anchor,chosen.entry)){failed=true;break;}
        outgoing={anchor:ids.get(outSite.anchor),axis:chosen.axis};
        repeatUnits.push({label:t.label,enter:rev?'X2':'X1',exit:rev?'X1':'X2',atomIds:[...ids.values()].map(a=>a.id),
          headAtomId:ids.get(t.sites[0].anchor).id,tailAtomId:ids.get(t.sites[1].anchor).id,
          centerAtomId:ids.get(t.center)?.id||null,chainRelativeParity:parity,mirrored:flip});
      }
      if(!failed&&cap(outgoing.anchor,outgoing.axis)){
        const abs=groups.filter(g=>g.type.endsWith('STEABS')).flatMap(g=>g.atomIds);
        return M.createState({atoms,bonds,metadata:{title:'共重合体 ('+count+'単位)',sourceFormat:'mol',molVersion:'V3000',bondsInferred:false,
          stereoGroups:[...groups.filter(g=>!g.type.endsWith('STEABS')),...(abs.length?[{type:'MDLV30/STEABS',atomIds:abs}]:[])],
          polymer:{seed,sequence,retention,orientation,tacticity,units:repeatUnits,joins}}});
      }
    }
    throw Error('重なりを避けて鎖を接続できませんでした。テンプレートの接続方向、重合度、結合長を確認してください。構造は変更していません。');
  }
  MV.PolymerBuilder={build};
})(window);
