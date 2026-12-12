// node molecule-visualizer/tests/relax-benchmark.cjs <baseline molecule-visualizer directory>
// Chromium JS kernels only. The worker startup, painting and external engines are excluded.
const {chromium}=require('playwright'),path=require('node:path');
(async()=>{
  if(!process.argv[2])throw Error('Provide the baseline molecule-visualizer directory.');
  const current=path.resolve(__dirname,'..'),baseline=path.resolve(process.argv[2]);
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    for(const name of ['model','bonding','io','periodic','relax'])
      await page.addScriptTag({path:path.join(baseline,name+'.js')});
    await page.evaluate(()=>{window.oldRelax=window.MoleculeRelax;window.oldBonds=window.MoleculeVisualizer.Bonding;});
    for(const name of ['bonding','constraints','optimization','relax'])
      await page.addScriptTag({path:path.join(current,name+'.js')});
    const rows=await page.evaluate(()=>{
      const m=window.MoleculeVisualizer,rows=[];
      for(const [op,n,periodic] of [['bonds',2000,false],['bonds',500,true],['relax',300,false],['relax',500,true]]){
        const isRelax=op==='relax',scale=isRelax?1.3*1.8:1.3;
        const cell=periodic?m.Periodic.cell([[51,0,0],[6,51,0],[2,1,22]]):null;
        const mic=cell?m.Periodic.prepareMinimumImage(cell):null;
        const atoms=Array.from({length:n},(_,i)=>({id:'a'+i,element:isRelax||i%4?'C':'H',
          x:(i%20)*scale,y:(Math.floor(i/20)%20)*scale,z:Math.floor(i/400)*scale}));
        const state={atoms,bonds:[],metadata:{cell}};
        const run=index=>isRelax
          ?[oldRelax,MoleculeRelax][index](state,m.Bonding.COVALENT_RADII,mic,{maxSteps:20,timeLimit:120000})
          :[oldBonds,m.Bonding][index].inferBonds(atoms,cell);
        const key=r=>isRelax?JSON.stringify([r.coordinates,r.initial,r.final,r.steps])
          :JSON.stringify(r.map(b=>[b.atom1,b.atom2,b.type,b.order]));
        if(key(run(0))!==key(run(1)))throw Error('Different results for '+op+' '+n);
        const samples=[[],[]],repeat=isRelax&&n===300?3:1;
        for(let i=0;i<14;i++)for(const index of i%2?[1,0]:[0,1]){
          const start=performance.now();
          for(let j=0;j<repeat;j++)run(index);
          if(i>=3)samples[index].push((performance.now()-start)/repeat);
        }
        const [beforeMS,afterMS]=samples.map(s=>s.sort((a,b)=>a-b)[5]);
        rows.push({op,n,periodic,beforeMS,afterMS,speedup:beforeMS/afterMS});
      }
      return rows;
    });
    console.log(JSON.stringify({chromium:browser.version(),warmup:3,samples:11,rows},null,2));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
