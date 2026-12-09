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
  // Statement senders only; tax invoices, notifications and on-demand copies are skipped.
  const KEYS = 'from:(statement@emiratesnbd.com OR estatement@emiratesislamic.ae OR e-statement@americanexpress.ae OR statements@sbicard.com OR i.statement@dib.ae OR alerts@sib.bank.in OR alerts@sib.co.in)'; // exact statement senders only
  const NOT = '-subject:("transfer advice" OR "booking confirmation" OR "tax invoice")'; // same sender, not statements
  const SKIP = /payit|TTadvice|SwiftMessage/i; // wallet statements are not tracked
  const DIB_LINK = /https:\/\/istatement\.dib\.ae\/DepositoryDirect\/\?ID=[^"'<>\s]+/i;
  function bodies(p, out) { // decoded text of every html or plain part
    if (/^text\/(html|plain)$/.test(p.mimeType || '') && p.body && p.body.data) out.push(new TextDecoder().decode(new Uint8Array(toBuf(p.body.data))));
    (p.parts || []).forEach((c) => bodies(c, out));
    return out;
  }
  function dibLink(p) { // the "click here" link in a DIB e-statement email, also when a tracker wraps it
    for (const t of bodies(p, [])) {
      let u = t.replace(/&amp;/g, '&').replace(/=\r?\n/g, '');
      for (let k = 0; k < 2; k++) { const m = u.match(DIB_LINK); if (m) return m[0].split("&")[0]; try { u = decodeURIComponent(u); } catch (e) { break; } }
    }
    return null;
  }
  function linkHosts(p) { // for the debug search: where the links in an email point
    const hosts = {};
    bodies(p, []).forEach((t) => (t.match(/https?:\/\/[^\/"'<>\s]+/gi) || []).forEach((u) => { hosts[u.replace(/^https?:\/\//i, '').toLowerCase()] = 1; }));
    return Object.keys(hosts).slice(0, 8);
  }
  // Calls onFile({name,key,buf,from,date}) for each PDF attachment not listed in seen.
  async function fetchPdfs(tok, opts) {
    const q = (opts.onDibLink ? '{(has:attachment filename:pdf ' + KEYS + ') from:i.statement@dib.ae}' : 'has:attachment filename:pdf (' + KEYS + ')') + ' ' + NOT + ' newer_than:' + opts.days + 'd';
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
      if (opts.onDibLink && /i\.statement@dib\.ae/i.test(from)) {
        const link = dibLink(m.payload);
        if (link) {
          const row = { date, from, subject, file: '(DIB statement link)', result: '' }; log.push(row);
          const key = id + ':dib-link';
          if (opts.seen[key]) row.result = 'already read';
          else { n++; row.result = (await opts.onDibLink({ url: link, key, date, from })) || 'read'; }
          if (!parts.length) continue;
        }
      }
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
      rows.push({ id: x.id, date: +m.internalDate || 0, from: hdr(m, 'from'), subject: hdr(m, 'subject'), files, dibLink: dibLink(m.payload), hosts: /dib\.ae/i.test(hdr(m, 'from')) ? linkHosts(m.payload) : [], pdfs: pdfParts(m.payload, []).map((p) => ({ name: p.filename, attId: p.body.attachmentId, data: p.body.data })) });
    }
    return rows;
  }
  async function getPdf(tok, id, f) { // f = {attId, data}
    return toBuf(f.data ? f.data : (await api('/messages/' + id + '/attachments/' + f.attId, tok)).data);
  }
  function hdr(m, name) { return ((m.payload.headers || []).find((x) => x.name.toLowerCase() === name) || {}).value || ''; }
  window.PwaGmail = { fetchPdfs, probe, getPdf };
})();
