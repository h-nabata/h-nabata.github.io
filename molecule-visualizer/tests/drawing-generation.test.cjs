const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function createRuntime() {
  const workers = [], timers = new Set(), events = {};
  class Worker {
    constructor() { workers.push(this); this.jobs = []; }
    postMessage(job) { this.jobs.push(job); }
    terminate() { this.dead = true; }
    reply(result, job = this.jobs.at(-1)) { this.onmessage({data: {id:job.id, result}}); }
  }
  const window = { MoleculeVisualizer: {}, addEventListener: (event, fn) => { events[event] = fn; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../drawing-generation.js'), 'utf8'), {
    window, Worker, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn)
  });
  return { api: window.MoleculeVisualizer.DrawingGeneration, workers, timers, events };
}

test('only accepted results are reused, by exact input, and old jobs cannot overwrite a new result', async () => {
  const { api, workers, events } = createRuntime();
  const start = (text='C[C@H](O)CO',reuse=true) => api.browser(text, 'smi', reuse);
  const bad = start();
  const worker = workers[0];
  worker.reply('rejected by the host');
  await bad;
  const good = start();
  assert.equal(worker.jobs.length, 2);
  worker.reply('late', worker.jobs[0]);
  worker.reply('accepted');
  (await good).remember();
  assert.equal((await start()).mol, 'accepted');
  const mirror = start('C[C@@H](O)CO');
  assert.equal(worker.jobs.length, 3);
  worker.reply('mirror');
  (await mirror).remember();
  const fresh = start(undefined, false);
  worker.reply('new');
  (await fresh).remember();
  const disabled = start();
  assert.equal(worker.jobs.length, 5);
  worker.reply('regenerated');
  (await disabled).remember();
  events.pagehide();
  assert.ok(worker.dead);
  const reopened = start();
  assert.equal(workers.length, 2);
  workers[1].reply('reload');
  assert.equal((await reopened).mol, 'reload');
});

test('cancellation, active-job deadlines and idle shutdown release the correct worker', async () => {
  const { api, workers, timers } = createRuntime();
  const first = api.browser('C', 'smi', true);
  await assert.rejects(api.browser('O', 'smi', true), /変換中/);
  api.cancel();
  await assert.rejects(first, /中止/);
  assert.ok(workers[0].dead);
  const second = api.convert(['a', 'b'], 'mol', 'can', false, true);
  workers[0].reply('late');
  assert.equal(timers.size, 1);
  [...timers][0]();
  await assert.rejects(second, /120秒/);
  assert.ok(workers[1].dead);
  const third = api.browser('O', 'smi', true);
  workers[2].reply('success');
  assert.equal((await third).mol, 'success');
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert.ok(workers[2].dead);
  assert.equal(timers.size, 0);
});
