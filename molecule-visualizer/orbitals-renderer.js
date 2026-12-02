/* Paint the outward faces of a volume or molecular mesh under the model. */
(function (global) {
  'use strict';
  const MV=global.MoleculeVisualizer;
  const cache=new WeakMap();
  const rangeSteps=24, lightSteps=15;
  const negative=[199,67,82], positive=[46,117,213], neutral=[224,227,231];
  const mix=(a,b,t)=>a.map((channel,i)=>channel+(b[i]-channel)*t);
  const shades=color=>Array.from({length:lightSteps+1},(_,i)=>{
    const light=.62+.42*i/lightSteps;
    return 'rgb('+color.map(channel=>Math.min(255,Math.round(channel*light))).join(',')+')';
  });
  const orbitalColors=[shades([39,143,211]),shades([205,68,107])];
  const surfaceColors=shades([146,183,181]), missingColors=shades([147,151,160]);
  const espColors=Array.from({length:2*rangeSteps+1},(_,i)=>{
    const value=i/rangeSteps-1;
    return shades(mix(neutral,value<0?negative:positive,Math.abs(value)));
  });
  const components=['x','y','z'];

  function prepare(mesh) {
    const groups=[mesh.positive,mesh.negative].map(triangles=>({triangles,projected:new Float64Array(triangles.length)}));
    const faces=[];
    for (const [sign,group] of groups.entries()) {
      const {triangles}=group;
      for (let index=0;index<triangles.length;index+=9) {
        const ux=triangles[index+3]-triangles[index], uy=triangles[index+4]-triangles[index+1], uz=triangles[index+5]-triangles[index+2];
        const vx=triangles[index+6]-triangles[index], vy=triangles[index+7]-triangles[index+1], vz=triangles[index+8]-triangles[index+2];
        const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx,length=Math.hypot(x,y,z);
        if (!length) continue;
        const potential=mesh.potential?.[index/9];
        let palette=mesh.mode?surfaceColors:orbitalColors[sign];
        if (mesh.potential) {
          const colorIndex=rangeSteps+Math.round((potential/(mesh.potentialRange||1))*rangeSteps);
          palette=Number.isFinite(potential)?espColors[Math.max(0,Math.min(2*rangeSteps,colorIndex))]:missingColors;
        }
        faces.push({group,index,x:x/length,y:y/length,z:z/length,palette,depth:0,color:''});
      }
    }
    const prepared={groups,faces,visible:[]};
    cache.set(mesh,prepared);
    return prepared;
  }

  function draw(mesh,renderer,center,scale,width,height,opacity) {
    if (opacity<=0) return;
    const ctx=renderer.ctx;
    const perspective=renderer.state.viewSettings.projection==='perspective';
    const cameraDistance=renderer.cameraDistance;
    const clip=perspective?cameraDistance*.98:Infinity;
    const ox=width/2+renderer.panX,oy=height/2+renderer.panY;
    const [right,up,forward]=components.map(axis=>renderer.rotate({x:0,y:0,z:0,[axis]:1}));
    const {groups,faces,visible}=cache.get(mesh)||prepare(mesh);

    // Reuse Cartesian normals and buffers, transforming vertices with one camera basis per draw.
    for (const {triangles,projected} of groups) for (let i=0;i<triangles.length;i+=3) {
      const x=triangles[i]-center.x,y=triangles[i+1]-center.y,z=triangles[i+2]-center.z;
      const depth=x*right.z+y*up.z+z*forward.z;
      const factor=perspective?renderer.perspectiveFactor(depth):1;
      projected[i]=ox+(x*right.x+y*up.x+z*forward.x)*scale*factor;
      projected[i+1]=oy-(x*right.y+y*up.y+z*forward.y)*scale*factor;
      projected[i+2]=depth;
    }
    visible.length=0;
    for (const face of faces) {
      const {group,index:i,x,y,z,palette}=face;
      const p=group.projected;
      if (Math.max(p[i+2],p[i+5],p[i+8])>=clip || Math.max(p[i],p[i+3],p[i+6])<0 ||
          Math.min(p[i],p[i+3],p[i+6])>width || Math.max(p[i+1],p[i+4],p[i+7])<0 ||
          Math.min(p[i+1],p[i+4],p[i+7])>height) continue;
      const nx=x*right.x+y*up.x+z*forward.x,ny=x*right.y+y*up.y+z*forward.y,nz=x*right.z+y*up.z+z*forward.z;
      const dz=p[i+2];
      if (perspective) {
        const factor=scale*renderer.perspectiveFactor(dz);
        if (nx*(p[i]-ox)/factor+ny*(oy-p[i+1])/factor+nz*(dz-cameraDistance)>=0) continue;
      } else if (nz<=0) continue;
      const intensity=Math.max(0,Math.min(1,-.25*nx+.4*ny+.88*nz));
      face.depth=(dz+p[i+5]+p[i+8])/3;
      face.color=palette[Math.round(intensity*lightSteps)];
      visible.push(face);
    }
    visible.sort((a,b)=>a.depth-b.depth);
    ctx.save();
    ctx.globalAlpha=opacity;
    for (const {group,index:i,color} of visible) {
      const p=group.projected;
      ctx.beginPath();
      ctx.moveTo(p[i],p[i+1]);
      ctx.lineTo(p[i+3],p[i+4]);
      ctx.lineTo(p[i+6],p[i+7]);
      ctx.closePath();
      ctx.fillStyle=color;
      ctx.fill();
    }
    ctx.restore();
  }
  MV.OrbitalRenderer={draw};
})(window);
