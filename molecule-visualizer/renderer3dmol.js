(function (global) {
  "use strict";

  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};

  const ELEMENT_COLORS = {
    H: "#f7f7f7", C: "#2f3437", N: "#3155d4", O: "#d82424", F: "#49b35d",
    P: "#e88a1a", S: "#d8b11e", Cl: "#2ca24f", Br: "#8b3b21", I: "#6f3d91",
    B: "#d28b6c", Si: "#c5a56a", Li: "#8f6fd6", Na: "#7b5bd6", K: "#6f43c8",
    Mg: "#58a65c", Al: "#9aa0a6", Ca: "#4fa66b", Fe: "#c26b33", Cu: "#bb6a38", Zn: "#8796a8"
  };

  const ELEMENT_RADII = {
    H: 0.28, C: 0.38, N: 0.37, O: 0.36, F: 0.34, P: 0.44, S: 0.44,
    Cl: 0.45, Br: 0.48, I: 0.52
  };

  function opacity(value) {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  }

  function drawsAtomSpheres(style) {
    return style !== "stick" && style !== "wire";
  }

  function Renderer3DMol(containerId, {isolated=false}={}) {
    // A read-only canvas in a dialog has no connection to the editor overlays.
    this.isolated = isolated;
    if (isolated) this.previewOnly = true;
    this.containerId = containerId;
    this.container = null;
    this.canvas = null;
    this.ctx = null;
    this.state = null;
    this.projectedAtoms = [];
    this.projectedBonds = [];
    this.onAtomClick = null;
    this.onBondClick = null;
    this.onAtomDragStart = null;
    this.onAtomsDrag = null;
    this.onDragEnd = null;
    this.onBoxSelect = null;
    this.mode = "select";
    this.setViewAngles(-0.45, 0.65);
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.currentScale = 80;
    this.pointer = null;
    this.buriedVolumeTips = [];
    this.selectionBox = null;
    this.keyboardActive = false;
    this.pointerInside = false;
    this.cameraCenter = null; this.cameraSpan = null;
    this.drawRequest = null;
    this.drawCount = 0;
  }

  Renderer3DMol.prototype.ensureViewer = function () {
    if (this.canvas) return;
    this.container = document.getElementById(this.containerId);
    if (!this.container) throw new Error("Viewer container not found.");
    this.container.innerHTML = "";
    this.canvas = document.createElement("canvas");
    this.canvas.className = "mv-canvas";
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", "Molecule editor canvas");
    this.canvas.setAttribute("role", "application");
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.installCanvasEvents();
    if (global.ResizeObserver) new ResizeObserver(() => { this.resize(); this.requestDraw(); }).observe(this.container);
    this.resize();
  };

  Renderer3DMol.prototype.setInteractionMode = function (mode) {
    this.mode = mode || "select";
  };

  Renderer3DMol.prototype.resize = function () {
    if (!this.canvas || !this.container) return;
    const rect=this.container.getBoundingClientRect(),dpr=global.devicePixelRatio||1;
    const w=Math.max(1,Math.floor(rect.width*dpr)),h=Math.max(1,Math.floor(rect.height*dpr));
    // Setting either backing dimension clears the bitmap and every context state.
    if(this.canvas.width!==w||this.canvas.height!==h||this.pixelRatio!==dpr){
      this.canvas.width=w;this.canvas.height=h;this.pixelRatio=dpr;
      this.ctx.setTransform(dpr,0,0,dpr,0,0);
    }
    if (this.container === this.canvas) return; // A supplied canvas is sized by CSS.
    const width=rect.width+'px',height=rect.height+'px';
    if(this.canvas.style.width!==width)this.canvas.style.width=width;
    if(this.canvas.style.height!==height)this.canvas.style.height=height;
  };

  Renderer3DMol.prototype.requestDraw = function () {
    if(!global.requestAnimationFrame){this.draw();return;}
    if(this.drawRequest!==null)return;
    this.drawRequest=global.requestAnimationFrame(()=>{this.drawRequest=null;this.draw();});
  };

  Renderer3DMol.prototype.renderState = function (state, preserveCamera, deferred=false) {
    this.ensureViewer();
    this.state = state;
    if (!preserveCamera || !this.cameraCenter) this.fit(false);
    this.resize();
    if(deferred)this.requestDraw();else this.draw();
    this.onStateRendered?.();
  };

  Renderer3DMol.prototype.updateSelection = function (state) {
    this.state = state;
    // Pointer events can arrive several times per display frame. Keep all
    // coordinate edits, then paint and measure just the latest geometry.
    if (this.pointer?.historyStarted && global.requestAnimationFrame) {
      this.measureOnDraw = true;
      this.requestDraw();
      return;
    }
    this.draw();
    MV.MeasurementUI?.sync();
  };

  Renderer3DMol.prototype.render = function () {
    this.draw();
  };

  Renderer3DMol.prototype.focusCanvas = function () {
    if (!this.canvas) return;
    this.keyboardActive = true;
    try {
      this.canvas.focus({ preventScroll: true });
    } catch (error) {
      this.canvas.focus();
    }
  };

  Renderer3DMol.prototype.hasKeyboardFocus = function () {
    if (!this.canvas) return false;
    return document.activeElement === this.canvas || this.keyboardActive;
  };

  Renderer3DMol.prototype.center = function () {
    const atoms = this.state && this.state.atoms ? this.state.atoms : [];
    if (atoms.length === 0) return (!this.isolated && MV.OrbitalsUI?.center(this.state)) || { x: 0, y: 0, z: 0 };
    return atoms.reduce((acc, atom) => ({
      x: acc.x + atom.x / atoms.length,
      y: acc.y + atom.y / atoms.length,
      z: acc.z + atom.z / atoms.length
    }), { x: 0, y: 0, z: 0 });
  };

  // Unit quaternion [w,x,y,z], mapping world coordinates to the camera frame.
  function multiplyQuaternion(a,b){
    return [a[0]*b[0]-a[1]*b[1]-a[2]*b[2]-a[3]*b[3],
      a[0]*b[1]+a[1]*b[0]+a[2]*b[3]-a[3]*b[2],
      a[0]*b[2]-a[1]*b[3]+a[2]*b[0]+a[3]*b[1],
      a[0]*b[3]+a[1]*b[2]-a[2]*b[1]+a[3]*b[0]];
  }
  function applyQuaternion(q,p){
    const tx=2*(q[2]*p.z-q[3]*p.y),ty=2*(q[3]*p.x-q[1]*p.z),tz=2*(q[1]*p.y-q[2]*p.x);
    return {x:p.x+q[0]*tx+q[2]*tz-q[3]*ty,y:p.y+q[0]*ty+q[3]*tx-q[1]*tz,z:p.z+q[0]*tz+q[1]*ty-q[2]*tx};
  }
  Renderer3DMol.prototype.setViewAngles=function(x,y){
    this.orientation=multiplyQuaternion([Math.cos(x/2),Math.sin(x/2),0,0],[Math.cos(y/2),0,Math.sin(y/2),0]);
  };
  Renderer3DMol.prototype.rotate=function(p){return applyQuaternion(this.orientation,p);};
  Renderer3DMol.prototype.rotateTrackball=function(x0,y0,x1,y1){
    // Use a screen-space axis perpendicular to the drag, independent of cursor
    // position, pan and zoom. Pre-multiplication keeps it in the camera frame:
    // no world-up constraint, poles or automatic edge roll (Shift is explicit).
    const v=[(y1-y0)*.008,(x1-x0)*.008,0],angle=Math.hypot(...v);if(angle<1e-14)return;
    const k=Math.sin(angle/2)/angle;
    let q=multiplyQuaternion([Math.cos(angle/2),v[0]*k,v[1]*k,v[2]*k],this.orientation);
    const norm=Math.hypot(...q);this.orientation=q.map(v=>v/norm);
  };

  Renderer3DMol.prototype.rollCamera = function(angle){
    const q=multiplyQuaternion([Math.cos(angle/2),0,0,Math.sin(angle/2)],this.orientation);
    const n=Math.hypot(...q);this.orientation=q.map(v=>v/n);
  };
  Renderer3DMol.prototype.perspectiveFactor = function(z){
    if(this.state?.viewSettings.projection!=="perspective")return 1;
    return this.cameraDistance/Math.max(this.cameraDistance*.02,this.cameraDistance-z);
  };

  function placePoint(renderer,point,scale,width,height){
    const factor=renderer.perspectiveFactor(point.z);
    point.x=width/2+renderer.panX+point.viewX*scale*factor;
    point.y=height/2+renderer.panY-point.viewY*scale*factor;
    point.radius=renderer.atomRadius(point.atom.element,scale*factor);
    return point;
  }

  Renderer3DMol.prototype.project = function (atom, center, scale, width, height) {
    const rotated = this.rotate({
      x: atom.x - center.x,
      y: atom.y - center.y,
      z: atom.z - center.z
    });
    return placePoint(this,{
      atom,viewX:rotated.x,viewY:rotated.y,z:rotated.z,
      visible:this.state?.viewSettings.projection!=="perspective" || rotated.z<this.cameraDistance*.98,
    },scale,width,height);
  };

  function geometryMatches(cache,atoms,bonds,cellKey){
    if(!cache||cache.cellKey!==cellKey||cache.atoms.length!==atoms.length||cache.bonds.length!==bonds.length)return false;
    for(let i=0;i<atoms.length;i++){
      const atom=atoms[i],old=cache.atoms[i];
      if(atom.id!==old.id||atom.element!==old.element||atom.x!==old.x||atom.y!==old.y||atom.z!==old.z)return false;
    }
    for(let i=0;i<bonds.length;i++){
      const bond=bonds[i],old=cache.bonds[i];
      if(bond.id!==old.id||bond.atom1!==old.atom1||bond.atom2!==old.atom2||bond.type!==old.type)return false;
    }
    return true;
  }

  function periodicBondOffsets(atoms,bonds,cell){
    const byId=new Map(atoms.map(atom=>[atom.id,atom]));
    const mic=MV.Periodic.prepareMinimumImage(cell);
    return bonds.map(bond=>{
      const a=byId.get(bond.atom1),b=byId.get(bond.atom2);
      if(!a||!b)return [];
      const delta=[b.x-a.x,b.y-a.y,b.z-a.z];
      return MV.Bonding.imageShifts(mic,delta,bond,a,b)
        .map(shift=>shift.some(Boolean)?MV.Periodic.cartesian(shift,cell):null);
    });
  }

  function projectGeometry(renderer,atoms,bonds,offsets,center,scale,width,height) {
    const projectedAtoms=[], projectedBonds=[], atomById=new Map();
    for(let i=0;i<atoms.length;i++){
      const point=renderer.project(atoms[i],center,scale,width,height);
      if(!point.visible)continue;
      point.index=i+1;
      projectedAtoms.push(point);
      atomById.set(atoms[i].id,point);
    }
    for(let i=0;i<bonds.length;i++){
      const bond=bonds[i],a=atomById.get(bond.atom1),b=atomById.get(bond.atom2);
      if(!a||!b)continue;
      if(!offsets){
        projectedBonds.push({bond,a,b,index:i});
        continue;
      }
      for(const offset of offsets[i]){
        if(!offset){
          projectedBonds.push({bond,a,b,index:i});
          continue;
        }
        const translate=(atom,sign)=>renderer.project({
          x:atom.x+sign*offset[0],y:atom.y+sign*offset[1],z:atom.z+sign*offset[2]
        },center,scale,width,height);
        const imageB=translate(b.atom,1),imageA=translate(a.atom,-1);
        if(imageB.visible)projectedBonds.push({bond,a,b:imageB,index:i});
        if(imageA.visible)projectedBonds.push({bond,a:imageA,b,index:i});
      }
    }
    renderer.projectedAtoms=projectedAtoms;
    renderer.projectedBonds=projectedBonds;
    return atomById;
  }

  Renderer3DMol.prototype.draw = function () {
    if(this.drawRequest!==null){global.cancelAnimationFrame?.(this.drawRequest);this.drawRequest=null;}
    if (!this.ctx || !this.state) return;
    this.drawCount++;
    if(this.measureOnDraw){
      this.measureOnDraw=false;
      MV.MeasurementUI?.sync();
    }
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    this.ctx.fillStyle = "#f9fbfc";
    this.ctx.fillRect(0, 0, width, height);

    const center = this.cameraCenter || this.center();
    const span = this.cameraSpan || this.estimateSpan(center);
    const scale = Math.min(width, height) / Math.max(4.2, span * 1.15) * this.zoom;
    this.currentScale = scale;
    // Maintain scale at the target plane while changing perspective strength.
    const fov=Math.max(10,Math.min(90,Number(this.state.viewSettings.fov)||45));
    this.cameraDistance=height/Math.max(1,Math.min(width,height))*Math.max(4.2,span*1.15)/(2*Math.tan(fov*Math.PI/360));
    const atoms = this.state.atoms || [];
    const volume=this.isolated ? null : MV.OrbitalsUI?.getMesh(this.state);
    if (atoms.length === 0) {
      this.buriedVolumeTips = [];
      this.projectedAtoms = []; this.projectedBonds = [];this.geometryCache=null;this.cartoonBackbone=null;
      if(volume)MV.OrbitalsUI.draw(this,center,scale,width,height,volume);
      else this.drawEmpty(width, height);
      if(this.state?.viewSettings.showAxes)this.drawAxes(center,scale,width,height);
      return;
    }
    const cell=this.state.metadata.cell;
    const cellKey=JSON.stringify(cell||null);
    const depthKey=[center.x,center.y,center.z,this.cameraDistance,this.state.viewSettings.projection,...this.orientation].join('|');
    const screenKey=[width,height,scale,this.panX,this.panY,this.state.viewSettings.style].join('|');
    let cache=this.geometryCache;
    const bonds=this.state.bonds||[];
    const isSameGeometry=geometryMatches(cache,atoms,bonds,cellKey);
    if(!isSameGeometry||cache.depthKey!==depthKey){
      // Which lattice copies carry a bond depends on the structure, not on the camera.
      const offsets=cell?(isSameGeometry?cache.offsets:periodicBondOffsets(atoms,bonds,cell)):null;
      const atomById=projectGeometry(this,atoms,bonds,offsets,center,scale,width,height);
      cache=this.geometryCache={depthKey,screenKey,cellKey,offsets,
        atoms:isSameGeometry?cache.atoms:atoms.map(a=>({id:a.id,element:a.element,x:a.x,y:a.y,z:a.z})),
        bonds:isSameGeometry?cache.bonds:bonds.map(b=>({id:b.id,atom1:b.atom1,atom2:b.atom2,type:b.type})),atomById,
        sortedAtoms:this.projectedAtoms.slice().sort((a,b)=>a.z-b.z),sortedBonds:this.projectedBonds.slice().sort((a,b)=>(a.a.z+a.b.z)-(b.a.z+b.b.z))};
      this.projectionBuilds=(this.projectionBuilds||0)+1;
    }else{
      // geometryMatches checked file order too. Refresh edited attributes by
      // index even for clipped atoms or multiple images of a periodic bond.
      for(const pa of this.projectedAtoms)pa.atom=atoms[pa.index-1];
      for(const pb of this.projectedBonds)pb.bond=bonds[pb.index];
      if(cache.screenKey!==screenKey){
        // Pan, zoom and sphere style leave depth order and clipping unchanged.
        // Always start with camera-space coordinates to avoid numerical drift.
        for(const pa of this.projectedAtoms)placePoint(this,pa,scale,width,height);
        if(cache.offsets)for(const {a,b} of this.projectedBonds){
          if(!a.index)placePoint(this,a,scale,width,height);
          if(!b.index)placePoint(this,b,scale,width,height);
        }
        cache.screenKey=screenKey;
      }
    }
    const atomById=cache.atomById;
    const {style, atomOpacity, bondOpacity}=this.state.viewSettings;
    const sphereOpacity=drawsAtomSpheres(style)?opacity(atomOpacity):0;
    if(cell)this.drawCell(center,scale,width,height);
    const cartoonMode = this.state.viewSettings.cartoonMode || 'overlay';
    const cartoon = cartoonMode !== 'off' ? MV.Cartoon?.prepare(atoms) : null;
    const backbone = cartoonMode === 'backbone' ? cartoon?.backboneIds : null;
    this.cartoonBackbone = backbone;
    if(volume&&!volume.mode)MV.OrbitalsUI.draw(this,center,scale,width,height,volume);
    if(style!=='vdw' && (opacity(bondOpacity)>0 || this.state.selectedBondIds?.size)){
      const alpha=opacity(bondOpacity);
      this.ctx.save();
      this.ctx.lineCap='round';
      const stroke={width:style==='wire'?1.4:Math.max(2,Math.min(10,this.currentScale*.09))};
      for(const item of cache.sortedBonds){
        // Leave space for triple bonds (5px offset), round caps and antialiasing.
        // Never discard a bond crossing the viewport with both ends outside it.
        const {a,b}=item;
        if((a.x < -12 && b.x < -12)||(a.x > width+12 && b.x > width+12)||
           (a.y < -12 && b.y < -12)||(a.y > height+12 && b.y > height+12))continue;
        const {id,atom1,atom2}=item.bond;
        if(backbone?.has(atom1)&&backbone.has(atom2)&&!this.state.selectedBondIds?.has(id))continue;
        this.drawBond(item,alpha,stroke);
      }
      this.ctx.restore();
    }
    this.afirMemberships=new Map();
    const fragments=this.state.metadata.afir?.fragments;
    if(this.state.viewSettings.afirOverlay&&Array.isArray(fragments))for(const [i,fragment] of fragments.entries()){
      for(const id of new Set(Array.isArray(fragment?.atomIds)?fragment.atomIds:[])){if(!this.afirMemberships.has(id))this.afirMemberships.set(id,[]);this.afirMemberships.get(id).push(i);}
    }
    if(sphereOpacity || this.state.selectedAtomIds.size || this.afirMemberships.size){
      for(const pa of cache.sortedAtoms){
        // Keep offscreen projections for picking, labels, measurements and
        // other overlays. Only skip painting fully clipped spheres and rings.
        const padding=pa.radius+10+(this.afirMemberships.get(pa.atom.id)?.length||0)*3;
        if(pa.x < -padding || pa.x > width+padding || pa.y < -padding || pa.y > height+padding)continue;
        this.drawAtom(pa,backbone?.has(pa.atom.id)?0:sphereOpacity);
      }
    }
    if(cartoon)MV.Cartoon.draw(this,cartoon,center,scale,width,height,cartoonMode);
    if(volume?.mode)MV.OrbitalsUI.draw(this,center,scale,width,height,volume);
    this.drawAtomLabels(cache.sortedAtoms,sphereOpacity>0,backbone);

    if (this.isolated) return;
    MV.OptimizationUI?.draw(this,atomById,center,scale,width,height);
    this.drawVibrationVectors(center,scale,width,height);
    this.drawAnalysisOverlay(center,scale,width,height);
    this.drawBuriedVolume(center,scale,width,height);
    MV.PolarizabilityUI?.draw(this,center,scale,width,height);

    const selected=MV.Measurements ? [] : [...this.state.selectedAtomIds].map(id=>atomById.get(id)).filter(Boolean);
    if(MV.Measurements)this.drawMeasurements(center,scale,width,height);
    else if(selected.length>=2&&selected.length<=4){
      const ctx=this.ctx;ctx.save();ctx.strokeStyle='#087e85';ctx.lineWidth=1.5;ctx.setLineDash([3,4]);ctx.beginPath();selected.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();ctx.setLineDash([]);
      try{const atoms=selected.map(p=>p.atom),text=atoms.length===2?MV.Geometry.distance(...atoms).toFixed(3)+' Å':atoms.length===3?MV.Geometry.angle(...atoms).toFixed(2)+'°':MV.Geometry.dihedral(...atoms).toFixed(2)+'°';ctx.fillStyle='#075c64';ctx.font='bold 13px sans-serif';ctx.textAlign='left';ctx.fillText(text,16,25);}catch(e){}ctx.restore();
    }
    if(this.state.viewSettings.showAxes)this.drawAxes(center,scale,width,height);
    if (this.selectionBox) this.drawSelectionBox();
  };

  const buriedVolumeAxisColors=['#a43e41','#177863','#315ca5'];

  Renderer3DMol.prototype.drawBuriedVolume=function(center,scale,width,height){
    this.buriedVolumeTips=[];
    const overlay=MV.BuriedVolumeUI?.overlayFor(this.state);
    if(!overlay){
      if(this.canvas?.style?.cursor==='grab')this.canvas.style.cursor='';
      return;
    }
    const {origin,axes,radius,region}=overlay;
    const project=offset=>{
      const [x,y,z]=origin.map((value,i)=>value+offset[i]);
      return this.project({x,y,z},center,scale,width,height);
    };
    const pivot=project([0,0,0]);
    if(!pivot.visible)return;
    const ctx=this.ctx;
    ctx.save();
    for(let axis=0;axis<3;axis++){
      const u=axes[(axis+1)%3],v=axes[(axis+2)%3];
      const boundary=MV.BuriedVolume.regions[region].includes(axis);
      ctx.beginPath();
      ctx.strokeStyle=boundary?buriedVolumeAxisColors[axis]:'#536c7e';
      ctx.globalAlpha=boundary?.74:.27;
      ctx.lineWidth=boundary?1.6:1;
      ctx.setLineDash(boundary?[]:[3,4]);
      let continuing=false;
      for(let step=0;step<=48;step++){
        const angle=step*Math.PI/24;
        const p=project(u.map((value,i)=>radius*(value*Math.cos(angle)+v[i]*Math.sin(angle))));
        if(p.visible){if(continuing)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);}
        continuing=p.visible;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha=.93;
    ctx.font='600 12px system-ui, sans-serif';
    ctx.textAlign='left';
    for(let axis=0;axis<3;axis++){
      const tip=project(axes[axis].map(x=>x*radius));
      if(!tip.visible||Math.hypot(tip.x-pivot.x,tip.y-pivot.y)<3)continue;
      ctx.strokeStyle=ctx.fillStyle=buriedVolumeAxisColors[axis];
      ctx.lineWidth=2;
      ctx.beginPath();ctx.moveTo(pivot.x,pivot.y);ctx.lineTo(tip.x,tip.y);ctx.stroke();
      ctx.beginPath();ctx.arc(tip.x,tip.y,4,0,Math.PI*2);ctx.fill();
      ctx.fillText(['X′','Y′','Z′'][axis],tip.x+6,tip.y-3);
      this.buriedVolumeTips.push({x:tip.x,y:tip.y,z:tip.z,axis});
    }
    ctx.restore();
  };

  Renderer3DMol.prototype.pickBuriedVolumeTip=function(x,y){
    // Hidden/inactive guides should not hit-test during a deferred redraw.
    if(this.isolated || !MV.BuriedVolumeUI?.overlayFor(this.state))return null;
    let closest=null, d=12;
    for(const tip of this.buriedVolumeTips){
      const distance=Math.hypot(x-tip.x,y-tip.y);
      if(distance<d||(closest&&distance===d&&tip.z>closest.z)){d=distance;closest=tip;}
    }
    return closest;
  };

  Renderer3DMol.prototype.drawVibrationVectors=function(center,scale,width,height){
    this.projectedModeArrows=[];
    if(!this.vibrationVectors)return;
    const ctx=this.ctx;ctx.save();ctx.strokeStyle=this.vibrationVectors.color;ctx.fillStyle=this.vibrationVectors.color;ctx.lineWidth=2.5;
    this.state.atoms.forEach((atom,i)=>{
      const v=this.vibrationVectors.vectors[i];if(!v)return;
      const a=this.project(atom,center,scale,width,height),b=this.project({x:atom.x+v[0],y:atom.y+v[1],z:atom.z+v[2]},center,scale,width,height);
      if(!a.visible||!b.visible||Math.hypot(b.x-a.x,b.y-a.y)<.5)return;
      this.projectedModeArrows.push({a,b,index:i});
      const angle=Math.atan2(b.y-a.y,b.x-a.x),head=Math.min(9,Math.hypot(b.x-a.x,b.y-a.y)*.45);
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
      ctx.beginPath();ctx.moveTo(b.x,b.y);ctx.lineTo(b.x-head*Math.cos(angle-.5),b.y-head*Math.sin(angle-.5));ctx.lineTo(b.x-head*Math.cos(angle+.5),b.y-head*Math.sin(angle+.5));ctx.closePath();ctx.fill();
    });ctx.restore();
  };

  Renderer3DMol.prototype.drawAnalysisOverlay=function(center,scale,width,height){
    const overlay=this.analysisOverlay,forces=this.forceVectors,ctx=this.ctx;
    if(overlay&&overlay.base===this.state){
      const points=overlay.atoms.map(a=>this.project(a,center,scale,width,height)),byId=new Map(points.map(p=>[p.atom.id,p]));
      ctx.save();ctx.strokeStyle=overlay.color||'#a448a7';ctx.fillStyle=overlay.color||'#a448a7';ctx.globalAlpha=.58;ctx.lineWidth=2;
      for(const bond of overlay.bonds||[]){const a=byId.get(bond.atom1),b=byId.get(bond.atom2);if(!a?.visible||!b?.visible)continue;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();}
      for(const p of points){if(!p.visible)continue;ctx.beginPath();ctx.arc(p.x,p.y,Math.max(4,p.radius*.8),0,2*Math.PI);ctx.stroke();}
      ctx.restore();
    }
    this.projectedForceArrows=[];
    if(!forces||forces.base!==this.state)return;
    ctx.save();ctx.strokeStyle=forces.color||'#b45420';ctx.fillStyle=forces.color||'#b45420';ctx.lineWidth=2.5;
    this.state.atoms.forEach((atom,i)=>{
      const v=forces.vectors[i];if(!v||v.some(x=>!Number.isFinite(x)))return;
      const a=this.project(atom,center,scale,width,height),b=this.project({x:atom.x+v[0]*forces.scale,y:atom.y+v[1]*forces.scale,z:atom.z+v[2]*forces.scale},center,scale,width,height);
      if(!a.visible||!b.visible||Math.hypot(b.x-a.x,b.y-a.y)<.5)return;
      this.projectedForceArrows.push({a,b,index:i});const angle=Math.atan2(b.y-a.y,b.x-a.x),head=Math.min(9,Math.hypot(b.x-a.x,b.y-a.y)*.45);
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();ctx.beginPath();ctx.moveTo(b.x,b.y);ctx.lineTo(b.x-head*Math.cos(angle-.5),b.y-head*Math.sin(angle-.5));ctx.lineTo(b.x-head*Math.cos(angle+.5),b.y-head*Math.sin(angle+.5));ctx.closePath();ctx.fill();
    });ctx.restore();
  };

  Renderer3DMol.prototype.drawMeasurements=function(center,scale,width,height){
    const ctx=this.ctx,palette=['#087e85','#b45420','#6a46a3','#2766a1','#a53f68','#477334'],placed=[];
    this.measurementAnnotations=[];
    const project=p=>this.project(p,center,scale,width,height);
    for(const [index,entry] of MV.Measurements.visible(this.state).entries()){
      const {item,result,pinned}=entry;if(!result.ok)continue;
      const color=pinned?palette[index%palette.length]:'#075c64',anchor=project(result.anchor);if(!anchor.visible)continue;
      ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=pinned?1.7:1.2;
      for(const polygon of result.polygons){const ps=polygon.map(project);if(ps.some(p=>!p.visible))continue;ctx.globalAlpha=.08;ctx.beginPath();ps.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();ctx.globalAlpha=.5;ctx.stroke();ctx.globalAlpha=1;}
      ctx.setLineDash([4,3]);for(const segment of result.segments){const [a,b]=segment.map(project);if(!a.visible||!b.visible)continue;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();}ctx.setLineDash([]);
      const text=(pinned?item.id+' · ':'')+result.value.toFixed(result.unit==='Å'?4:3)+' '+result.unit;
      ctx.font='bold 12px sans-serif';ctx.textAlign='left';const w=ctx.measureText(text).width+12,h=23;
      let x=Math.max(4,Math.min(width-w-4,anchor.x+9)),y=Math.max(4,Math.min(height-h-32,anchor.y-28));
      for(let attempt=0;attempt<20&&placed.some(r=>x<r.x+r.w+3&&x+w>r.x-3&&y<r.y+r.h+3&&y+h>r.y-3);attempt++){y+=h+3;if(y>height-h-30){y=4;x=Math.max(4,x-w-8);}}
      ctx.globalAlpha=.92;ctx.fillStyle='#ffffff';ctx.fillRect(x,y,w,h);ctx.globalAlpha=1;ctx.strokeStyle=color;ctx.strokeRect(x,y,w,h);ctx.fillStyle=color;ctx.fillText(text,x+6,y+16);
      if(Math.hypot(x+w/2-anchor.x,y+h/2-anchor.y)>40){ctx.globalAlpha=.5;ctx.beginPath();ctx.moveTo(anchor.x,anchor.y);ctx.lineTo(x+w/2,y+h/2);ctx.stroke();}
      ctx.restore();placed.push({x,y,w,h});this.measurementAnnotations.push({id:item.id,value:result.value,anchor:{x:anchor.x,y:anchor.y},label:{x,y},pinned});
    }
  };

  // World-space axes share the same projection and origin as atoms and cell.
  Renderer3DMol.prototype.drawAxes=function(center,scale,width,height){
    const ctx=this.ctx,origin=this.project({x:0,y:0,z:0},center,scale,width,height);
    const len=Math.max(1,Math.min(5,(this.cameraSpan||4)*.25));
    this.projectedAxes={origin,length:len,endpoints:[]};
    if(!origin.visible)return;
    ctx.save();ctx.lineWidth=2;ctx.font='bold 13px sans-serif';ctx.textAlign='left';
    for(const [label,color,v] of [['X','#c63c3c',[len,0,0]],['Y','#25834c',[0,len,0]],['Z','#3569c8',[0,0,len]]]){
      const p=this.project({x:v[0],y:v[1],z:v[2]},center,scale,width,height);this.projectedAxes.endpoints.push(p);
      if(!p.visible)continue;
      ctx.strokeStyle=color;ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(origin.x,origin.y);ctx.lineTo(p.x,p.y);ctx.stroke();
      const angle=Math.atan2(p.y-origin.y,p.x-origin.x);ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x-8*Math.cos(angle-.4),p.y-8*Math.sin(angle-.4));ctx.lineTo(p.x-8*Math.cos(angle+.4),p.y-8*Math.sin(angle+.4));ctx.closePath();ctx.fill();ctx.fillText(label,p.x+6,p.y-6);
    }
    ctx.fillStyle='#60747c';ctx.fillText('O',origin.x+5,origin.y+14);ctx.restore();
  };

  Renderer3DMol.prototype.drawEmpty = function (width, height) {
    this.ctx.fillStyle = "#6b7280";
    this.ctx.font = "14px Arial, sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText("ファイルを開く・座標を貼り付ける・下のサンプルから始める", width / 2, height / 2);
  };

  Renderer3DMol.prototype.estimateSpan = function (center) {
    let max = 1;
    (this.state.atoms || []).forEach(atom => {
      const dx = atom.x - center.x;
      const dy = atom.y - center.y;
      const dz = atom.z - center.z;
      max = Math.max(max, Math.sqrt(dx * dx + dy * dy + dz * dz));
    });
    if(this.state.metadata.cell)this.cellCorners().forEach(p=>{max=Math.max(max,Math.hypot(p.x-center.x,p.y-center.y,p.z-center.z));});
    return this.isolated ? max * 2 : Math.max(max * 2, MV.OrbitalsUI?.extent(this.state,center) || 0);
  };

  Renderer3DMol.prototype.cellCorners = function(){
    return Array.from({length:8},(_,i)=>{const p=MV.Periodic.cartesian([i&1,(i>>1)&1,(i>>2)&1],this.state.metadata.cell);return {x:p[0],y:p[1],z:p[2]};});
  };
  Renderer3DMol.prototype.drawCell = function(center,scale,width,height){
    const corners=this.cellCorners().map(p=>this.project(p,center,scale,width,height)),ctx=this.ctx;ctx.save();ctx.lineWidth=1;ctx.strokeStyle='#8babb8';ctx.setLineDash([5,3]);
    corners.forEach((p,i)=>{[1,2,4].forEach(bit=>{if(i&bit)return;const q=corners[i|bit];if(!p.visible||!q.visible)return;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();});});
    ctx.setLineDash([]);['a','b','c'].forEach((label,i)=>{const p=corners[0],q=corners[1<<i];if(!p.visible||!q.visible)return;ctx.strokeStyle=['#d35c59','#48a775','#527bce'][i];ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();ctx.fillStyle=ctx.strokeStyle;ctx.font='bold 13px sans-serif';ctx.fillText(label,q.x+5,q.y-5);});ctx.restore();
  };

  const doubleOffsets=[-3.5,3.5],tripleOffsets=[-5,0,5];
  Renderer3DMol.prototype.drawBond = function (item, alpha, stroke) {
    const selected = this.state.selectedBondIds && this.state.selectedBondIds.has(item.bond.id);
    if (!selected && alpha === 0) return;
    const order = item.bond.order === 4 ? 2 : Math.max(1, Math.min(3, Number(item.bond.order) || 1));
    const ctx = this.ctx;
    const baseAlpha = item.bond.source === "inferred" ? 0.72 : 0.95;
    const opacity = baseAlpha * (selected ? 1 : alpha);
    const width = selected ? 5 : stroke.width;
    const dashed = item.bond.type !== "covalent";
    const color = selected ? "#07959c" : (dashed ? "#b08d58" : "#85969e");
    // Adjacent strokes often use identical settings. Keep them separate for
    // correct alpha compositing at crossings, but avoid resetting the context.
    if(stroke.alpha!==opacity)ctx.globalAlpha=stroke.alpha=opacity;
    if(stroke.lineWidth!==width)ctx.lineWidth=stroke.lineWidth=width;
    if(stroke.color!==color)ctx.strokeStyle=stroke.color=color;
    if(stroke.dashed!==dashed){ctx.setLineDash(dashed?[5,4]:[]);stroke.dashed=dashed;}
    if(order===1){
      ctx.beginPath();
      ctx.moveTo(item.a.x,item.a.y);
      ctx.lineTo(item.b.x,item.b.y);
      ctx.stroke();
      return;
    }
    const dx = item.b.x - item.a.x;
    const dy = item.b.y - item.a.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const offsets = order === 2 ? doubleOffsets : tripleOffsets;
    for(let i=0;i<offsets.length;i++){
      const offset=offsets[i];
      if(item.bond.order===4 && i===1 && !stroke.dashed){
        ctx.setLineDash([5,4]);
        stroke.dashed=true;
      }
      ctx.beginPath();
      ctx.moveTo(item.a.x + nx * offset, item.a.y + ny * offset);
      ctx.lineTo(item.b.x + nx * offset, item.b.y + ny * offset);
      ctx.stroke();
    }
  };

  Renderer3DMol.prototype.drawAtom = function (pa, sphereOpacity) {
    const selected = this.state.selectedAtomIds && this.state.selectedAtomIds.has(pa.atom.id);
    const ctx = this.ctx;
    if (selected) {
      ctx.beginPath();
      ctx.arc(pa.x, pa.y, pa.radius + 7, 0, Math.PI * 2);
      if (drawsAtomSpheres(this.state.viewSettings.style)) {
        ctx.fillStyle = "rgba(8, 156, 163, 0.18)";
        ctx.fill();
      }
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#07959c";
      ctx.stroke();
    }

    if (sphereOpacity === 1) this.drawAtomSphere(pa);
    else if (sphereOpacity > 0) {
      ctx.save();
      ctx.globalAlpha = sphereOpacity;
      this.drawAtomSphere(pa);
      ctx.restore();
    }

    if(this.state.viewSettings.afirOverlay && MV.AFIR){
      const memberships=this.afirMemberships?.get(pa.atom.id)||[];
      memberships.forEach((i,k)=>{ctx.beginPath();ctx.arc(pa.x,pa.y,pa.radius+4+3*k,0,2*Math.PI);ctx.lineWidth=2;ctx.strokeStyle=MV.AFIR.palette[i%MV.AFIR.palette.length];ctx.stroke();});
    }
  };

  function paintSphere(ctx,element,radius,x,y){
    const color = ELEMENT_COLORS[element] || "#9ca3af";
    const grad=ctx.createRadialGradient(x-radius*.35,y-radius*.45,radius*.1,x,y,radius);
    grad.addColorStop(0,'#ffffff');grad.addColorStop(.22,color);grad.addColorStop(1,'#111827');
    ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fillStyle=grad;ctx.fill();
    ctx.lineWidth=1.4;ctx.strokeStyle=element==='H'?'#9ca3af':'#111827';ctx.stroke();
  }

  Renderer3DMol.prototype.drawAtomSphere = function (pa) {
    const element=pa.atom.element;
    const dpr=this.pixelRatio||1,pad=Math.ceil(pa.radius+2),size=pad*2;
    if(this.state.viewSettings.projection!=='perspective'&&size*dpr<=256&&typeof this.ctx.drawImage==='function'){
      // Orthographic projection uses one radius per element at a given zoom.
      const sprites=this.atomSprites||(this.atomSprites=new Map());
      let sprite=sprites.get(element);
      if(!sprite || sprite.radius!==pa.radius || sprite.dpr!==dpr){
        const bitmap=document.createElement('canvas'),ctx=bitmap.getContext?.('2d');
        if(!ctx)return paintSphere(this.ctx,element,pa.radius,pa.x,pa.y);
        bitmap.width=bitmap.height=Math.ceil(size*dpr);
        ctx.setTransform(dpr,0,0,dpr,0,0);
        paintSphere(ctx,element,pa.radius,pad,pad);
        sprite={bitmap,radius:pa.radius,dpr};
        sprites.set(element,sprite);
        while(sprites.size>64)sprites.delete(sprites.keys().next().value);
      }
      this.ctx.drawImage(sprite.bitmap,pa.x-pad,pa.y-pad,size,size);
    }else paintSphere(this.ctx,element,pa.radius,pa.x,pa.y);
  };

  Renderer3DMol.prototype.drawAtomLabels = function (atoms, spheresVisible, backbone) {
    const {showIndexLabels, showElementLabels, afirOverlay} = this.state.viewSettings;
    const withIndex = showIndexLabels || afirOverlay;
    const withElement = showElementLabels || afirOverlay;
    if (!withIndex && !withElement) return;

    const ctx = this.ctx;
    ctx.save();
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.fillStyle = "#10283a";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    for (const {atom, index, x, y, radius} of atoms) {
      const label = withIndex && withElement ? `${index} ${atom.element}` : withIndex ? String(index) : atom.element;
      const baseline = y - (spheresVisible && !backbone?.has(atom.id) ? radius + 8 : 6);
      ctx.strokeText(label, x, baseline);
      ctx.fillText(label, x, baseline);
    }
    ctx.restore();
  };

  Renderer3DMol.prototype.resetCamera=function(){this.setViewAngles(-.45,.65);this.fit();};
  Renderer3DMol.prototype.fit = function (draw=true) {
    this.cameraCenter = this.state?.metadata.cell ? (()=>{const v=MV.Periodic.cartesian([.5,.5,.5],this.state.metadata.cell);return {x:v[0],y:v[1],z:v[2]};})() : this.center(); this.cameraSpan = this.estimateSpan(this.cameraCenter);
    this.zoom = 1; this.panX = 0; this.panY = 0; if(draw)this.draw();
  };
  Renderer3DMol.prototype.atomRadius = function(element,scale) {
    const style=this.state?.viewSettings?.style || "stickball";
    if(style==="wire") return 3;
    if(style==="stick") return Math.max(3,Math.min(10,scale*.07));
    if(style==="vdw") {const vdw={H:1.2,C:1.7,N:1.55,O:1.52,F:1.47,P:1.8,S:1.8,Cl:1.75,Br:1.85,I:1.98}; return Math.max(4,(vdw[element]||1.8)*scale);}
    return Math.max(5,(ELEMENT_RADII[element]||.4)*scale*.8);
  };
  Renderer3DMol.prototype.installCanvasEvents = function (signal) {
    const listen = (name, fn, opts) => this.canvas.addEventListener(name, fn, signal ? {...opts,signal} : opts);
    const self=this, touches=new Map(); let gesture=null;
    listen("focus",()=>self.keyboardActive=true);
    listen("blur",()=>self.keyboardActive=false);
    listen("keydown",e=>self.onKeyDown?.(e));
    const pinch=()=>{const [a,b]=[...touches.values()];return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.hypot(a.x-b.x,a.y-b.y)};};
    listen("pointerdown",function(e){
      if(self.drawRequest!==null)self.draw();
      self.focusCanvas();const p=self.eventPoint(e);touches.set(e.pointerId,p);self.canvas.setPointerCapture(e.pointerId);
      if(touches.size===2){if(self.pointer?.historyStarted) self.onDragEnd?.(e);self.pointer=null;if(self.selectionBox){self.selectionBox=null;self.requestDraw();}gesture=pinch();return;}
      if(touches.size>2)return;
      const tip=e.button===0&&!e.altKey&&self.pickBuriedVolumeTip(p.x,p.y);
      const atom=tip?null:self.pickAtom(p.x,p.y),bond=tip||atom?null:self.pickBond(p.x,p.y);
      let action=e.button===1?"pan":e.altKey?(e.button===2?"groupRotate":"groupMove"):e.button===0&&e.shiftKey?"roll":e.button===2||["box","freeze","unfreeze"].includes(self.mode)?"box":self.mode==="move"&&atom?"move":"rotate";
      if(self.previewOnly)action=e.button===1?'pan':e.shiftKey?'roll':'rotate';
      if(tip){action='buriedFrame';self.canvas.style.cursor='grabbing';}
      self.pointer={button:e.button,id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,moved:false,atomId:atom?.id,bondId:bond?.id,groupSeed:atom?.id||bond?.atom1,action,historyStarted:false};
      if(action==="box")self.selectionBox={x1:p.x,y1:p.y,x2:p.x,y2:p.y};
      e.preventDefault();
    });
    listen("pointermove",function(e){
      const p=self.eventPoint(e);
      if(!touches.has(e.pointerId)){
        if(!touches.size)self.canvas.style.cursor=self.pickBuriedVolumeTip(p.x,p.y)?'grab':'';
        return;
      }
      touches.set(e.pointerId,p);
      if(gesture&&touches.size===2){const next=pinch();self.zoom=Math.max(.1,Math.min(12,self.zoom*next.d/Math.max(1,gesture.d)));self.panX+=next.x-gesture.x;self.panY+=next.y-gesture.y;gesture=next;self.requestDraw();return;}
      const ptr=self.pointer;if(!ptr||ptr.id!==e.pointerId)return;
      if(!ptr.moved&&Math.hypot(e.clientX-ptr.x,e.clientY-ptr.y)<5)return;
      ptr.moved=true;const dx=e.clientX-ptr.lastX,dy=e.clientY-ptr.lastY;ptr.lastX=e.clientX;ptr.lastY=e.clientY;
      if(ptr.action==='buriedFrame'){
        // Incremental rotations in view coordinates avoid world-up poles
        // and don't depend on the cursor following a projected sphere rim.
        if(MV.BuriedVolumeUI?.overlayFor(self.state)){
          const axis=self.viewVectorToWorld(e.shiftKey?[0,0,1]:[dy,dx,0]);
          MV.BuriedVolumeUI.rotateFrame(axis,(e.shiftKey?dx:Math.hypot(dx,dy))*.008);
        }
      }
      else if(ptr.action==="box"){self.selectionBox.x2=p.x;self.selectionBox.y2=p.y;}
      else if(ptr.action==="pan"){self.panX+=dx;self.panY+=dy;}
      else if(ptr.action==='groupMove'||ptr.action==='groupRotate'){
        if(!ptr.historyStarted){if(self.onGroupDragStart?.(ptr.groupSeed)===false){ptr.action='none';return;}ptr.historyStarted=true;}
        self.onGroupDrag?.(ptr.action,dx,dy);
      }
      else if(ptr.action==="move"){
        if(!ptr.historyStarted){self.onAtomDragStart?.(ptr.atomId,e);ptr.historyStarted=true;}
        self.onAtomsDrag?.(ptr.atomId,self.screenDeltaToWorld(dx,dy,e.shiftKey),e);
      }else if(ptr.action==="roll"){self.rollCamera(dx*.008);}
      else if(ptr.action==="rotate") {self.rotateTrackball(p.x-dx,p.y-dy,p.x,p.y);}
      self.requestDraw();
    });
    const finish=function(e){
      if(!touches.delete(e.pointerId))return;
      self.canvas.style.cursor='';
      if(gesture){
        // If a third finger was down, the remaining pair may have a new center and spacing.
        if(touches.size<=2)gesture=touches.size===2?pinch():null;
        self.pointer=null;
        return;
      }
      const ptr=self.pointer;if(!ptr||ptr.id!==e.pointerId)return;self.pointer=null;
      const before=self.drawCount;
      if(ptr.historyStarted)self.onDragEnd?.(e);
      if(ptr.action==="box"){
        const ids=self.atomIdsInBox(self.selectionBox);self.selectionBox=null;
        if(e.type==='pointerup'){
          if(ptr.moved)self.onBoxSelect?.(ids,e);
          else if(ptr.button===2&&ptr.atomId)self.onAtomContextSelect?.(ptr.atomId,e);
        }
      }
      else if(!self.previewOnly&&!ptr.moved&&["rotate","move","roll"].includes(ptr.action)&&e.type==="pointerup") {if(ptr.atomId)self.onAtomClick?.(ptr.atomId,e,self);else if(ptr.bondId)self.onBondClick?.(ptr.bondId,e,self);else self.onBlankClick?.(e);}
      // Selection and edit callbacks may have painted the final state already.
      if(self.drawCount===before && (ptr.action==='box'||ptr.historyStarted||!ptr.moved))self.requestDraw();
    };
    listen("pointerup",finish);listen("pointercancel",finish);listen("lostpointercapture",finish);
    listen("pointerleave",()=>{if(self.pointer?.action!=='buriedFrame')self.canvas.style.cursor='';});
    listen("wheel",e=>{e.preventDefault();self.zoom=Math.max(.1,Math.min(12,self.zoom*Math.exp(-e.deltaY*.001)));self.requestDraw();},{passive:false});
    listen("contextmenu",e=>e.preventDefault());
    global.addEventListener("resize",()=>{self.resize();self.requestDraw();},signal ? {signal} : undefined);
  };

  Renderer3DMol.prototype.viewVectorToWorld = function(v){
    const q=this.orientation,p=applyQuaternion([q[0],-q[1],-q[2],-q[3]],{x:v[0],y:v[1],z:v[2]});
    return [p.x,p.y,p.z];
  };

  Renderer3DMol.prototype.screenDeltaToWorld = function (dx, dy, zMode) {
    const ids=this.state?.selectedAtomIds,atoms=this.state?.atoms||[],selected=atoms.filter(a=>ids?.has(a.id));
    const group=selected.length?selected:atoms.filter(a=>a.id===this.pointer?.groupSeed||a.id===this.pointer?.atomId);
    const center=this.cameraCenter||this.center();
    const depth=group.length?group.reduce((sum,a)=>sum+this.rotate({x:a.x-center.x,y:a.y-center.y,z:a.z-center.z}).z,0)/group.length:0;
    const scale=(this.currentScale||80)*this.perspectiveFactor(depth),sy=-dy/scale;
    if(zMode)return {x:0,y:0,z:sy};
    const [x,y,z]=this.viewVectorToWorld([dx/scale,sy,0]);return {x,y,z};
  };

  Renderer3DMol.prototype.drawSelectionBox = function () {
    const b = this.selectionBox;
    const x = Math.min(b.x1, b.x2);
    const y = Math.min(b.y1, b.y2);
    const w = Math.abs(b.x2 - b.x1);
    const h = Math.abs(b.y2 - b.y1);
    this.ctx.fillStyle = "rgba(37, 99, 235, 0.12)";
    this.ctx.strokeStyle = "#2563eb";
    this.ctx.lineWidth = 1.5;
    this.ctx.setLineDash([5, 4]);
    this.ctx.fillRect(x, y, w, h);
    this.ctx.strokeRect(x, y, w, h);
    this.ctx.setLineDash([]);
  };

  Renderer3DMol.prototype.atomIdsInBox = function (box) {
    if (!box) return [];
    const x1 = Math.min(box.x1, box.x2);
    const x2 = Math.max(box.x1, box.x2);
    const y1 = Math.min(box.y1, box.y2);
    const y2 = Math.max(box.y1, box.y2);
    return this.projectedAtoms
      .filter(pa => pa.x >= x1 && pa.x <= x2 && pa.y >= y1 && pa.y <= y2)
      .map(pa => pa.atom.id);
  };

  Renderer3DMol.prototype.eventPoint = function (event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  Renderer3DMol.prototype.handlePick = function (event) {
    const p = this.eventPoint(event);
    const atom = this.pickAtom(p.x, p.y);
    if (atom && typeof this.onAtomClick === "function") {
      this.onAtomClick(atom.id, event, this);
      return;
    }
    const bond = this.pickBond(p.x, p.y);
    if (bond && typeof this.onBondClick === "function") this.onBondClick(bond.id, event, this);
  };

  Renderer3DMol.prototype.pickAtom = function (x, y) {
    if(this.drawRequest!==null)this.draw();
    const {style,atomOpacity}=this.state?.viewSettings||{};
    const drawSpheres=drawsAtomSpheres(style)&&opacity(atomOpacity)>0;
    let sphere=null, point=null, pointDistance=Infinity;
    for(const pa of this.projectedAtoms){
      const d2=(x-pa.x)**2+(y-pa.y)**2;
      const painted=drawSpheres&&!this.cartoonBackbone?.has(pa.atom.id);
      const reach=painted?Math.max(10,pa.radius+3):10;
      if(d2>reach*reach)continue;
      if(painted&&d2<=pa.radius*pa.radius){
        if(!sphere||pa.z>sphere.z)sphere=pa;
      }else if(d2<pointDistance||(d2===pointDistance&&pa.z>point.z)){
        point=pa;
        pointDistance=d2;
      }
    }
    if(point && (!sphere || pointDistance<(x-sphere.x)**2+(y-sphere.y)**2))return point.atom;
    return sphere?.atom||null;
  };

  Renderer3DMol.prototype.pickBond = function (x, y) {
    if(this.state?.viewSettings?.style === "vdw") return null;
    let best = null;
    let bestD = Infinity;
    this.projectedBonds.forEach(item => {
      const d = pointToSegmentDistance(x, y, item.a.x, item.a.y, item.b.x, item.b.y);
      if (d < 9 && d < bestD) {
        best = item.bond;
        bestD = d;
      }
    });
    return best;
  };

  function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
    const x = x1 + t * dx;
    const y = y1 + t * dy;
    const ex = px - x;
    const ey = py - y;
    return Math.sqrt(ex * ex + ey * ey);
  }

  MV.Renderer3DMol = Renderer3DMol;
})(window);
