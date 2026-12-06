/* Sync between devices through a private file in the user's own Google Drive (app-data folder). */
(function () {
  'use strict';
  const NAME = 'statements-data.json', API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';
  const MAPS = ['rules', 'paid', 'names', 'seen'];
  let meta = { t: {}, d: {}, base: {}, rmod: '', dirty: true, last: 0 };
  const now = () => Date.now();
  const canon = (x) => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce((o, key) => { o[key] = v[key]; return o; }, {}) : v));
  const same = (a, b) => canon(a) === canon(b);

  function load(m) { if (m) meta = Object.assign(meta, m); }
  function persist() { if (api.onMeta) api.onMeta(meta); }
  function stamp(k) { meta.t[k] = now(); delete meta.d[k]; meta.dirty = true; }
  function gone(k) { meta.t[k] = now(); meta.d[k] = 1; meta.dirty = true; }

  // Called when the app saves a map or a statement, so each change carries its own time.
  function noteMap(id, map) {
    if (MAPS.indexOf(id) < 0) return;
    const base = meta.base[id] || {}, cur = map || {};
    Object.keys(cur).forEach((k) => { if (!same(cur[k], base[k])) stamp(id + '|' + k); });
    Object.keys(base).forEach((k) => { if (!(k in cur)) gone(id + '|' + k); });
    meta.base[id] = JSON.parse(JSON.stringify(cur));
    persist();
  }
  function noteStatement(id) { stamp('st|' + id); persist(); }
  function noteRemoved(id) { gone('st|' + id); persist(); }

  async function call(url, tok, opt) {
    const r = await fetch(url, Object.assign({ headers: { Authorization: 'Bearer ' + tok } }, opt));
    if (r.status === 401 || r.status === 403) throw new Error('Drive access is not allowed yet. Press "Sync now" to approve it.');
    if (!r.ok) throw new Error('Google Drive returned ' + r.status);
    return r;
  }
  async function find(tok) {
    const q = encodeURIComponent("name='" + NAME + "'");
    const r = await (await call(API + '/files?spaces=appDataFolder&q=' + q + '&fields=files(id,modifiedTime)', tok)).json();
    return (r.files || [])[0] || null;
  }

  // io: { maps(): {rules,paid,names,seen}, setMap(id,obj), statements(): [], putStatement(st), delStatement(id) }
  async function run(tok, io, force) {
    const file = await find(tok);
    if (file && !force && !meta.dirty && file.modifiedTime === meta.rmod) return { changed: 0, skipped: true };
    let remote = { maps: {}, st: {} };
    if (file) { const j = await (await call(API + '/files/' + file.id + '?alt=media', tok)).json(); remote = { maps: j.maps || {}, st: j.st || {} }; }
    let pulled = 0;
    const out = { v: 1, maps: {}, st: {}, updated: now() };

    const maps = io.maps();
    MAPS.forEach((id) => {
      const local = maps[id] || {}, rem = remote.maps[id] || {}, res = {}, next = {};
      const keys = new Set(Object.keys(local).concat(Object.keys(rem), Object.keys(meta.d).filter((k) => k.indexOf(id + '|') === 0).map((k) => k.slice(id.length + 1))));
      keys.forEach((k) => {
        const mk = id + '|' + k, lt = meta.t[mk] || 0, r = rem[k];
        const le = { v: local[k], t: lt, d: !(k in local) };
        let w = le;
        if (r && (r.t > lt || (r.t === lt && !!r.d !== le.d))) w = r;
        if (w === r && r) { if (!same(r.v, local[k]) || !!r.d !== !(k in local)) pulled++; meta.t[mk] = r.t; if (r.d) meta.d[mk] = 1; else delete meta.d[mk]; }
        res[k] = w.d ? { d: 1, t: w.t } : { v: w.v, t: w.t };
        if (!w.d) next[k] = w.v;
      });
      out.maps[id] = res;
      if (!same(next, local)) { io.setMap(id, next); }
      meta.base[id] = JSON.parse(JSON.stringify(next));
    });

    const local = {}; io.statements().forEach((s) => { local[s.id] = s; });
    const ids = new Set(Object.keys(local).concat(Object.keys(remote.st), Object.keys(meta.d).filter((k) => k.indexOf('st|') === 0).map((k) => k.slice(3))));
    ids.forEach((id) => {
      const mk = 'st|' + id, lt = meta.t[mk] || 0, l = local[id], r = remote.st[id];
      const lGone = !l;
      if (r && (r.t > lt || (r.t === lt && !!r.d !== lGone))) {
        meta.t[mk] = r.t;
        if (r.d) { if (l) { io.delStatement(id); pulled++; } meta.d[mk] = 1; out.st[id] = { d: 1, t: r.t }; }
        else { if (!l || !same(l, r.data)) { io.putStatement(r.data); pulled++; } delete meta.d[mk]; out.st[id] = { t: r.t, data: r.data }; }
      } else if (l) out.st[id] = { t: lt, data: l };
      else if (meta.d[mk]) out.st[id] = { d: 1, t: lt };
    });

    const body = JSON.stringify(out);
    let pushed = false, mod = file ? file.modifiedTime : '';
    if (!file || !same({ maps: out.maps, st: out.st }, { maps: remote.maps, st: remote.st })) {
      const meta0 = file ? null : { name: NAME, parents: ['appDataFolder'] };
      let res;
      if (file) res = await call(UP + '/files/' + file.id + '?uploadType=media&fields=id,modifiedTime', tok, { method: 'PATCH', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body });
      else {
        const b = '----sync' + now();
        const mp = '--' + b + '\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify(meta0) + '\r\n--' + b + '\r\nContent-Type: application/json\r\n\r\n' + body + '\r\n--' + b + '--';
        res = await call(UP + '/files?uploadType=multipart&fields=id,modifiedTime', tok, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'multipart/related; boundary=' + b }, body: mp });
      }
      mod = (await res.json()).modifiedTime || ''; pushed = true;
    }
    meta.rmod = mod; meta.dirty = false; meta.last = now(); persist();
    return { changed: pulled, pushed, statements: Object.keys(out.st).filter((k) => !out.st[k].d).length };
  }

  const api = { load, run, noteMap, noteStatement, noteRemoved, meta: () => meta, onMeta: null };
  window.PwaSync = api;
})();
