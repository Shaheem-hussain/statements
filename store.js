(function () {
  'use strict';
  let dbp;
  function open() {
    return dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('spend', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  async function run(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode), s = t.objectStore('kv'), out = fn(s);
      t.oncomplete = () => res(out && out.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  window.PwaStore = {
    async all() {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('kv', 'readonly'), s = t.objectStore('kv'), out = [];
        const c = s.openCursor();
        c.onsuccess = () => { const x = c.result; if (x) { out.push({ id: x.key, data: x.value }); x.continue(); } else res(out); };
        c.onerror = () => rej(c.error);
      });
    },
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => run('readwrite', (s) => s.put(v, k)),
    del: (k) => run('readwrite', (s) => s.delete(k)),
  };
})();
