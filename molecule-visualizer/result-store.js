/* One transaction per validated group. No job inputs, connection settings or trajectories. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer;
  const volatile = new Map(), listeners = new Set();
  let dbPromise, temporary = false, channel;
  try {
    channel = new BroadcastChannel('molecule-studio-results-v1');
    channel.onmessage = () => notify(false);
  } catch { /* Opening the list always reloads local records. */ }
  function notify(broadcast = true) {
    if (broadcast) channel?.postMessage('refresh');
    for (const callback of listeners) callback();
  }
  function open() {
    if (!dbPromise) dbPromise = new Promise(resolve => {
      const fallback = () => { temporary = true; resolve(null); };
      try {
        const request = global.indexedDB.open('molecule-studio-results', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('structures', {keyPath:'id'});
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); dbPromise = null; };
          resolve(db);
        };
        request.onerror = fallback;
      } catch { fallback(); }
    });
    return dbPromise;
  }
  function transaction(db, mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('structures', mode);
      let value;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error || Error('計算結果の保存処理を中断しました。'));
      try { run(tx.objectStore('structures'), result => { value = result; }); }
      catch (err) { tx.abort(); reject(err); }
    });
  }
  async function all() {
    const db = await open();
    const rows = db ? await transaction(db,'readonly',(s,done) => {
      s.getAll().onsuccess = e => done(e.target.result);
    }) : [];
    const records = new Map(rows.map(row => [row.id, MV.ResultArchive.normalize(row)]));
    for (const [id, row] of volatile) if (!records.has(id)) records.set(id, row);
    return Array.from(records.values());
  }
  async function count() {
    const db = await open();
    if (!db || volatile.size) return (await all()).length;
    return transaction(db,'readonly',(s,done) => { s.count().onsuccess = e => done(e.target.result); });
  }
  // Preserve local names on repeat import, but never present stale coordinates
  // as the content of a different file sharing a record ID.
  function matches(a,b) {
    return ['groupId','mode','role','index','engine','method','charge','multiplicity','energyEV','biasEV','totalEV',
      'symbols','atomIds','positions','cell','bonds','formalCharges','converged','reason'].every(k =>
      a[k]===b[k] || JSON.stringify(a[k])===JSON.stringify(b[k]));
  }
  async function add(records,{importing=false}={}) {
    const clean = records.map(r => MV.ResultArchive.normalize(r));
    const db = await open();
    let inserted = 0, conflict = false;
    const collision = () => Error('同じIDで内容の異なる構造があります。一覧は変更していません。');
    if (importing) for (const row of clean) {
      if (volatile.has(row.id) && !matches(volatile.get(row.id),row)) throw collision();
    }
    if (db) {
      try {
        await transaction(db,'readwrite',s => {
          for (const row of clean) {
            if (volatile.has(row.id)) continue;
            const request = importing ? s.get(row.id) : s.getKey(row.id);
            request.onsuccess = e => {
              if (e.target.result === undefined) { s.add(row); inserted++; }
              else if (importing && !matches(e.target.result,row)) {
                conflict=true;
                s.transaction.abort();
              }
            };
          }
        });
        if (inserted) notify();
        return inserted;
      } catch {
        if (conflict) throw collision();
        // A quota error aborts the entire transaction, including earlier writes.
        temporary = true;
        inserted = 0;
      }
    }
    const known = db ? new Map((await all()).map(r=>[r.id,r])) : volatile;
    if (importing) for (const row of clean) {
      if (known.has(row.id) && !matches(known.get(row.id),row)) throw collision();
    }
    for (const row of clean) {
      if (!known.has(row.id) && !volatile.has(row.id)) { volatile.set(row.id,row); inserted++; }
    }
    if (inserted) notify(false);
    return inserted;
  }
  async function remove(ids) {
    const db = await open();
    if (db) await transaction(db,'readwrite',s => { for (const id of ids) s.delete(id); });
    for (const id of ids) volatile.delete(id);
    notify();
  }
  async function rename(id, title) {
    if (volatile.has(id)) volatile.get(id).title = title;
    else {
      const db = await open();
      const found = db && await transaction(db,'readwrite',(s,done) => {
        s.get(id).onsuccess = e => {
          const row = e.target.result;
          if (row) { s.put({...row, title}); done(true); }
        };
      });
      if (!found) throw Error('この構造は既に一覧から削除されました。');
    }
    notify();
  }
  MV.ResultStore = {all, add, count, remove, rename, temporary:()=>temporary, onChange:f=>listeners.add(f)};
})(window);
