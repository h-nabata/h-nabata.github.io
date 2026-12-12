/* One reusable, interruptible Open Babel instance per document. Only the
 * explicitly selected RDKit path sends a molecule to the local bridge. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer;
  let worker, active, idleTimer, nextId = 0;
  const recent = new Map();

  function releaseIdleWorker() {
    if (active) return;
    clearTimeout(idleTimer);
    worker?.terminate();
    worker = null;
  }

  function finish(job, error, response) {
    if (job !== active) return;
    clearTimeout(job.timeout);
    active = null;
    if (error) {
      releaseIdleWorker();
      job.reject(error);
    } else {
      idleTimer = setTimeout(releaseIdleWorker, 120000);
      job.resolve(response);
    }
  }

  function cancel() {
    if (active) finish(active, Error(active.identify ? '切り替えを中止しました。' : '3D生成を中止しました。'));
  }

  function run(options) {
    if (active) return Promise.reject(Error('変換中です。完了するか中止してください。'));
    clearTimeout(idleTimer);
    return new Promise((resolve, reject) => {
      const job = active = {id: ++nextId, identify: options.identify, resolve, reject};
      job.timeout = setTimeout(() => finish(job, Error('変換が120秒を超えました。小さい分子でお試しください。')), 120000);
      try {
        worker ??= new Worker('./chem-worker.js?v=conformer-20261212');
        worker.onmessage = ({data}) => {
          if (data.id !== job.id) return;
          finish(job, data.error ? Error(data.error) : null, data);
        };
        worker.onerror = event => finish(job, Error(event.message || '化学エンジンを起動できません。'));
        worker.onmessageerror = () => finish(job, Error('変換結果を受信できませんでした。'));
        worker.postMessage({...options, id: job.id});
      } catch (error) {
        finish(job, error);
      }
    });
  }

  async function convert(data, input, output, generate = false, identify = false) {
    const response = await run({data, input, output, generate, identify});
    return response.result;
  }

  async function browser(data, input, reuse) {
    // Keep the entire stereochemical input, including atom order, protonation,
    // mappings and coordinates. Never key by a simplified SMILES or formula.
    const key = input + '\n' + data;
    if (reuse && recent.has(key)) {
      const result = recent.get(key);
      recent.delete(key);
      recent.set(key, result);
      return {...result, reused: true};
    }
    const response = await run({data, input, output: 'mol', generate: true});
    const result = {mol: response.result, ...response.stats, method: 'Open Babel'};
    // The caller commits a cache entry only after checking graph and coordinates.
    return {...result, remember() {
      if (key.length > 262144 || !result.mol || result.mol.length > 262144) return;
      recent.delete(key);
      if (reuse) recent.set(key, result);
      while (recent.size > 4) recent.delete(recent.keys().next().value);
    }};
  }

  function localCapability() {
    return MV.EngineUI?.getConnection()?.info?.drawing3D || null;
  }

  async function local(data, input, conformers, signal) {
    const connection = MV.EngineUI?.getConnection();
    const info = connection?.info?.drawing3D;
    if (!info || info.method !== 'ETKDGv3') throw Error('RDKitを利用できるbridge.py 1.26.0以降に接続してください。');
    if (input === 'smi' && !info.smiles) throw Error('接続先はSMILESからの3D生成に対応していません。');
    if (!Number.isInteger(conformers) || conformers < 1 || conformers > info.maxConformers)
      throw Error(`配座数は1〜${info.maxConformers}の整数を指定してください。`);
    const body = input === 'smi' ? {smiles: data, conformers} : {mol: data, conformers};
    const result = await MV.EngineUI.request(connection, '/api/drawings/3d', body, 60000, signal);
    if (result?.method !== 'ETKDGv3' || !['MMFF94s','UFF'].includes(result.forceField) ||
        typeof result.mol !== 'string' || !Number.isFinite(result.energyKcalMol) ||
        result.requested !== conformers || !Number.isInteger(result.embedded) || result.embedded < 1 ||
        result.embedded > conformers || !Number.isInteger(result.converged) ||
        result.converged < 0 || result.converged > result.embedded ||
        typeof result.selectedConverged !== 'boolean' || result.selectedConverged !== (result.converged > 0))
      throw Error('ローカル3D生成の結果を確認できませんでした。入力構造を保持しています。');
    return result;
  }

  global.addEventListener('pagehide', () => {
    cancel();
    releaseIdleWorker();
    recent.clear();
  });
  MV.DrawingGeneration = {convert, browser, local, localCapability, cancel, releaseIdleWorker};
})(window);
