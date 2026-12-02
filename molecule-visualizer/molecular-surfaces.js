/* The boundary of the union of atomic spheres, sampled on an orthogonal grid. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  // RDKit 2026.09.3 PeriodicTable.GetRvdw(), in Å. Element-based radii, not ionic radii.
  const radii=Object.freeze({
    H:1.2,He:1.4,Li:2.2,Be:1.9,B:1.8,C:1.7,N:1.6,O:1.55,F:1.5,Ne:1.54,
    Na:2.4,Mg:2.2,Al:2.1,Si:2.1,P:1.95,S:1.8,Cl:1.8,Ar:1.88,K:2.8,Ca:2.4,
    Sc:2.3,Ti:2.15,V:2.05,Cr:2.05,Mn:2.05,Fe:2.05,Co:2,Ni:2,Cu:2,Zn:2.1,
    Ga:2.1,Ge:2.1,As:2.05,Se:1.9,Br:1.9,Kr:2.02,Rb:2.9,Sr:2.55,Y:2.4,Zr:2.3,
    Nb:2.15,Mo:2.1,Tc:2.05,Ru:2.05,Rh:2,Pd:2.05,Ag:2.1,Cd:2.2,In:2.2,Sn:2.25,
    Sb:2.2,Te:2.1,I:2.1,Xe:2.16,Cs:3,Ba:2.7,La:2.5,Ce:2.48,Pr:2.47,Nd:2.45,
    Pm:2.43,Sm:2.42,Eu:2.4,Gd:2.38,Tb:2.37,Dy:2.35,Ho:2.33,Er:2.32,Tm:2.3,Yb:2.28,
    Lu:2.27,Hf:2.25,Ta:2.2,W:2.1,Re:2.05,Os:2,Ir:2,Pt:2.05,Au:2.1,Hg:2.05,
    Tl:2.2,Pb:2.3,Bi:2.3,Po:2,At:2,Rn:2,Fr:2,Ra:2,Ac:2,Th:2.4,
    Pa:2,U:2.3,Np:2,Pu:2,Am:2,Cm:2,Bk:2,Cf:2,Es:2,Fm:2,
    Md:2,No:2,Lr:2,Rf:2,Db:2,Sg:2,Bh:2,Hs:2,Mt:2,Ds:2,
    Rg:2,Cn:2,Nh:2,Fl:2,Mc:2,Lv:2,Ts:2,Og:2
  });
  const axes=['x','y','z'];
  const maxGridPoints=1_000_000, maxSphereVisits=24_000_000;
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

  function sphereGrid(spheres,spacing) {
    const halo=Math.sqrt(3)*spacing;
    const origin=axes.map((_,i)=>Math.min(...spheres.map(({center,radius})=>center[i]-radius))-2*spacing);
    const dimensions=axes.map((_,i)=>Math.ceil((Math.max(...spheres.map(({center,radius})=>center[i]+radius))-origin[i])/spacing)+3);
    const [nx,ny,nz]=dimensions;
    if (Math.max(...dimensions)>320 || nx*ny*nz>maxGridPoints) return null;
    const reach=spheres.reduce((sum,{radius})=>sum+(2*(radius+halo)/spacing+1)**3,0);
    if (reach>maxSphereVisits) return null;

    // Every grid edge crossing is at most one cell diagonal from a sphere.
    // Values beyond that shell cannot move the zero surface.
    const values=new Float32Array(nx*ny*nz).fill(-halo);
    for (const {center,radius} of spheres) {
      const outer=radius+halo, outer2=outer*outer;
      const [x0,y0,z0]=center.map((c,i)=>Math.max(0,Math.ceil((c-outer-origin[i])/spacing)));
      const [x1,y1,z1]=center.map((c,i)=>Math.min(dimensions[i]-1,Math.floor((c+outer-origin[i])/spacing)));
      for (let i=x0;i<=x1;i++) {
        const dx2=(origin[0]+i*spacing-center[0])**2;
        for (let j=y0;j<=y1;j++) {
          const dxy2=dx2+(origin[1]+j*spacing-center[1])**2;
          if (dxy2>outer2) continue;
          let index=(i*ny+j)*nz+z0;
          for (let k=z0;k<=z1;k++,index++) {
            const d2=dxy2+(origin[2]+k*spacing-center[2])**2;
            if (d2<=outer2) values[index]=Math.max(values[index],radius-Math.sqrt(d2));
          }
        }
      }
    }
    const steps=[[spacing,0,0],[0,spacing,0],[0,0,spacing]];
    return {origin,steps,dimensions,values,stride:1};
  }

  function keepExternalSolvent(grid) {
    const {values,dimensions:[nx,ny,nz]}=grid;
    const slice=ny*nz;
    const external=new Uint8Array(values.length), queue=new Uint32Array(values.length);
    let count=0;
    function visit(index) {
      if (!external[index] && values[index]<0) {
        external[index]=1;
        queue[count++]=index;
      }
    }
    // The origin and the padded box faces lie outside every inflated sphere.
    visit(0);
    for (let head=0;head<count;head++) {
      const index=queue[head], row=index%slice, column=index%nz;
      if (index>=slice) visit(index-slice);
      if (index<(nx-1)*slice) visit(index+slice);
      if (row>=nz) visit(index-nz);
      if (row<slice-nz) visit(index+nz);
      if (column>0) visit(index-1);
      if (column<nz-1) visit(index+1);
    }
    // A probe center cannot reach an enclosed pocket from bulk solvent.
    for (let i=0;i<values.length;i++) if (!external[i] && values[i]<0) values[i]=-values[i];
  }

  function makeSurface(atoms,mode,probe,spacing) {
    if (!['vdw','sas'].includes(mode)) throw Error('分子表面の種類を確認してください。');
    if (!Array.isArray(atoms)||atoms.length<1||atoms.length>12000) throw Error('分子表面には1〜12,000原子の構造が必要です。');
    if (!(spacing>=0.08&&spacing<=1.2&&Number.isFinite(spacing))) throw Error('分子表面の格子間隔は0.08〜1.2 Åで指定してください。');
    if (mode==='vdw') probe=0;
    if (!(probe>=0&&probe<=5&&Number.isFinite(probe))) throw Error('プローブ半径は0〜5 Åで指定してください。');
    const spheres=atoms.map(atom=>{
      if (!Object.hasOwn(radii,atom.element)) throw Error(`元素 ${atom.element} のvdW半径がありません。`);
      const center=axes.map(axis=>atom[axis]);
      if (center.some(c=>!Number.isFinite(c)||Math.abs(c)>1e5)) throw Error('分子表面を作る原子座標が範囲外です。');
      return {center,radius:radii[atom.element]+probe};
    });
    for (let actual=spacing;actual<=2.5;actual*=1.22) {
      const grid=sphereGrid(spheres,actual);
      if (!grid) continue;
      if (mode==='sas') keepExternalSolvent(grid);
      const mesh=MV.VolumeData.march(grid,0,0,1,MV.VolumeData.MAX_TRIANGLES,'positive');
      if (mesh?.positive.length) return {...mesh,coarsened:actual>spacing,spacing:actual,mode,probe};
    }
    throw Error('表示できる分子表面を生成できません。座標の広がりや格子間隔を確認してください。');
  }

  function sampleCube(source,field) {
    if (source?.format!=='cube'||!Number.isInteger(field)||!source.fields[field]) throw Error('ESPとして使うCUBEのデータ列を選んでください。');
    const {origin,steps,dimensions,values,stride}=source.grid;
    const [a,b,c]=steps, reciprocal=[cross(b,c),cross(c,a),cross(a,b)], det=dot(a,reciprocal[0]);
    const [,ny,nz]=dimensions;
    return (x,y,z)=>{
      const relative=[x-origin[0],y-origin[1],z-origin[2]];
      const fractional=reciprocal.map(axis=>dot(axis,relative)/det);
      if (fractional.some((v,i)=>v< -1e-6||v>dimensions[i]-1+1e-6)) return NaN;
      const point=fractional.map((v,i)=>Math.max(0,Math.min(v,dimensions[i]-1)));
      const [i,j,k]=point.map((v,axis)=>Math.min(Math.floor(v),dimensions[axis]-2));
      const [fx,fy,fz]=[point[0]-i,point[1]-j,point[2]-k];
      let sample=0;
      for (let dx=0;dx<=1;dx++) for (let dy=0;dy<=1;dy++) for (let dz=0;dz<=1;dz++) {
        const index=(((i+dx)*ny+j+dy)*nz+k+dz)*stride+field;
        sample+=values[index]*(dx?fx:1-fx)*(dy?fy:1-fy)*(dz?fz:1-fz);
      }
      return sample;
    };
  }

  function paintEsp(mesh,source,field) {
    const sample=sampleCube(source,field);
    const triangles=mesh.positive;
    const potential=new Float32Array(triangles.length/9);
    let range=0, missing=0;
    // Assign each face its centroid value. Points outside the grid are not extrapolated.
    for (let i=0;i<triangles.length;i+=9) {
      const value=sample((triangles[i]+triangles[i+3]+triangles[i+6])/3,
        (triangles[i+1]+triangles[i+4]+triangles[i+7])/3,(triangles[i+2]+triangles[i+5]+triangles[i+8])/3);
      potential[i/9]=value;
      if (Number.isFinite(value)) range=Math.max(range,Math.abs(value));
      else missing++;
    }
    if (missing===potential.length) throw Error('CUBEの格子範囲が分子表面を覆っていません。');
    return {...mesh,potential,potentialRange:range,missingPotential:missing};
  }

  MV.MolecularSurfaces={makeSurface,sampleCube,paintEsp,radii};
})(typeof window==='undefined'?self:window);
