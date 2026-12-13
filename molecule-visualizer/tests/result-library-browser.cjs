/* Public NH3 fixture. Only the localhost service is simulated; submission, history,
   the editor, browser storage, download and fresh-context import all run in Chromium. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright');
const {openCalculationPane} = require('./workspace-commands.cjs');
const origin = 'http://127.0.0.1:8765', bridge = 'http://127.0.0.1:8777';
const token = 'result-archive-must-never-save-this';
const info = {
  version:'1.27.0',engine:'tblite',method:'GFN2-xTB',engineVersion:'browser-fixture',
  modes:['evaluate','optimize','ts','cineb','lup'],sellaVersion:'2.6.0',maxImages:100,
  maxSteps:10000,optimizationTrajectory:true,periodic:false,vibrations:true,
  persistentHistory:true,jobQueue:true,pathEndpointModes:['fixed','relax'],lup:true,
  pathOptimizers:{cineb:['fire'],lup:['lbfgs','fire']}
};

function fixture(d) {
  const {mode,symbols,atomIds,charge,multiplicity,cell} = d;
  const band = mode==='cineb' || mode==='lup';
  const images = structuredClone(d.images);
  const energies = band ? [-12.625,-12.125,-12.5] : [mode==='ts' ? -12.375 : -12.75];
  // Both relaxed endpoints differ from the inputs. Archive the final coordinates.
  images.forEach((p,i)=>{p[0][2] = band ? [-.34,0,.32][i] : mode==='ts' ? .001 : -.33;});
  const result = {mode,symbols,atomIds,charge,multiplicity,cell,images,energies,
    engine:info.engine,method:info.method,optimizer:d.optimizer||'fire',
    units:{energy:'eV',length:'angstrom',force:'eV/angstrom'},reason:'converged',converged:true,
    forces:images.map(()=>symbols.map(()=>[0,0,0])),imageFmax:images.map(()=>.01),
    effectiveFmax:.01,history:[],steps:band?6:1,evaluations:band?21:2,fixedAtoms:[]};
  if (band) {
    result.climbingImage = 1;
    result.endpointMode = d.endpointMode;
    result.diagnostics = {climbingPhysicalFmax:.01,endpointPhysicalFmax:[.01,.01],climbingBracketed:true};
    if(mode==='lup') {
      result.lup=d.lup;
      result.pathMethod='lup-ci-string';
      result.diagnostics.redistributionResidual=.0001;
    }
  } else result.trajectory={images:[d.images[0],images[0]],energies:[-12.25,energies[0]]};
  return result;
}

async function installBridge(page,jobs) {
  await page.route(bridge+'/api/**',async route=>{
    const req=route.request(),endpoint=new URL(req.url()).pathname,headers={'access-control-allow-origin':origin};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:{...headers,
      'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'}});
    let payload;
    if(endpoint==='/api/info')payload=info;
    else if(endpoint==='/api/runtime')payload={queuedCount:0};
    else if(endpoint==='/api/jobs'&&req.method()==='POST') {
      const data=req.postDataJSON(),id=(jobs.size+1).toString(16).padStart(32,'0');
      payload={id,data,mode:data.mode,status:'completed',createdAt:Date.now(),result:fixture(data)};
      jobs.set(id,payload);
    } else if(endpoint==='/api/jobs')payload={jobs:[...jobs.values()].map(({id,mode,status,createdAt})=>({id,mode,status,createdAt,hasResult:true}))};
    else payload=jobs.get(endpoint.split('/').pop());
    return route.fulfill({status:payload?200:404,headers,json:payload||{error:'Unknown route'}});
  });
}

async function download(page,selector) {
  const wait=page.waitForEvent('download');
  await page.click(selector);
  const buffer=fs.readFileSync(await (await wait).path());
  assert.equal(buffer.includes(token),false,'a download contained the connection token');
  return buffer;
}

async function runJobs(page,jobs) {
  const path=[-.2,.02,.2].map(z=>'4\nNH3 inversion\nN 0 0 '+z+'\nH 1.03 0 0\nH -.515 .892 0\nH -.515 -.892 0\n').join('');
  await page.setInputFiles('#fileInput',{name:'path.xyz',mimeType:'chemical/x-xyz',buffer:Buffer.from(path)});
  await page.waitForFunction(()=>MoleculeVisualizer.App.getState().metadata.trajectory?.length===3);
  await page.click('#btnExternalEngine');
  await page.uncheck('#engineLive');
  await openCalculationPane(page,'connection');
  await page.fill('#engineURL',bridge);
  await page.fill('#engineToken',token);
  await page.click('#engineConnect');
  await page.waitForFunction(()=>document.getElementById('engineConnected').textContent.startsWith('接続済み'));
  for(const mode of ['optimize','ts','cineb','lup']) {
    await openCalculationPane(page,'setup');
    await page.selectOption('#engineMode',mode);
    const band=mode==='cineb'||mode==='lup';
    if(band)await page.selectOption('#engineEndpointMode','relax');
    const submission=page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===bridge+'/api/jobs');
    await page.click('#engineRun');
    assert.ok((await submission).ok());
    await page.waitForFunction(()=>!MoleculeVisualizer.EngineUI.isBusy());
    assert.ok(await page.locator('#engineResult').isVisible(),await page.textContent('#engineMessage'));
    const {data}=Array.from(jobs.values()).at(-1);
    assert.equal(data.mode,mode);
    if(band)assert.equal(data.endpointMode,'relax');
  }
  const report=await download(page,'#engineDownload');
  // Reopening a previously captured job must not create duplicate rows.
  await page.click('#engineHistory');
  const firstTS=Array.from(jobs.values()).find(j=>j.mode==='ts');
  await page.locator('[data-job-id="'+firstTS.id+'"]').getByRole('button',{name:'結果を開く',exact:true}).click();
  await page.waitForSelector('#engineDialog[open]');
  await page.click('#engineClose');
  return report;
}

const state=page=>page.evaluate(()=>MoleculeVisualizer.App.getState());
const rowCount=(page,n)=>page.waitForFunction(n=>document.querySelectorAll('#resultsRows tr[data-role]').length===n,n);
const rowSelector='#resultsRows tr[data-role="ts"]';
const jsonFile=buffer=>({name:'results.json',mimeType:'application/json',buffer});

async function verifyPreview(page) {
  const canvas=page.locator('#resultsPreview');
  await canvas.scrollIntoViewIfNeeded();
  const box=await canvas.boundingBox();
  assert.ok(box.width>100&&box.height>100);
  const before=await canvas.evaluate(c=>c.toDataURL());
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+48,y+25,{steps:5});
  await page.mouse.up();
  await page.waitForFunction(first=>document.querySelector('#resultsPreview').toDataURL()!==first,before);
}

async function main(){
  const browser=await chromium.launch({headless:true}),errors=[],jobs=new Map();
  async function studio(viewport) {
    const page=await browser.newPage({viewport});
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    return page;
  }
  try {
    const page=await studio({width:1320,height:984});
    await installBridge(page,jobs);
    const report=await runJobs(page,jobs);
    const original=await state(page);
    await page.click('#btnResults');
    await rowCount(page,8);
    await page.locator('#resultsRows tr[data-role="ci"]').first().click();
    assert.match(await page.textContent('#resultsMeta'),/始点との差0\.500000 eV/);
    await page.click('#resultsGroup');
    await rowCount(page,3);
    await page.click('#resultsGroup');
    await rowCount(page,8);
    await page.locator(rowSelector).click();
    assert.match(await page.locator(rowSelector).innerText(),/-12\.375/);
    await verifyPreview(page);
    const content=await download(page,'#resultsJSON'),archive=JSON.parse(content);
    assert.equal(archive.format,'molecule-studio-results');
    assert.equal(archive.version,1);
    assert.equal(archive.records.length,8);
    for(const {mode,data,result} of jobs.values()) {
      const rows=archive.records.filter(r=>r.mode===mode).sort((a,b)=>a.index-b.index);
      if(mode==='cineb'||mode==='lup'){
        assert.deepEqual(rows.map(r=>r.role),['start','ci','end']);
        assert.ok(rows.every(r=>r.endpointMode==='relax'&&r.groupId===rows[0].groupId));
      }
      assert.deepEqual(rows.map(r=>r.positions),result.images);
      assert.deepEqual(rows.map(r=>r.energyEV),result.energies);
      for(const r of rows)assert.deepEqual(r.atomIds,data.atomIds);
    }
    const csv=await download(page,'#resultsCSV');
    assert.match(csv.toString(),/-12\.375/);
    await page.selectOption('#resultsFilter','ends');
    await rowCount(page,4);
    const endpoints=JSON.parse(await download(page,'#resultsJSON')).records;
    assert.equal(endpoints.length,4);
    assert.ok(endpoints.every(r=>r.role==='start'||r.role==='end'));
    await page.selectOption('#resultsFilter','all');
    // Test the explicit path from existing service history without touching the editor.
    page.once('dialog', dialog=>dialog.accept());
    await page.click('#resultsClear');
    await rowCount(page,0);
    await page.click('#resultsClose');
    await page.click('#btnJobHistory');
    await page.waitForSelector('#jobHistoryRows tr[data-job-id]');
    await page.click('#historyToResults');
    await page.waitForSelector('#resultsDialog[open]');
    await rowCount(page,8);
    await page.click('#resultsClose');
    await page.locator('#jobHistoryDialog [data-close]').click();
    assert.deepEqual(await state(page),original,'browsing and export must leave the main editor untouched');
    await page.reload();
    await page.click('#btnResults');
    await rowCount(page,8);
    await page.close();

    // browser.newPage uses a separate storage context. No bridge is configured.
    const mobile=await studio({width:390,height:844}),requests=[];
    await mobile.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    const untouched=await state(mobile);
    await mobile.setInputFiles('#fileInput',jsonFile(content));
    await mobile.waitForSelector('#resultsDialog[open]');
    await rowCount(mobile,8);
    await mobile.locator(rowSelector).click();
    await verifyPreview(mobile);
    assert.ok(await mobile.locator('#resultsDialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1),'mobile dialog overflow');
    await mobile.setInputFiles('#resultsImportFile',jsonFile(content));
    await mobile.waitForFunction(()=>document.querySelector('#resultsStatus').textContent.includes('登録済み 8件'));
    // A valid first record and malformed last record must not partially merge.
    const broken=structuredClone(archive);
    broken.records[0].id='should-not-be-added';
    broken.records.at(-1).positions[0][0]=null;
    await mobile.setInputFiles('#resultsImportFile',jsonFile(Buffer.from(JSON.stringify(broken))));
    await mobile.waitForSelector('#resultsStatus[data-error]');
    await rowCount(mobile,8);
    const conflict=structuredClone(archive);
    conflict.records[0].id='rolled-back';
    conflict.records.at(-1).energyEV+=1;
    await mobile.setInputFiles('#resultsImportFile',jsonFile(Buffer.from(JSON.stringify(conflict))));
    await mobile.waitForFunction(()=>document.querySelector('#resultsStatus').textContent.includes('同じID'));
    assert.equal(await mobile.evaluate(()=>MoleculeVisualizer.ResultStore.count()),8);
    const byId=rows=>Object.fromEntries(rows.map(r=>[r.id,r]));
    assert.deepEqual(byId(JSON.parse(await download(mobile,'#resultsJSON')).records),byId(archive.records));
    await mobile.click('#resultsClose');
    assert.deepEqual(await state(mobile),untouched);
    assert.deepEqual(requests,[],'import and preview must work offline');
    await mobile.close();

    // The older per-job download is also portable without a configured bridge.
    const reader=await studio({width:1120,height:860});
    await reader.click('#btnResults');
    await reader.setInputFiles('#resultsImportFile',jsonFile(report));
    await rowCount(reader,3);
    await reader.locator('#resultsRows tr[data-role="end"]').click();
    await reader.click('#resultsOpenEditor');
    await reader.waitForSelector('#resultsDialog',{state:'hidden'});
    const opened=await state(reader),expected=JSON.parse(report).result;
    assert.deepEqual(opened.atoms.map(a=>[a.x,a.y,a.z]),expected.images.at(-1));
    assert.deepEqual(opened.atoms.map(a=>a.id),expected.atomIds);
    assert.deepEqual(errors,[]);
    console.log('Result library: MIN, TS and both optimized endpoints of CI-NEB and CI-String, history, preview, offline round-trip passed.');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
