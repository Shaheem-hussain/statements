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
  // Only issuers the parser supports (sender or text): AMEX, SBI, DIB, Emirates Islamic, ENBD noon/LuLu/account.
  const KEYS = 'from:(i.statement@dib.ae OR statement@emiratesnbd.com OR estatement@emiratesislamic.ae OR statement@americanexpress.ae OR americanexpress OR aexp OR sbicard OR dib.ae OR dubaiislamic OR emiratesislamic OR emiratesnbd OR enbd) OR "american express" OR "sbi card" OR "dubai islamic" OR "emirates islamic" OR "emirates nbd" OR noon OR lulu';
  const SKIP = /payit/i; // wallet statements are not tracked
  // Calls onFile({name,key,buf,from,date}) for each PDF attachment not listed in seen.
  async function fetchPdfs(tok, opts) {
    const q = 'has:attachment filename:pdf (' + KEYS + ') newer_than:' + opts.days + 'd';
    let ids = [], page = '';
    do {
      const r = await api('/messages?maxResults=50&q=' + encodeURIComponent(q) + (page ? '&pageToken=' + page : ''), tok);
      ids = ids.concat((r.messages || []).map((m) => m.id)); page = r.nextPageToken;
    } while (page && ids.length < 1000);
    let n = 0;
    const log = []; // one row per PDF (or per email without one): what happened to it
    for (const id of ids) {
      const m = await api('/messages/' + id + '?format=full', tok);
      const from = hdr(m, 'from'), subject = hdr(m, 'subject'), date = +m.internalDate || 0;
      const parts = pdfParts(m.payload, []);
      if (!parts.length) log.push({ date, from, subject, file: '(no PDF attached)', result: 'ignored' });
      for (const p of parts) {
        const row = { date, from, subject, file: p.filename, result: '' };
        log.push(row);
        if (SKIP.test(p.filename) || SKIP.test(from)) { row.result = 'skipped (Payit)'; continue; }
        const key = id + ':' + p.filename + ':' + (p.body.size || 0);
        if (opts.seen[key]) { row.result = 'already read'; continue; }
        const d = p.body.data ? p.body.data : (await api('/messages/' + id + '/attachments/' + p.body.attachmentId, tok)).data;
        n++;
        row.result = (await opts.onFile({ name: p.filename, key, buf: toBuf(d), from, date })) || 'read';
      }
    }
    return { messages: ids.length, files: n, log };
  }
  // Lists emails matching q with their attachment names (any type), for finding out why a statement is missing.
  async function probe(tok, q) {
    const ids = []; // emails with attachments first, so promotional mail from the same sender cannot push statements out of the 30
    for (const qq of [q + ' has:attachment', q]) {
      const r = await api('/messages?maxResults=30&q=' + encodeURIComponent(qq), tok);
      for (const x of r.messages || []) if (ids.length < 30 && !ids.some((y) => y.id === x.id)) ids.push(x);
    }
    const rows = [];
    for (const x of ids) {
      const m = await api('/messages/' + x.id + '?format=full', tok), files = [];
      (function walk(p) { if (p.filename) files.push(p.filename); (p.parts || []).forEach(walk); })(m.payload);
      rows.push({ id: x.id, date: +m.internalDate || 0, from: hdr(m, 'from'), subject: hdr(m, 'subject'), files, pdfs: pdfParts(m.payload, []).map((p) => ({ name: p.filename, attId: p.body.attachmentId, data: p.body.data })) });
    }
    return rows;
  }
  async function getPdf(tok, id, f) { // f = {attId, data}
    return toBuf(f.data ? f.data : (await api('/messages/' + id + '/attachments/' + f.attId, tok)).data);
  }
  function hdr(m, name) { return ((m.payload.headers || []).find((x) => x.name.toLowerCase() === name) || {}).value || ''; }
  window.PwaGmail = { fetchPdfs, probe, getPdf };
})();
