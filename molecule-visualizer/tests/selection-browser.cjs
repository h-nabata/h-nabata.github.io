// Run with scripts/preview.py. Exercise ordered selections and nearest images.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {openInspector, openDetails} = require('./workspace-commands.cjs');
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1050}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.MOLECULE_TEST_URL || 'http://127.0.0.1:8765/molecule-visualizer/');
    await page.waitForSelector('#viewer canvas');
    const draws = await page.evaluate(()=>{
      const app=MoleculeVisualizer.App,r=app.renderer(),s=app.getState(),start=r.drawCount;
      r.onAtomClick(s.atoms[0].id,{},r);
      const mid=r.drawCount;
      r.onBondClick(s.bonds[0].id,{},r);
      return [mid-start,r.drawCount-mid];
    });
    assert.deepEqual(draws,[1,1]);
    await openInspector(page,'editing');
    await openDetails(page,'#inspector-editing .mv-atom-list:has(#atomNumberList)');
    const numbers = () => page.evaluate(() => {
      const state = MoleculeVisualizer.App.getState();
      return [...state.selectedAtomIds].map(id => state.atoms.findIndex(a=>a.id===id)+1);
    });
    await page.fill('#atomNumberList','3,1-2,1');
    await page.click('#selectByNumber');
    assert.deepEqual(await numbers(), [3,1,2]);
    assert.match(await page.textContent('#optimizationSelection'),/A: 3H.*B: 1O.*C: 2H/);
    await page.fill('#atomNumberList','2, 4-6');
    await page.press('#atomNumberList','Enter');
    assert.deepEqual(await numbers(), [3,1,2]);
    assert.match(await page.textContent('#selectionNote'),/範囲/);
    await page.fill('#atomNumberList','1');
    await page.press('#atomNumberList','Enter');
    await page.fill('#atomNumberList','3');
    await page.click('#addByNumber');
    assert.deepEqual(await numbers(), [1,3]);
    await page.fill('#selectionRadius','');
    await page.click('#addByRadius');
    assert.deepEqual(await numbers(), [1,3]);
    const checks = await page.evaluate(() => {
      const M = MoleculeVisualizer, el = id=>document.getElementById(id);
      const atoms = Array.from({length:120},(_,i)=>({id:'a'+i,element:'C',x:(i%20)+.5,y:4*Math.floor(i/20),z:0}));
      const state = M.Model.createState({atoms});
      state.metadata.cell={vectors:[[20,0,0],[2,24,0],[0,0,20]],pbc:[true,false,false]};
      M.App.setState(state,false);
      const selected = () => [...state.selectedAtomIds].map(id=>Number(id.slice(1))+1);
      el('selectionRadius').value='1.01';
      const run = text => {
        el('atomNumberList').value=text;
        el('selectByNumber').click();
        el('addByRadius').click();
        return selected();
      };
      const few = run('1'), many = run('1 21 41 61 81 101'), reverse = run('1-113');
      // A detached fragment must stay put during an Alt drag of a connected group.
      const m = M.IO.parseXYZToState('C 0 0 0\nC 1.4 0 0\nC 2.8 0 0\nHe 11 0 0');
      M.App.setState(m,false);
      const r=M.App.renderer(),before=m.atoms.map(a=>a.x);
      r.onGroupDragStart(m.atoms[0].id);
      r.onGroupDrag('groupMove',20,0);
      r.onDragEnd();
      const moves=m.atoms.map((a,i)=>a.x-before[i]);
      el('btnUndo').click();
      return {few,many,reverse,moves,before,undo:M.App.getState().atoms.map(a=>a.x)};
    });
    assert.deepEqual(checks.few,[1,2,20]);
    assert.deepEqual(checks.many,[1,21,41,61,81,101,2,20,22,40,42,60,62,80,82,100,102,120]);
    assert.deepEqual(checks.reverse.slice(113),[114,120]);
    assert.ok(Math.abs(checks.moves[0])>1e-6);
    assert.ok(checks.moves.slice(0,3).every(x=>Math.abs(x-checks.moves[0])<1e-9));
    assert.equal(checks.moves[3],0);
    assert.deepEqual(checks.undo,checks.before);
    assert.deepEqual(errors,[]);
    console.log('Ordered selection, validation, one-shell expansion, partial PBC, drag and undo passed.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
