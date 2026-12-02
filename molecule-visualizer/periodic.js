/* Periodic geometry and structural formats. Cell vectors are rows, in Å. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer, IO=MV?.IO, M=MV?.Model;
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const xyz=a=>[a.x,a.y,a.z];
  function cell(v,pbc=[true,true,true]){
    if(!Array.isArray(v)||v.length!==3||v.some(r=>!Array.isArray(r)||r.length!==3||r.some(x=>!Number.isFinite(x))))throw Error('セルは3×3の有限な数値で指定してください。');
    const volume=dot(v[0],cross(v[1],v[2]));
    if(Math.abs(volume)<1e-6||v.some(r=>Math.hypot(...r)>10000))throw Error('セルが特異、極端に小さい、または大きすぎます。');
    if(!Array.isArray(pbc)||pbc.length!==3||pbc.some(x=>typeof x!=='boolean'))throw Error('周期境界は3方向の真偽値で指定してください。');
    return {vectors:v.map(r=>r.slice()),pbc:pbc.slice()};
  }
  function sameCell(a,b){
    if(!a||!b)return !a&&!b;
    return a.pbc.every((flag,i)=>flag===b.pbc[i]) &&
      a.vectors.every((row,i)=>row.every((x,j)=>Math.abs(x-b.vectors[i][j])<=1e-8));
  }
  // Keep fractional image shifts separate from Cartesian coordinates. Already
  // continuous trajectories then retain their coordinates exactly.
  function continuousImages(images,c){
    if(!c?.pbc.some(Boolean)||images.length<2)return images;
    const closest=prepareMinimumImage(c), result=[images[0]];
    for(const frame of images.slice(1)){
      const previous=result[result.length-1];
      result.push(frame.map((position,i)=>{
        const step=position.map((value,j)=>value-previous[i][j]);
        const {shift,distance}=closest(step);
        if(Math.hypot(...step)<=distance+1e-12)return position;
        if(shift.every(n=>n===0))return position;
        const translation=cartesian(shift,c);
        return position.map((value,j)=>value+translation[j]);
      }));
    }
    return result;
  }
  function reciprocal(c){const v=c.vectors,d=dot(v[0],cross(v[1],v[2]));return [cross(v[1],v[2]),cross(v[2],v[0]),cross(v[0],v[1])].map(r=>r.map(x=>x/d));}
  function fractional(p,c){return reciprocal(c).map(r=>dot(r,p));}
  function cartesian(p,c){return [0,1,2].map(j=>p.reduce((s,x,i)=>s+x*c.vectors[i][j],0));}
  function checkImageBounds(bounds){
    if(bounds.some(([lo,hi])=>!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)))throw Error('格子像のインデックスが数値範囲を超えています。座標・セルを確認してください。');
  }
  // Work in the space of allowed translations: vacuum coordinates contribute
  // the same perpendicular distance to every image and cannot select a shift.
  function preparePartialImage(vectors, pbc){
    const basis=vectors.flatMap((v,i)=>pbc[i]?[{v,shift:[0,1,2].map(j=>Number(i===j))}]:[]);
    const result=(delta,shift)=>{
      if(!shift.every(Number.isSafeInteger))throw Error('格子像のインデックスが数値範囲を超えています。');
      const vector=delta.map((x,j)=>x+shift.reduce((total,n,i)=>total+n*vectors[i][j],0));
      return {vector,distance:Math.hypot(...vector),shift};
    };
    if(!basis.length)return delta=>result(delta,[0,0,0]);
    let [a,b]=basis;
    if(!b)return delta=>{
      const n=Math.round(dot(delta,a.v)/dot(a.v,a.v));
      return result(delta,a.shift.map(i=>-n*i));
    };
    // Gauss-reduce a 2D lattice, carrying the integer change of basis.
    while(true){
      if(dot(b.v,b.v)<dot(a.v,a.v))[a,b]=[b,a];
      const multiple=Math.round(dot(a.v,b.v)/dot(a.v,a.v));
      if(!multiple)break;
      b={v:b.v.map((x,i)=>x-multiple*a.v[i]),shift:b.shift.map((x,i)=>x-multiple*a.shift[i])};
    }
    const aa=dot(a.v,a.v), shear=dot(a.v,b.v)/aa;
    const perpendicular=b.v.map((x,i)=>x-shear*a.v[i]), height2=dot(perpendicular,perpendicular);
    return delta=>{
      const y=dot(delta,perpendicular)/height2, alongA=dot(delta,a.v)/aa;
      const center=Math.round(y);
      let best=Infinity, shift;
      // In a reduced lattice the row height is at least sqrt(3)/2 times |a|.
      // The closest point must be on the nearest row or one of its two neighbors.
      for(const n of [center,center-1,center+1]){
        const x=alongA-shear*n, m=Math.round(x);
        const distance2=aa*(x-m)**2+height2*(y-n)**2;
        if(distance2<best){
          best=distance2;shift=a.shift.map((v,i)=>-m*v-n*b.shift[i]);
        }
      }
      return result(delta,shift);
    };
  }
  // In a strongly sheared 3-D cell a Cartesian product of index bounds can
  // be enormous. Visit lattice planes instead and solve each 2-D problem exactly.
  function prepareLayerSearch(vectors){
    const normals=vectors.map((_,i)=>cross(vectors[(i+1)%3],vectors[(i+2)%3]));
    const areas=normals.map(v=>Math.hypot(...v)), axis=areas.indexOf(Math.min(...areas));
    const normal=normals[axis].map(x=>x/areas[axis]), spacing=dot(vectors[axis],normal);
    const withinPlane=preparePartialImage(vectors,vectors.map((_,i)=>i!==axis));
    return delta=>{
      const center=dot(delta,normal)/spacing, nearest=Math.round(center);
      const atLayer=k=>{
        const image=withinPlane(delta.map((x,i)=>x-k*vectors[axis][i]));
        image.shift[axis]=-k;
        return image;
      };
      let best=atLayer(nearest);
      const reach=best.distance/Math.abs(spacing);
      const low=Math.ceil(center-reach-1e-9), high=Math.floor(center+reach+1e-9);
      checkImageBounds([[low,high]]);
      if(high-low>20000)throw Error('セルの傾斜が極端なため最小像探索の上限を超えました。セルを簡約してください。');
      for(let k=low;k<=high;k++){
        if(k===nearest)continue;
        const candidate=atLayer(k);
        if(candidate.distance<best.distance)best=candidate;
      }
      return best;
    };
  }
  // A prepared kernel owns a cell snapshot: mutations cannot invalidate its inverse.
  // The bounded lattice search is retained for skew and partially periodic cells.
  function prepareMinimumImage(c){
    const v=c.vectors.map(r=>r.slice()),pbc=c.pbc.slice(),rec=reciprocal({vectors:v});
    const norms=rec.map(r=>Math.hypot(...r));
    const orthogonal=dot(v[0],v[1])===0&&dot(v[0],v[2])===0&&dot(v[1],v[2])===0;
    const fractional=p=>rec.map(r=>dot(r,p));
    const cart=(x,y,z)=>[x*v[0][0]+y*v[1][0]+z*v[2][0],x*v[0][1]+y*v[1][1]+z*v[2][1],x*v[0][2]+y*v[1][2]+z*v[2][2]];
    let layerSearch;
    const solve=pbc.every(Boolean)?delta=>{
      const f=fractional(delta),initial=f.map((x,i)=>pbc[i]?Math.round(x):0);
      let vector=cart(f[0]-initial[0],f[1]-initial[1],f[2]-initial[2]),best=dot(vector,vector),shift=initial.map(x=>-x);
      if(!initial.every(Number.isSafeInteger))throw Error('格子像のインデックスが数値範囲を超えています。');
      if(orthogonal)return {vector,distance:Math.sqrt(best),shift};
      const radius=Math.sqrt(best),bounds=norms.map((n,i)=>pbc[i]?[Math.ceil(f[i]-n*radius-1e-9),Math.floor(f[i]+n*radius+1e-9)]:[0,0]);
      checkImageBounds(bounds);
      if(bounds.reduce((s,b)=>s*(b[1]-b[0]+1),1)>20000){
        layerSearch ||= prepareLayerSearch(v);
        return layerSearch(delta);
      }
      for(let a=bounds[0][0];a<=bounds[0][1];a++)for(let b=bounds[1][0];b<=bounds[1][1];b++)for(let d=bounds[2][0];d<=bounds[2][1];d++){
        const x=f[0]-a,y=f[1]-b,z=f[2]-d;
        const vx=x*v[0][0]+y*v[1][0]+z*v[2][0],vy=x*v[0][1]+y*v[1][1]+z*v[2][1],vz=x*v[0][2]+y*v[1][2]+z*v[2][2];
        const dist=vx*vx+vy*vy+vz*vz;
        if(dist<best-1e-12){best=dist;vector=[vx,vy,vz];shift=[-a,-b,-d];}
      }
      return {vector,distance:Math.sqrt(best),shift};
    }:preparePartialImage(v,pbc);
    // A short periodic repeat can place several copies of an atom within one
    // bonding radius. Outside such cells the nearest image already suffices.
    const maxReciprocalNorm=Math.max(...norms.map((n,i)=>pbc[i]?n:0));
    solve.contactShifts=(delta,minimum,radius)=>{
      const nearest=()=>[solve(delta).shift];
      if(2*radius*maxReciprocalNorm<1)return nearest();
      const f=fractional(delta);
      const bounds=f.map((x,i)=>pbc[i]
        ? [Math.ceil(-x-radius*norms[i]-1e-9),Math.floor(-x+radius*norms[i]+1e-9)]
        : [0,0]);
      checkImageBounds(bounds);
      // Very small or unreduced cells can have arbitrarily many images.
      // Keep their original nearest-image display rather than flooding the canvas.
      if(bounds.reduce((count,[lo,hi])=>count*Math.max(0,hi-lo+1),1)>512)return nearest();
      const shifts=[];
      for(let a=bounds[0][0];a<=bounds[0][1];a++)
        for(let b=bounds[1][0];b<=bounds[1][1];b++)
          for(let d=bounds[2][0];d<=bounds[2][1];d++){
            const vec=cart(f[0]+a,f[1]+b,f[2]+d),distSq=dot(vec,vec);
            if(distSq>=minimum*minimum&&distSq<=radius*radius)shifts.push([a,b,d]);
          }
      // A manually assigned bond may be longer than the inference cutoff.
      return shifts.length?shifts:nearest();
    };
    solve.fractional=fractional;solve.reciprocalNorms=norms;return solve;
  }
  function minimumImage(delta,c){return prepareMinimumImage(c)(delta);}
  // Build consecutive bonds in their nearest images, as ASE does for internals.
  function coordinateValue(type, atoms, cell){
    const points=[atoms[0]], mic=cell?.pbc.some(Boolean)?prepareMinimumImage(cell):null;
    for(let i=1;i<atoms.length;i++){
      const delta=xyz(atoms[i]).map((x,k)=>x-xyz(atoms[i-1])[k]);
      const [dx,dy,dz]=mic?mic(delta).vector:delta, previous=points[i-1];
      points.push({x:previous.x+dx,y:previous.y+dy,z:previous.z+dz});
    }
    if(type==='distance')return MV.Geometry.distance(...points);
    if(type==='angle')return MV.Geometry.angle(...points);
    return MV.Geometry.dihedral(...points);
  }
  function wrap(s){const c=s.metadata.cell;if(!c)throw Error('周期セルがありません。');s.atoms.forEach(a=>{const f=fractional(xyz(a),c).map((x,i)=>c.pbc[i]?x-Math.floor(x):x);[a.x,a.y,a.z]=cartesian(f,c);});}
  function supercell(s,n){
    if(!s.metadata.cell)throw Error('周期セルがありません。');if(n.length!==3||n.some(x=>!Number.isInteger(x)||x<1||x>8)||s.atoms.length*n.reduce((a,b)=>a*b,1)>2000)throw Error('反復数は各1〜8、合計2000原子までです。');
    const repeats=n[0]*n[1]*n[2];
    if(repeats>1){
      const opt=s.metadata.optimization;
      if(s.metadata.groupConstraints?.enabled || (opt?.internalEnabled && opt.coordinates?.some(r=>r.enabled!==false)) || opt?.rigidGroups?.some(r=>r.enabled!==false))
        throw Error('スーパーセルでは原子団・内部座標の拘束が別の周期像を指すことがあります。これらの拘束を外し、作成後に設定してください。');
      if((s.metadata.multiplicity??1)!==1)throw Error('開殻単位の複製では全体のスピン状態を決められません。目的の多重度と構造を指定した入力を用意してください。');
    }
    const c=s.metadata.cell, mic=prepareMinimumImage(c);
    const result=M.cloneEditableState(s);
    const copies=[], byId=new Map(s.atoms.map(atom=>[atom.id,atom]));
    result.atoms=[];result.bonds=[];
    for(let a=0;a<n[0];a++)for(let b=0;b<n[1];b++)for(let d=0;d<n[2];d++){
      const tile=[a,b,d], offset=cartesian(tile,c), ids=new Map();
      const original=copies.length===0;
      for(const atom of s.atoms){
        const next=M.createAtom({...atom,id:original?atom.id:undefined,x:atom.x+offset[0],y:atom.y+offset[1],z:atom.z+offset[2]});
        if(!original&&next.protein)next.protein.segment=JSON.stringify([next.protein.segment,tile]);
        if(!original&&next.nucleotide){
          next.nucleotide.segment=JSON.stringify([next.nucleotide.segment,tile]);
          delete next.nucleotide.seqresIndex;
        }
        ids.set(atom.id,next.id);result.atoms.push(next);
      }
      copies.push({tile,ids});
    }
    const target=(tile,shift)=>{
      const [a,b,d]=tile.map((v,k)=>((v+shift[k])%n[k]+n[k])%n[k]);
      return copies[(a*n[1]+b)*n[2]+d].ids;
    };
    // A bond drawn through a unit-cell face joins *different* tiles after replication.
    function imageShifts(first,second,bond){
      const a=byId.get(first), b=byId.get(second);
      if(!a||!b)return [];
      return MV.Bonding.imageShifts(mic,xyz(b).map((v,k)=>v-xyz(a)[k]),bond,a,b);
    }
    const occupied=new Set();
    for(const bond of s.bonds.filter(b=>b.source!=='inferred')){
      const shifts=imageShifts(bond.atom1,bond.atom2,bond);
      let first=true;
      for(const {tile,ids} of copies)for(const shift of shifts){
        const atom1=ids.get(bond.atom1),atom2=target(tile,shift).get(bond.atom2),key=M.normalizeBondKey(atom1,atom2);
        if(occupied.has(key))continue;
        occupied.add(key);result.bonds.push(M.createBond({...bond,id:first?bond.id:undefined,atom1,atom2}));first=false;
      }
    }
    const suppressed=new Set();
    for(const key of s.metadata.suppressedBondKeys||[]){
      const [first,second]=key.split('::'),shifts=imageShifts(first,second,{type:'covalent'});
      for(const {tile,ids} of copies)for(const shift of shifts)
        suppressed.add(M.normalizeBondKey(ids.get(first),target(tile,shift).get(second)));
    }
    const fixed=result.metadata.constraints;
    if(fixed){
      const base=fixed.fixedAtomIds;
      if(base.some(id=>!byId.has(id)))throw Error('削除済みの固定原子があります。固定対象を修正してください。');
      fixed.fixedAtomIds=copies.flatMap(({ids})=>base.map(id=>ids.get(id)));
    }
    const opt=result.metadata.optimization;
    if(opt?.fixedComponents?.length){
      const rows=opt.fixedComponents, used=new Set(rows.map(row=>row.id));
      if(rows.length*copies.length>500)throw Error('複製後の方向固定が500件を超えます。反復数を減らしてください。');
      if(rows.some(row=>!byId.has(row.atomId)))throw Error('削除済みの方向固定対象があります。拘束条件を修正してください。');
      let sequence=0;
      opt.fixedComponents=copies.flatMap(({ids},i)=>rows.map(row=>{
        if(i===0)return row;
        let id;
        do{id='supercell-direction-'+(++sequence);}while(used.has(id));
        used.add(id);return {...row,id,atomId:ids.get(row.atomId),axes:row.axes.slice()};
      }));
    }
    result.metadata.cell=cell(c.vectors.map((r,i)=>r.map(x=>x*n[i])),c.pbc);
    result.metadata.suppressedBondKeys=[...suppressed];
    if(Number.isFinite(s.metadata.totalCharge))result.metadata.totalCharge=repeats*s.metadata.totalCharge;
    for(const key of ['trajectory','frameIndex','externalCalculation','afirCalculation','modeDisplacement'])delete result.metadata[key];
    result.selectedAtomIds.clear();result.selectedBondIds.clear();
    MV.Bonding.refreshInferredBonds(result);
    return result;
  }
  const number=x=>{const n=Number(String(x).replace(/[dD]/,'e'));if(!String(x).trim()||!Number.isFinite(n))throw Error('構造データに無効な数値があります。');return n;};
  function parseFrame(lines,maxAtoms,inferBonds){
    const count=Number(lines[0]);if(!Number.isInteger(count)||count<0||count>maxAtoms||lines.length!==count+2)throw Error(`XYZの原子数と座標行数が一致しません（上限${maxAtoms}原子）。`);
    const tv=lines.slice(2).filter(l=>/^TV\s/i.test(l.trim()));
    if(tv.length&&tv.length!==3)throw Error('単位格子は TV X Y Z を3行で指定してください。');
    lines=[lines[0],lines[1],...lines.slice(2).filter(l=>!/^TV\s/i.test(l.trim()))];
    const comment=lines[1]||'', lattice=comment.match(/\bLattice="([^"]*)"/i),pbc=comment.match(/\bpbc="([^"]*)"/i),props=comment.match(/\bProperties=([^\s]+)/i);
    let flags;
    if(pbc){
      const tokens=pbc[1].trim().split(/\s+/);
      if(tokens.length!==3||tokens.some(x=>!/^(T|F|true|false|1|0)$/i.test(x)))throw Error('pbcは3方向の真偽値で指定してください。');
      flags=tokens.map(x=>/^(T|true|1)$/i.test(x));
    }
    let c=null;
    if(lattice){
      const v=lattice[1].trim().split(/\s+/).map(number);
      if(v.length!==9)throw Error('Latticeには9個の値が必要です。');
      c=cell([v.slice(0,3),v.slice(3,6),v.slice(6)],flags);
    }
    if(tv.length){
      const tc=cell(tv.map(l=>l.trim().split(/\s+/).slice(1).map(number)),flags);
      if(c&&c.vectors.some((r,i)=>r.some((v,j)=>Math.abs(v-tc.vectors[i][j])>1e-7)))throw Error('TVとLatticeの単位格子が一致しません。');
      c=tc;
    }
    if(!c&&flags?.some(Boolean))throw Error('周期方向がある場合はLatticeまたはTV格子が必要です。');
    const schema=(props?props[1]:'species:S:1:pos:R:3').split(':');let offset=0,fields=[];
    if(schema.length%3)throw Error('Propertiesが不正です。');for(let i=0;i<schema.length;i+=3){const size=Number(schema[i+2]);if(!Number.isInteger(size)||size<1||size>100)throw Error('Propertiesの列数が不正です。');fields.push({name:schema[i],type:schema[i+1],size,offset});offset+=size;}
    const species=fields.find(x=>x.name==='species'&&x.size===1),pos=fields.find(x=>x.name==='pos'&&x.size===3);if(!species||!pos)throw Error('Propertiesにはspeciesとposが必要です。');
    const atoms=lines.slice(2).map(line=>{const p=line.trim().split(/\s+/);if(p.length!==offset)throw Error('XYZの列数がPropertiesと一致しません。');if(!IO.ELEMENTS.includes(p[species.offset]))throw Error('無効な元素記号です。');const v=p.slice(pos.offset,pos.offset+3).map(number);return M.createAtom({element:p[species.offset],x:v[0],y:v[1],z:v[2],xyzExtras:Object.fromEntries(fields.filter(f=>f!==species&&f!==pos).map(f=>[f.name,{type:f.type,values:p.slice(f.offset,f.offset+f.size)}]))});});
    const title=comment.replace(/\b(Lattice|pbc)="[^"]*"/gi,'').replace(/\bProperties=\S+/i,'').trim();
    const s=M.createState({atoms,metadata:{title,sourceFormat:'xyz',cell:c}});
    if(inferBonds)MV.Bonding.refreshInferredBonds(s);
    return readMoveMasks(s);
  }
  function snapshot(s){const {trajectory,frameIndex,measurements,...rest}=s.metadata;const metadata=JSON.parse(JSON.stringify(rest));return {atoms:JSON.parse(JSON.stringify(s.atoms)),bonds:JSON.parse(JSON.stringify(s.bonds)),metadata};}
  // Normalize Unicode whitespace without collapsing the XYZ comment line.
  function normalizeXYZInput(text){return String(text).replace(/\r\n|[\r\u0085\u2028\u2029\v\f]/g,'\n').replace(/[\uFEFF\u200B]/g,'').replace(/[^\S\n]/gu,' ');}
  function parseXYZ(text,{maxAtoms=2000,inferBonds=true,singleFrame=false}={}){
    const lines=normalizeXYZInput(text).split('\n');
    let row=0;
    while(row<lines.length&&!lines[row].trim())row++;
    if(!/^\d+$/.test(lines[row]?.trim()||'')){
      const nonempty=lines.slice(row).map(l=>l.trim()).filter(Boolean);if(!nonempty.length)throw Error('XYZが空です。');const tv=nonempty.filter(l=>/^TV\s/i.test(l)),body=nonempty.filter(l=>!/^TV\s/i.test(l));
      const s=parseFrame([String(body.length),'',...body],maxAtoms,inferBonds);
      if(tv.length){s.metadata.cell=cell(tv.map(l=>l.trim().split(/\s+/).slice(1).map(number)));if(inferBonds)MV.Bonding.refreshInferredBonds(s);}
      return s;
    }
    const frames=[];
    let first=null,total=0,count=0;
    while(row<lines.length){
      if(!lines[row].trim()){row++;continue;}
      const n=Number(lines[row++]);
      if(!Number.isInteger(n)||n<0||n>maxAtoms||row>=lines.length)throw Error('XYZの原子数またはコメント行を確認してください。');
      if(singleFrame&&count)throw Error('大きなPDB・mmCIF構造の座標編集では、現在のフレーム1件を編集してください。');
      count++;total+=n;
      if(count>200||total>100000)throw Error('軌跡は200フレーム・合計100000原子までです。');
      const comment=lines[row++],body=[];
      while(body.length<n&&row<lines.length){const line=lines[row++];if(line.trim())body.push(line);}
      if(body.length!==n)throw Error('XYZの原子数と座標行数が一致しません。');
      while(row<lines.length&&(!lines[row].trim()||/^TV\s/i.test(lines[row].trim()))){const line=lines[row++];if(line.trim())body.push(line);}
      const frame=parseFrame([String(body.length),comment,...body],maxAtoms,inferBonds);
      if(!first)first=frame;
      else {
        if(count===2)frames.push(snapshot(first));
        frames.push(snapshot(frame));
      }
    }
    if(frames.length){first.metadata.trajectory=frames;first.metadata.frameIndex=0;}
    return first;
  }
  function readMoveMasks(s) {
    const whole=[],directions=[];
    function locked(field,lengths) {
      if(!field)return [];
      if(field.type!=='L'||!lengths.includes(field.values.length))throw Error('XYZの移動可否列の型または長さが不正です。');
      return field.values.map(raw=>{
        if(!/^(t|f|true|false|0|1)$/i.test(raw))throw Error('XYZの移動可否はTまたはFで指定してください。');
        return /^(f|false|0)$/i.test(raw);
      });
    }
    for(const atom of s.atoms){
      const cart=locked(atom.xyzExtras?.move_mask,[1,3]),frac=locked(atom.xyzExtras?.mv_fractional_move,[3]);
      if(cart.length&&cart.every(Boolean)||frac.length&&frac.every(Boolean))whole.push(atom.id);
      else if(cart.some(Boolean)||frac.some(Boolean)){
        const fractional=frac.some(Boolean);
        if(fractional&&(!s.metadata.cell||cart.some(Boolean)))throw Error('分率座標の移動可否にはセルと一意に定まる基底が必要です。');
        directions.push({id:'import-direction-'+atom.id,atomId:atom.id,basis:fractional?'fractional':'cartesian',axes:fractional?frac:cart,enabled:true});
      }
      if(atom.xyzExtras){delete atom.xyzExtras.move_mask;delete atom.xyzExtras.mv_fractional_move;}
    }
    if(whole.length&&!s.metadata.constraints)s.metadata.constraints={schema:'molecule-fixed-atoms/1',enabled:true,fixedAtomIds:whole};
    if(directions.length&&!s.metadata.optimization?.fixedComponents)s.metadata.optimization={...s.metadata.optimization,fixedComponents:directions};
    return s;
  }
  function moveMaskColumns(s){
    const c=s.metadata.constraints,fixed=new Set(c?.enabled?c.fixedAtomIds:[]);
    const components=new Map((s.metadata.optimization?.fixedComponents||[]).filter(x=>x.enabled!==false&&!fixed.has(x.atomId)).map(x=>[x.atomId,x]));
    const columns=[];
    for(const basis of ['cartesian','fractional']){
      const partial=[...components.values()].some(x=>(x.basis||'cartesian')===basis);
      if(!partial&&!(basis==='cartesian'&&fixed.size))continue;
      const name=basis==='cartesian'?'move_mask':'mv_fractional_move',size=partial?3:1;
      columns.push({name,type:'L',size,values(atom){
        const row=components.get(atom.id);
        if(basis==='cartesian'&&fixed.has(atom.id))return Array(size).fill('F');
        if(row&&(row.basis||'cartesian')===basis)return row.axes.map(lock=>lock?'F':'T');
        return Array(size).fill('T');
      }});
    }
    return columns;
  }
  function xyzExtraColumns(s){
    const extras=s.atoms[0]?.xyzExtras||{},keys=Object.keys(extras);
    if(s.atoms.some(a=>JSON.stringify(Object.keys(a.xyzExtras||{}))!==JSON.stringify(keys)))throw Error('拡張XYZの追加列が原子間で一致しません。プロジェクト形式で保存してください。');
    return keys.map(name=>({name,type:extras[name].type,size:extras[name].values.length,values:a=>a.xyzExtras[name].values}));
  }
  function xyzComment(s,columns,extendedCell){
    const c=s.metadata.cell;
    let title=String(s.metadata.title||'').replace(/[\r\n]/g,' ');
    if(c&&extendedCell)title+=` Lattice="${c.vectors.flat().map(String).join(' ')}"`;
    if(c&&(extendedCell||c.pbc.some(x=>!x)))title+=` pbc="${c.pbc.map(x=>x?'T':'F').join(' ')}"`;
    if((c&&extendedCell)||columns.length)title+=' Properties=species:S:1:pos:R:3'+columns.map(x=>`:${x.name}:${x.type}:${x.size}`).join('');
    return title.trim();
  }
  function toXYZ(s,includeMasks=true){
    const columns=xyzExtraColumns(s);
    if(includeMasks)columns.push(...moveMaskColumns(s));
    const rows=s.atoms.map(a=>[a.element,...xyz(a).map(x=>x.toFixed(10)),...columns.flatMap(col=>col.values(a))].join(' '));
    return [s.atoms.length,xyzComment(s,columns,true),...rows].join('\n')+'\n';
  }
  function editorCoordinate(value){
    const [mantissa,exponent]=String(value).split('e');
    const [integer,fraction='']=mantissa.split('.');
    // Keep the shortest round-trip representation, adding zeroes for readable columns.
    return [integer,'.'+fraction.padEnd(6,'0')+(exponent?'e'+exponent:'')];
  }
  // GRRM-style editor: TV rows are cell vectors, never atoms.
  function editorText(s,header=true){
    // Without a comment line an extra-column schema cannot be specified.
    const columns=header?xyzExtraColumns(s):[];
    const rows=s.atoms.map(atom=>({symbol:atom.element,values:xyz(atom).map(editorCoordinate),
      extras:columns.flatMap(column=>column.values(atom))}));
    if(s.metadata.cell)for(const vector of s.metadata.cell.vectors)
      rows.push({symbol:'TV',values:vector.map(editorCoordinate),extras:[]});

    let symbolWidth=0;
    const integerWidths=[0,0,0], fractionWidths=[0,0,0];
    for(const {symbol,values} of rows){
      symbolWidth=Math.max(symbolWidth,symbol.length);
      values.forEach(([integer,fraction],axis)=>{
        integerWidths[axis]=Math.max(integerWidths[axis],integer.length);
        fractionWidths[axis]=Math.max(fractionWidths[axis],fraction.length);
      });
    }
    const lines=header?[String(s.atoms.length),xyzComment(s,columns,false)]:[];
    for(const {symbol,values,extras} of rows){
      const coordinates=values.map(([integer,fraction],axis)=>
        integer.padStart(integerWidths[axis])+fraction.padEnd(fractionWidths[axis]));
      lines.push([symbol.padEnd(symbolWidth),...coordinates,...extras].join(' ').trimEnd());
    }
    return lines.join('\n')+'\n';
  }
  function lowerTriangular(s){
    const original=s.metadata.cell;
    if(!original)throw Error('まずTVを3行、または単位格子ダイアログで格子を指定してください。');
    const [a,b]=original.vectors, aLength=Math.hypot(...a);
    const e1=a.map(x=>x/aLength), shear=dot(b,e1);
    const perpendicular=b.map((x,i)=>x-shear*e1[i]), height=Math.hypot(...perpendicular);
    const e2=perpendicular.map(x=>x/height), rotation=[e1,e2,cross(e1,e2)];
    const rotate=v=>rotation.map(axis=>dot(v,axis));
    const vectors=[[aLength,0,0],[shear,height,0],rotate(original.vectors[2])];
    const metadata={...s.metadata,cell:cell(vectors,original.pbc)};
    const atoms=s.atoms.map(atom=>{
      const [x,y,z]=rotate(xyz(atom));
      if(![x,y,z].every(Number.isFinite))throw Error('回転後の座標が有限値ではありません。');
      return {...atom,x,y,z};
    });
    M.rotateCartesianProperties(atoms,metadata,rotation);
    delete metadata.externalCalculation;
    delete metadata.afirCalculation;
    if(metadata.trajectory){
      metadata.trajectory=metadata.trajectory.slice();
      metadata.trajectory[metadata.frameIndex??0]=snapshot({atoms,bonds:s.bonds,metadata});
    }
    Object.assign(s,{atoms,metadata});
  }
  // Import file flags once. Subsequent edits in the constraints panel take precedence.
  function importSelective(s, basis){
    const fixedAtomIds=[], fixedComponents=[];
    for(const atom of s.atoms){
      if(!atom.selective)continue;
      const axes=atom.selective.map(flag=>flag.toUpperCase()==='F');
      if(axes.every(Boolean))fixedAtomIds.push(atom.id);
      else if(axes.some(Boolean))fixedComponents.push({id:'import-direction-'+atom.id,atomId:atom.id,
        axes,enabled:true,basis});
    }
    if(fixedAtomIds.length)s.metadata.constraints={schema:'molecule-fixed-atoms/1',enabled:true,fixedAtomIds};
    if(fixedComponents.length)s.metadata.optimization={...s.metadata.optimization,fixedComponents};
    if(s.atoms.some(a=>a.selective))s.metadata.selectiveImported=true;
    return s;
  }
  function parsePOSCAR(text){
    const l=String(text).replace(/\r/g,'').trim().split('\n');if(l.length<8)throw Error('POSCARが短すぎます。');const scale=number(l[1]);if(!scale)throw Error('POSCARのスケールは0以外です。');const raw=l.slice(2,5).map(r=>r.trim().split(/\s+/).map(number));let c=cell(raw);const factor=scale>0?scale:Math.cbrt(-scale/Math.abs(dot(raw[0],cross(raw[1],raw[2]))));c=cell(raw.map(r=>r.map(x=>x*factor)));
    const names=l[5].trim().split(/\s+/),counts=l[6].trim().split(/\s+/).map(number);if(names.some(x=>!IO.ELEMENTS.includes(x))||names.length!==counts.length||counts.some(n=>!Number.isInteger(n)||n<0)||counts.reduce((a,b)=>a+b,0)>2000)throw Error('元素名のあるVASP 5形式のPOSCAR（2000原子以下）が必要です。');
    let index=7,selective=/^s/i.test(l[index].trim());if(selective)index++;const mode=l[index++].trim();if(!/^[dck]/i.test(mode))throw Error('DirectまたはCartesianを指定してください。');const atoms=[];
    names.forEach((element,i)=>{for(let j=0;j<counts[i];j++){const p=(l[index++]||'').trim().split(/\s+/);let v=p.slice(0,3).map(number);if(v.length!==3)throw Error('POSCAR座標が不足しています。');v=/^d/i.test(mode)?cartesian(v,c):v.map(x=>x*factor);const flags=selective?p.slice(3,6):null;if(selective&&(flags.length!==3||flags.some(x=>! /^[TF]$/i.test(x))))throw Error('Selective dynamicsの指定が不正です。');atoms.push(M.createAtom({element,x:v[0],y:v[1],z:v[2],selective:flags}));}});
    if(l.slice(index).some(x=>x.trim()))throw Error('速度・追加ブロックを含むPOSCARには未対応です。座標ブロックのみ読み込んでください。');
    const s=M.createState({atoms,metadata:{title:l[0],cell:c,sourceFormat:'poscar'}});importSelective(s,'fractional');MV.Bonding.refreshInferredBonds(s);return s;
  }
  function toPOSCAR(s){
    M.requireFullOccupancy(s.atoms);
    const c=s.metadata.cell;
    if(!c||!c.pbc.every(Boolean))throw Error('POSCARには3方向すべてが周期的なセルが必要です。');
    const fixed=s.metadata.constraints, ids=new Set(fixed?.enabled?fixed.fixedAtomIds:[]);
    const directions=new Map(s.metadata.optimization?.fixedComponents?.filter(row=>row.enabled!==false).map(row=>[row.atomId,row])||[]);
    function flags(atom){
      if(ids.has(atom.id))return ['F','F','F'];
      const row=directions.get(atom.id);
      if(!row){
        if(!s.metadata.selectiveImported&&!s.metadata.constraints&&!s.metadata.optimization&&atom.selective)return atom.selective;
        return ['T','T','T'];
      }
      if(row.basis==='fractional')return row.axes.map(f=>f?'F':'T');
      // Free lattice rows must span exactly the allowed Cartesian subspace.
      const free=c.vectors.map(v=>v.every((x,i)=>!row.axes[i]||Math.abs(x)<=1e-12*Math.hypot(...v)));
      if(free.filter(Boolean).length!==row.axes.filter(x=>!x).length)throw Error('このCartesian方向固定は格子方向のSelective dynamicsで表現できません。プロジェクト形式で保存してください。');
      return free.map(v=>v?'T':'F');
    }
    const elements=[...new Set(s.atoms.map(a=>a.element))];
    const selective=s.atoms.some(a=>a.selective)||ids.size||directions.size;
    const coords=elements.flatMap(e=>s.atoms.filter(a=>a.element===e).map(a=>{
      const position=fractional(xyz(a),c).map(x=>x.toFixed(12)).join(' ');
      return selective?position+' '+flags(a).join(' '):position;
    }));
    return [s.metadata.title||'Structure','1.0',...c.vectors.map(r=>r.join(' ')),elements.join(' '),
      elements.map(e=>s.atoms.filter(a=>a.element===e).length).join(' '),...(selective?['Selective dynamics']:[]),
      'Direct',...coords].join('\n')+'\n';
  }
  if(typeof module==='object'&&module.exports){
    module.exports={cell,prepareMinimumImage,minimumImage};
    return;
  }
  const oldProject=IO.parseProject,oldMol=IO.stateToMolText;
  IO.normalizeXYZInput=normalizeXYZInput;
  IO.parseXYZToState=parseXYZ;IO.stateToXYZText=toXYZ;
  IO.parseXYZAtoms=t=>{const s=parseXYZ(t);if(s.metadata.cell||s.metadata.trajectory)throw Error('原子団の追加は単一の非周期XYZを使用してください。');return {atoms:s.atoms,title:s.metadata.title};};
  IO.parseProject=t=>{const s=oldProject(t);
    if(!s.metadata.selectiveImported&&!s.metadata.constraints&&!s.metadata.optimization&&['poscar','espresso'].includes(s.metadata.sourceFormat)){
      importSelective(s,s.metadata.sourceFormat==='poscar'?'fractional':'cartesian');
    }
    if(s.metadata.cell)s.metadata.cell=cell(s.metadata.cell.vectors,s.metadata.cell.pbc);
    if(s.atoms.some(a=>a.xyzExtras?.move_mask||a.xyzExtras?.mv_fractional_move))readMoveMasks(s);
    if(s.metadata.trajectory){if(!Array.isArray(s.metadata.trajectory)||s.metadata.trajectory.length>200)throw Error('軌跡データが不正です。');s.metadata.trajectory=s.metadata.trajectory.map(f=>snapshot(IO.parseProject(JSON.stringify({format:'molecule-studio',version:1,...f,metadata:{...f.metadata,trajectory:undefined}}))));if(!Number.isInteger(s.metadata.frameIndex)||s.metadata.frameIndex<0||s.metadata.frameIndex>=s.metadata.trajectory.length)throw Error('フレーム番号が不正です。');}return s;};
  IO.parseAuto=t=>String(t).trim().startsWith('{')?IO.parseProject(t):IO.detectCTFile(t)?IO.parseMolToState(t):/^\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*$/.test(String(t).split('\n')[1]||'')&&!/^\d+\s*$/.test(String(t).split('\n')[0])?parsePOSCAR(t):parseXYZ(t);
  IO.stateToMolText=(s,version)=>{if(s.metadata.cell)throw Error('MOLは周期セルを保持できません。拡張XYZ・POSCAR・プロジェクトで保存してください。');return oldMol(s,version);};
  IO.stateToSDFText=s=>IO.stateToMolText(s)+(s.metadata.sdfProperties?String(s.metadata.sdfProperties)+'\n\n':'')+'$$$$\n';
  MV.Periodic={cell,sameCell,continuousImages,importSelective,coordinateValue,fractional,cartesian,minimumImage,prepareMinimumImage,wrap,supercell,parsePOSCAR,toPOSCAR,snapshot,xyz,editorText,lowerTriangular};
})(typeof window!=='undefined'?window:globalThis);
