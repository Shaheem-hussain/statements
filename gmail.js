(function () {
  'use strict';
  const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
  async function api(path, tok) {
    const r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + tok } });
    if (r.status === 401 || r.status === 403) throw new Error('Gmail refused access. Sign in again and allow read-only Gmail access.');
    if (!r.ok) throw new Error('Gmail returned ' + r.status);
    return r.json();
  }
  function toBuf(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  function pdfParts(p, out) {
    if (p.filename && /\.pdf$/i.test(p.filename) && p.body && (p.body.attachmentId || p.body.data)) out.push(p);
    (p.parts || []).forEach((c) => pdfParts(c, out));
    return out;
  }
  const SKIP = /payit/i; // wallet statements are not tracked
  // Calls onFile({name,key,buf,from,date}) for each PDF attachment not listed in seen.
  async function fetchPdfs(tok, opts) {
    const q = 'has:attachment filename:pdf (statement OR estatement OR e-statement OR bill OR card OR amex OR "american express" OR sbi OR noon OR lulu OR emirates OR enbd OR dubai) newer_than:' + opts.days + 'd';
    let ids = [], page = '';
    do {
      const r = await api('/messages?maxResults=50&q=' + encodeURIComponent(q) + (page ? '&pageToken=' + page : ''), tok);
      ids = ids.concat((r.messages || []).map((m) => m.id)); page = r.nextPageToken;
    } while (page && ids.length < 200);
    let n = 0;
    for (const id of ids) {
      const m = await api('/messages/' + id + '?format=full', tok);
      const from = ((m.payload.headers || []).find((x) => x.name.toLowerCase() === 'from') || {}).value || '';
      for (const p of pdfParts(m.payload, [])) {
        if (SKIP.test(p.filename) || SKIP.test(from)) continue;
        const key = id + ':' + p.filename + ':' + (p.body.size || 0);
        if (opts.seen[key]) continue;
        const d = p.body.data ? p.body.data : (await api('/messages/' + id + '/attachments/' + p.body.attachmentId, tok)).data;
        n++;
        await opts.onFile({ name: p.filename, key, buf: toBuf(d), from, date: +m.internalDate || 0 });
      }
    }
    return { messages: ids.length, files: n };
  }
  window.PwaGmail = { fetchPdfs };
})();
