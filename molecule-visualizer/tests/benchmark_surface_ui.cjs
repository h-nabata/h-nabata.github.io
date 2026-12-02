// Run scripts/preview.py first. Reports renderer CPU time, not GPU presentation time.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:1000},deviceScaleFactor:1});
    await page.goto('http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    const rows=await page.evaluate(async()=>{
      const M=MoleculeVisualizer, app=M.App, renderer=app.renderer(), rows=[];
      for(const count of [500,1000,2000]){
        const atoms=Array.from({length:count},(_,i)=>({id:'a'+(i+1),element:'C',x:(i%20)*1.5,y:(Math.floor(i/20)%10)*1.5,z:Math.floor(i/200)*1.5}));
        const cell=M.Periodic.cell([[30,0,0],[0,15,0],[0,0,35]],[true,true,false]);
        const state=M.Model.createState({atoms,metadata:{cell}});
        M.Bonding.refreshInferredBonds(state);
        app.setState(state,false);
        const samples=[];
        for(let i=0;i<25;i++){
          await new Promise(requestAnimationFrame);
          renderer.rollCamera(.01);
          const start=performance.now();renderer.draw();
          if(i>=5)samples.push(performance.now()-start);
        }
        samples.sort((a,b)=>a-b);
        const all=renderer.atomIdsInBox({x1:-1e6,x2:1e6,y1:-1e6,y2:1e6});
        rows.push({atoms:count,bonds:state.bonds.length,selected:all.length,medianDrawMS:(samples[9]+samples[10])/2,p95DrawMS:samples[18]});
      }
      return rows;
    });
    for(const row of rows)assert.equal(row.selected,row.atoms);
    console.log(JSON.stringify({chromium:browser.version(),viewport:[1400,1000],warmup:5,frames:20,rows},null,2));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
