/* Import a POSCAR with a frozen substrate, submit to native tblite and check the trajectory. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {openCalculationPane,openDetails}=require('./workspace-commands.cjs');

async function run(){
  const root=path.resolve(__dirname,'..');
  const port=8793, url='http://127.0.0.1:'+port;
  const bridge=spawn(process.env.PYTHON||'python',[path.join(root,'local-engine/bridge.py'),
    '--engine','tblite','--threads','1','--port',String(port),'--site-dir',root,'--no-history'],
    {env:{...process.env,OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'}});
  let browser, stderr='';
  bridge.stderr.on('data',d=>stderr+=d);
  try{
    const token=await new Promise((resolve,reject)=>{
      let output='';
      const timer=setTimeout(()=>reject(Error('bridge startup timeout')),20000);
      bridge.stdout.on('data',d=>{
        output+=d;const match=output.match(/Token: (\S+)/);
        if(match){clearTimeout(timer);resolve(match[1]);}
      });
      bridge.on('error',err=>{clearTimeout(timer);reject(err);});
      bridge.on('exit',code=>{clearTimeout(timer);reject(Error('bridge '+code+' '+stderr));});
    });
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url);await page.waitForSelector('#viewer canvas');
    const poscar=['skew water','1','12 0 0','3 11 0','1 1 14','O H','1 2',
      'Selective dynamics','Cartesian','4 5 5 F F F','5.15 5 5 F T F','3.75 5.97 5 T T T'].join('\n');
    await page.evaluate(text=>{
      const dt=new DataTransfer();dt.items.add(new File([text],'POSCAR',{type:'text/plain'}));
      document.querySelector('.mv-app').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
    },poscar);
    await page.waitForFunction(()=>MoleculeVisualizer.App.getState().metadata.selectiveImported);
    await page.click('#btnExternalEngine');await openCalculationPane(page,'connection');
    await page.fill('#engineToken',token);await page.click('#engineConnect');
    await page.waitForFunction(()=>document.getElementById('engineConnected').textContent.includes('接続済み'));
    await openCalculationPane(page,'setup');await page.selectOption('#engineMode','optimize');
    await openDetails(page,'#engineNumericOptions');await page.selectOption('#engineOptimizer','lbfgs');
    await page.fill('#engineSteps','6');await page.click('#engineRun');
    await page.waitForFunction(()=>!MoleculeVisualizer.EngineUI.isBusy()&&MoleculeVisualizer.EngineUI.getResult()?.result?.trajectory,
      {},{timeout:60000});
    const {result,data}=await page.evaluate(()=>{
      const job=MoleculeVisualizer.EngineUI.getResult();return {data:job.data,result:job.result};
    });
    assert.deepEqual(data.fixedAtoms,[0]);
    assert.deepEqual(data.fixedComponents,[{atom:1,axes:[true,false,true],basis:'fractional'}]);
    const frames=result.trajectory.images;
    assert.ok(frames.length>1);
    for(const positions of frames){
      assert.deepEqual(positions[0],[4,5,5]);
      const [x,y,z]=positions[1];
      assert.ok(Math.abs((x-5.15)*11-(y-5)*3)<1.e-9&&Math.abs(z-5)<1.e-12);
    }
    assert.notDeepEqual(frames.at(-1)[1],frames[0][1]);
    assert.deepEqual(errors,[]);
    console.log('POSCAR native GFN2-xTB trajectory',frames.length,'frames; ΔE (eV)',result.trajectory.energies.at(-1)-result.trajectory.energies[0]);
  } finally {
    await browser?.close();
    bridge.kill('SIGTERM');
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
