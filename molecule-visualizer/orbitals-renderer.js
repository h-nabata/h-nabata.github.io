/* Draw the outward faces of an orbital mesh behind the molecular representation. */
(function (global) {
  'use strict';
  const MV=global.MoleculeVisualizer;
  const lightColors=[[39,143,211],[205,68,107]];
  const shades=lightColors.map(color=>Array.from({length:16},(_,i)=>{
    const scale=.62+.42*i/15;
    return 'rgb('+color.map(channel=>Math.round(channel*scale)).join(',')+')';
  }));

  function draw(mesh,renderer,center,scale,width,height,opacity) {
    if (opacity<=0) return;
    const ctx=renderer.ctx;
    const perspective=renderer.state.viewSettings.projection==='perspective';
    const cameraDistance=renderer.cameraDistance;
    const ox=width/2+renderer.panX,oy=height/2+renderer.panY;
    const faces=[];
    function project(x,y,z) {
      const point=renderer.rotate({x:x-center.x,y:y-center.y,z:z-center.z});
      const factor=renderer.perspectiveFactor(point.z);
      return {...point,sx:ox+point.x*scale*factor,sy:oy-point.y*scale*factor};
    }
    for (const [sign,triangles] of [mesh.positive,mesh.negative].entries()) {
      for (let i=0;i<triangles.length;i+=9) {
        const a=project(triangles[i],triangles[i+1],triangles[i+2]);
        const b=project(triangles[i+3],triangles[i+4],triangles[i+5]);
        const c=project(triangles[i+6],triangles[i+7],triangles[i+8]);
        if (perspective && Math.max(a.z,b.z,c.z)>=cameraDistance*.98) continue;
        if (Math.max(a.sx,b.sx,c.sx)<0 || Math.min(a.sx,b.sx,c.sx)>width ||
            Math.max(a.sy,b.sy,c.sy)<0 || Math.min(a.sy,b.sy,c.sy)>height) continue;
        const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
        const ex=c.x-a.x,ey=c.y-a.y,ez=c.z-a.z;
        const nx=dy*ez-dz*ey,ny=dz*ex-dx*ez,nz=dx*ey-dy*ex;
        const depth=(a.z+b.z+c.z)/3;
        if (perspective ? nx*a.x+ny*a.y+nz*(a.z-cameraDistance)>=0 : nz<=0) continue;
        const intensity=Math.max(0,Math.min(1,(-.25*nx+.4*ny+.88*nz)/Math.hypot(nx,ny,nz)));
        faces.push({a,b,c,depth,color:shades[sign][Math.round(intensity*15)]});
      }
    }
    faces.sort((a,b)=>a.depth-b.depth);
    ctx.save();
    ctx.globalAlpha=opacity;
    for (const {a,b,c,color} of faces) {
      ctx.beginPath();
      ctx.moveTo(a.sx,a.sy);
      ctx.lineTo(b.sx,b.sy);
      ctx.lineTo(c.sx,c.sy);
      ctx.closePath();
      ctx.fillStyle=color;
      ctx.fill();
    }
    ctx.restore();
  }
  MV.OrbitalRenderer={draw};
})(window);
