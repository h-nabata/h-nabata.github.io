// Run with Playwright and the public pre-change revision available locally.
// Measures draw() CPU submission time, not end-to-end frame rate or UI latency.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const revision = '14eeb1f16f1054377fd57f7f1a4ecf554d0d35fe';

(async () => {
  const baseline = execFileSync('git', ['show', revision + ':molecule-visualizer/renderer3dmol.js'],
    {cwd:__dirname, encoding:'utf8'});
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1800,height:650}});
    await page.setContent(`<!doctype html><meta charset="utf-8">
      <style>div {position:fixed;top:0;left:0;width:900px;height:650px} #after {left:900px}</style>
      <div id="before"></div><div id="after"></div>`);
    for(const name of ['model','bonding','io','periodic','geometry','measurements','cartoon','afir']){
      await page.addScriptTag({path:path.join(__dirname,'..',name+'.js')});
    }
    await page.addScriptTag({content:baseline});
    await page.evaluate(()=>{window.Before=MoleculeVisualizer.Renderer3DMol;});
    await page.addScriptTag({path:path.join(__dirname,'..','renderer3dmol.js')});
    const result = await page.evaluate(async () => {
      function makeState(size,periodic,mixed=false){
        const atoms=Array.from({length:size},(_,i)=>({
          id:'a'+i,element:['C','N','H','O'][i%4],
          x:(i%20)*1.3,y:Math.floor(i/20)%20*1.3,z:Math.floor(i/400)*1.3
        }));
        const bonds=atoms.slice(1).map((a,i)=>({
          id:'b'+i,atom1:atoms[i].id,atom2:a.id,order:mixed&&i%5<4?i%5+1:1,
          type:mixed&&i%7===3?'hydrogen':'covalent',source:mixed&&i%6===0?'inferred':'manual'
        }));
        const cell=periodic?{vectors:[[26,0,0],[3,28,0],[1,2,28]],pbc:[true,true,true]}:null;
        const afir={fragments:[{atomIds:['a13','a15','a19']}]};
        return MoleculeVisualizer.Model.createState({atoms,bonds,metadata:{afir,cell}});
      }
      const renderers=[new window.Before('before'),new MoleculeVisualizer.Renderer3DMol('after')];
      const rows=[];
      for(const periodic of [false,true]){
        const s=makeState(1000,periodic);
        for(const r of renderers)r.renderState(s,false);
        for(const action of periodic?['rotate','select']:['rotate','select','animated','zoom6','pan','zoom']){
          const samples=[[],[]];
          for(const r of renderers){r.resetCamera();if(action==='zoom6')r.zoom=6;}
          for(let i=0;i<60;i++){
            await new Promise(requestAnimationFrame);
            if(action==='select')s.selectedAtomIds=new Set(['a'+i]);
            if(action==='animated')for(const a of s.atoms)a.z+=.01*Math.sin(a.x+i*.1);
            // Alternate order to distribute any first-draw effects.
            for(let k=0;k<2;k++){
              const index=(i+k)%2,r=renderers[index];
              if(action==='rotate'||action==='zoom6')r.rotateTrackball(0,0,1,.1);
              if(action==='pan')r.panX=35*Math.sin(i*.3);
              if(action==='zoom')r.zoom=1+.03*i;
              const start=performance.now();
              r.draw();
              const elapsed=performance.now()-start;
              if(i>=10)samples[index].push(elapsed);
            }
          }
          const [beforeMs,afterMs]=samples.map(list=>{
            list.sort((a,b)=>a-b);
            return +((list[24]+list[25])/2).toFixed(3);
          });
          rows.push({periodic,action,beforeMs,afterMs});
        }
      }
      // Compare the same pixels after cache reuse, including translated images,
      // aromatic and selected bonds, AFIR rings, labels and independent opacity.
      let comparisons=0;
      const differences=[];
      for(const periodic of [false,true]){
        const s=makeState(115,periodic,true);
        s.selectedAtomIds=new Set(['a7','a10','a12']);
        s.selectedBondIds=new Set(['b11','b19','b22']);
        Object.assign(s.viewSettings,{atomOpacity:.73,bondOpacity:.5,showElementLabels:true,afirOverlay:true});
        for(const r of renderers)r.renderState(s,false);
        for(const style of ['stickball','wire','stick','vdw']){
          for(const projection of ['orthographic','perspective']){
            Object.assign(s.viewSettings,{style,projection});
            for(const zoom of [1,4]){
              const [a,b]=renderers.map(r=>{
                r.zoom=zoom;r.panX=zoom>1?180:0;
                if(zoom===1)r.rollCamera(.2);
                r.draw();
                return r.ctx.getImageData(0,0,900,650).data;
              });
              comparisons++;
              let diff=0;
              for(let i=0;i<a.length;i++)if(a[i]!==b[i])diff++;
              if(diff)differences.push({style,projection,periodic,zoom,diff});
            }
          }
        }
      }
      return {rows,comparisons,differences};
    });
    console.log(JSON.stringify({revision,chromium:browser.version(),...result},null,2));
    assert.deepEqual(result.differences,[]);
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
