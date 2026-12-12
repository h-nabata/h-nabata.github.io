/* Validation shared by the Open Babel worker and its tests. All indices are zero-based. */
(function(root){
  'use strict';
  const sub=(a,b)=>a.map((v,k)=>v-b[k]);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const key=(i,j)=>i<j?i+':'+j:j+':'+i;
  const identity=a=>[a.number,a.isotope,a.charge,a.spin].join('/');

  function checkInput(source){
    if(source.atoms.some(a=>!a.number))throw Error('元素が未指定の原子があります。元素を選んでから3D生成してください。');
    const valence=source.atoms.map(a=>a.hydrogens);
    for(const {i,j,order,aromatic} of source.bonds){
      // Do not treat aromatic CTAB codes as numerical bond multiplicities.
      const increment=aromatic?1:order;
      valence[i]+=increment;valence[j]+=increment;
    }
    const bad=source.atoms.findIndex((a,i)=>a.number===6&&!a.charge&&valence[i]>4);
    if(bad>=0)throw Error('原子 '+(bad+1)+' の炭素の結合次数の合計が4を超えています。結合を確認してください。');
  }

  function checkGraph(source,target){
    const n=source.atoms.length,missing=source.atoms.map(a=>a.hydrogens);
    const fail=()=>{throw Error('3D生成中に原子・電荷・同位体・結合または水素の位置が変わりました。入力を確認してください。');};
    if(target.atoms.length!==n+missing.reduce((sum,h)=>sum+h,0)||
       source.atoms.some((a,i)=>identity(a)!==identity(target.atoms[i]))||
       target.atoms.slice(n).some(a=>a.number!==1||a.charge||a.isotope||a.spin))fail();
    const expected=new Map(source.bonds.map(b=>[key(b.i,b.j),b])),seen=new Set();
    for(const b of target.bonds){
      const a=Math.min(b.i,b.j),c=Math.max(b.i,b.j);
      if(!Number.isInteger(a)||!Number.isInteger(c)||a<0||c>=target.atoms.length||a===c)fail();
      if(c>=n){
        if(a>=n||b.order!==1||seen.has(c))fail();
        seen.add(c);missing[a]--;
      }else{
        const id=key(a,c),before=expected.get(id);
        if(!before||before.order!==b.order&&!(before.aromatic&&b.aromatic))fail();
        expected.delete(id);
      }
    }
    if(expected.size||missing.some(Boolean))fail();
  }

  // Tolerances reject gross failures, not nonstandard but plausible geometries.
  function inspect(graph,points){
    const {atoms,bonds}=graph;
    if(points.length!==atoms.length||points.some(p=>p.length!==3||!p.every(Number.isFinite)))
      throw Error('3D座標に不正な値があります。');
    const adjacent=atoms.map(()=>[]),signs=[];
    for(const {i,j} of bonds){
      adjacent[i].push(j);adjacent[j].push(i);
      const distance=Math.hypot(...sub(points[i],points[j]));
      const isH=atoms[i].number===1||atoms[j].number===1;
      const light=atoms[i].number<=9&&atoms[j].number<=9;
      if(distance<(isH ? .45 : .75)||distance>(light ? (isH ? 1.6 : 2.3) : 4))
        throw Error('原子 '+(i+1)+' と '+(j+1)+' の結合距離が異常です。');
    }
    for(let i=0;i<atoms.length;i++)for(let j=i+1;j<atoms.length;j++){
      const a=points[i],b=points[j],dx=a[0]-b[0],dy=a[1]-b[1],dz=a[2]-b[2];
      const limit=(atoms[i].number===1||atoms[j].number===1) ? .7 : 1.05;
      if(dx*dx+dy*dy+dz*dz<limit*limit&&!adjacent[i].includes(j))
        throw Error('結合のない原子 '+(i+1)+' と '+(j+1)+' が重なっています。');
    }
    const visited=new Set();
    let fragments=0;
    for(let i=0;i<atoms.length;i++){
      if(!visited.has(i)){
        fragments++;
        const stack=[i];visited.add(i);
        while(stack.length)for(const j of adjacent[stack.pop()])if(!visited.has(j)){visited.add(j);stack.push(j);}
      }
      if(adjacent[i].length!==4||![6,7,14,15,16].includes(atoms[i].number))continue;
      const [a,b,c,d]=adjacent[i].map(j=>points[j]);
      const volume=dot(sub(a,d),cross(sub(b,d),sub(c,d)));
      if(Math.abs(volume)<.1)throw Error('原子 '+(i+1)+' の四面体配置が平面に潰れています。');
      signs.push(Math.sign(volume));
    }
    for(const {i,j,order,aromatic} of bonds){
      if(order!==2||aromatic||adjacent[i].length!==3||adjacent[j].length!==3)continue;
      const axis=sub(points[j],points[i]);
      const a=sub(points[adjacent[i].find(k=>k!==j)],points[i]);
      const b=sub(points[adjacent[j].find(k=>k!==i)],points[j]);
      signs.push(Math.sign(dot(cross(a,axis),cross(b,axis))));
    }
    return {fragments,orientation:signs.join(',')};
  }
  const api={checkInput,checkGraph,inspect};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.ConformerCheck=api;
})(typeof self==='undefined'?globalThis:self);
