#!/usr/bin/env node
// Local helper: opens a DIB e-statement link, enters the password, returns the PDF.
// Run: node local/dib-service.js   (Node 18+, no installs). Listens on 127.0.0.1 only.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = +process.env.PORT || 8787;
const ORIGINS = (process.env.ORIGINS || 'https://shaheem-hussain.github.io,http://localhost:8000,http://127.0.0.1:8000').split(',');
const HOST = 'istatement.dib.ae';
const UA = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36';

function cookies(res, jar) {
  (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => { const kv = c.split(';')[0]; jar[kv.split('=')[0]] = kv; });
  return Object.values(jar).join('; ');
}

// Finds the PDF inside the page the bank returns: embedded base64, a data link, or a linked file.
async function findPdf(html, base, jar) {
  const b64 = html.match(/JVBERi0[A-Za-z0-9+/=\\]{200,}/);
  if (b64) return Buffer.from(b64[0].replace(/\\/g, ''), 'base64');
  const links = Array.from(html.matchAll(/(?:href|src|data-href|data-url)\s*=\s*["']([^"']+)["']/gi)).map((m) => m[1]).filter((u) => !/^(data:image|javascript|#|mailto)/i.test(u) && /pdf|download|resource|attachment|doc/i.test(u));
  for (const u of links) {
    const url = new URL(u.replace(/&amp;/g, '&'), base);
    if (url.hostname !== HOST) continue;
    const r = await fetch(url, { headers: { 'user-agent': UA, cookie: cookies({ headers: new Headers() }, jar) } });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.slice(0, 5).toString() === '%PDF-') return buf;
  }
  return null;
}

async function getStatement(link, password) {
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.hostname !== HOST || !url.pathname.startsWith('/DepositoryDirect/')) throw Object.assign(new Error('Not a DIB statement link'), { code: 400 });
  const jar = {};
  const r1 = await fetch(url, { headers: { 'user-agent': UA } });
  const ck = cookies(r1, jar);
  const form = await r1.text();
  const action = (form.match(/<form[^>]*action="([^"]+)"/i) || [])[1] || '/DepositoryDirect/L/doc';
  const hidden = Array.from(form.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)).map((m) => [(m[0].match(/name="([^"]*)"/) || [])[1], (m[0].match(/value="([^"]*)"/) || [])[1] || '']).filter((x) => x[0]);
  const body = new URLSearchParams(hidden.concat([['password', password]]));
  const r2 = await fetch(new URL(action, url), { method: 'POST', body, redirect: 'follow', headers: { 'user-agent': UA, cookie: ck, 'content-type': 'application/x-www-form-urlencoded', referer: url.href } });
  cookies(r2, jar);
  const ct = r2.headers.get('content-type') || '';
  const buf = Buffer.from(await r2.arrayBuffer());
  if (buf.slice(0, 5).toString() === '%PDF-') return buf;
  const html = buf.toString('utf8');
  if (/enter password|name="password"/i.test(html) && !/JVBERi0/.test(html)) throw Object.assign(new Error('Password not accepted'), { code: 401 });
  const pdf = await findPdf(html, r2.url, jar);
  if (pdf) return pdf;
  const dir = path.join(__dirname, 'debug'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'last-dib-response.html'), html);
  throw Object.assign(new Error('PDF not found in the page (' + ct + '). Saved local/debug/last-dib-response.html for inspection.'), { code: 502 });
}

function handler(req, res) {
  const o = req.headers.origin;
  const cors = { 'access-control-allow-origin': ORIGINS.includes(o) ? o : ORIGINS[0], 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true', vary: 'origin' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (o && !ORIGINS.includes(o)) { res.writeHead(403, cors); return res.end('origin not allowed'); }
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { ...cors, 'content-type': 'application/json' }); return res.end('{"ok":true,"service":"dib"}'); }
  if (req.method === 'POST' && req.url === '/dib') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      try {
        const { url, password } = JSON.parse(raw || '{}');
        if (!url || !password) throw Object.assign(new Error('url and password are required'), { code: 400 });
        const pdf = await getStatement(url, password);
        console.log(new Date().toISOString(), 'delivered a statement,', pdf.length, 'bytes');
        res.writeHead(200, { ...cors, 'content-type': 'application/pdf' }); res.end(pdf);
      } catch (e) {
        console.log(new Date().toISOString(), 'failed:', e.message);
        res.writeHead(e.code || 500, { ...cors, 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  res.writeHead(404, cors); res.end();
}
module.exports = { getStatement, findPdf };
if (require.main === module) http.createServer(handler).listen(PORT, '127.0.0.1', () => console.log('DIB helper listening on http://127.0.0.1:' + PORT + ' (Ctrl+C to stop)'));
