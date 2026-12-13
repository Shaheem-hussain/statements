/* Statement parsers: pdf.js text -> normalized statements. Works in Node and the browser. */
(function (root) {
  'use strict';
  const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (y, m, d) => y + '-' + pad(m + 1) + '-' + pad(d);
  const num = (s) => parseFloat(String(s).replace(/,/g, ''));
  const r2 = (x) => Math.round(x * 100) / 100;
  const yy = (y) => (y < 100 ? 2000 + y : y);
  const dmy = (s) => { const [d, m, y] = s.split('/').map(Number); return iso(yy(y), m - 1, d); };
  const dMonY = (d, mon, y) => iso(yy(+y), MON[mon.toUpperCase().slice(0, 3)], +d);
  const AMT = '([\\d,]+\\.\\d{2})';

  /* ---------- text extraction ---------- */
  function groupLines(items, tol) {
    tol = tol || 3;
    const rows = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) <= tol);
      if (!row) { row = { y, cells: [] }; rows.push(row); }
      row.cells.push({ x, w: it.width, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    return rows.map((r) => {
      r.cells.sort((a, b) => a.x - b.x);
      let out = '', end = null;
      for (const c of r.cells) {
        if (end !== null && c.x - end > 1.5) out += ' ';
        out += c.s; end = c.x + c.w;
      }
      return out.replace(/\s+/g, ' ').trim();
    });
  }
  async function extractPages(pdfjs, data, password) {
    const task = pdfjs.getDocument({ data, password, useSystemFonts: true, disableFontFace: true, isEvalSupported: false });
    try {
      const doc = await task.promise;
      const pages = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const tc = await (await doc.getPage(p)).getTextContent();
        pages.push(groupLines(tc.items));
      }
      return pages;
    } finally { try { await task.destroy(); } catch (e) {} }
  }

  /* ---------- helpers ---------- */
  function nearestDate(day, mon, refIso) {
    const ref = new Date(refIso + 'T00:00:00Z'), ry = ref.getUTCFullYear();
    let best = null, bd = Infinity;
    for (const y of [ry - 1, ry, ry + 1]) {
      const d = new Date(Date.UTC(y, MON[mon], +day));
      const diff = Math.abs(d - ref);
      if (diff < bd) { bd = diff; best = d; }
    }
    return iso(best.getUTCFullYear(), best.getUTCMonth(), best.getUTCDate());
  }
  // Passes if any (expected, got) pair matches; reports the closest pair.
  function chkAny(name, pairs, tol) {
    tol = tol === undefined ? 0.011 : tol;
    const best = pairs.slice().sort((a, b) => Math.abs(a[0] - a[1]) - Math.abs(b[0] - b[1]))[0];
    return { name, expected: r2(best[0]), got: r2(best[1]), ok: Math.abs(best[0] - best[1]) <= tol };
  }
  function chk(name, expected, got, tol) {
    tol = tol === undefined ? 0.011 : tol;
    return { name, expected: r2(expected), got: r2(got), ok: Math.abs(expected - got) <= tol };
  }
  const sum = (a) => r2(a.reduce((s, x) => s + x, 0));
  function hash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

  const CITIES = ['ABU DHABI', 'DUBAI', 'SHARJAH', 'AJMAN', 'MUWAILEH', 'RAS AL KHAIMAH', 'FUJAIRAH', 'AL AIN', 'UMM AL QUWAIN', 'DUBAI SOUTH'];
  function cleanMerchant(desc) {
    let s = desc.replace(/\s+/g, ' ').trim().replace(/^M s /i, '').replace(/:AE$/, '');
    s = s.replace(/ (ARE|IN)$/, '');
    for (const c of CITIES.sort((a, b) => b.length - a.length)) {
      if (s.endsWith(' ' + c)) { s = s.slice(0, -c.length - 1); break; }
    }
    return s.trim();
  }

  const CARDS = {
    enbd_noon: { name: 'ENBD noon', ccy: 'AED', color: '#f5c518' },
    enbd_lulu: { name: 'ENBD LuLu', ccy: 'AED', color: '#1a9e5c' },
    ei: { name: 'Emirates Islamic', ccy: 'AED', color: '#8a2be2' },
    dib: { name: 'DIB', ccy: 'AED', color: '#0b7a75' },
    amex: { name: 'AMEX Gold', ccy: 'AED', color: '#b08d3c' },
    sbi: { name: 'SBI', ccy: 'INR', color: '#1c6fd1' },
    enbd_account: { name: 'ENBD Account', ccy: 'AED', color: '#e0301e' },
    sib_nre: { name: 'SIB NRE', ccy: 'INR', color: '#0f8a8a' },
    sib_nro: { name: 'SIB NRO', ccy: 'INR', color: '#9a6b2f' },
  };

  /* ---------- issuer detection ---------- */
  function detect(txt) {
    if (/SIBL\d{7}/.test(txt) && /STATEMENT OF ACCOUNT FOR THE PERIOD/i.test(txt)) { if (/TYPE: ?SAVINGS BANK ?- ?NRO/i.test(txt)) return 'sib_nro'; if (/TYPE: ?SAVINGS BANK ?- ?NRE/i.test(txt)) return 'sib_nre'; }
    if (/American Express/i.test(txt)) return 'amex';
    if (/SBI Card|GSTIN of SBI/i.test(txt)) return 'sbi';
    if (/Dubai Islamic Bank/i.test(txt)) return 'dib';
    if (/Statement of Card Account/i.test(txt) && /Emirates Islamic/i.test(txt)) return 'ei';
    if (/Credit Card Statement/i.test(txt) && /noon One/i.test(txt)) return 'enbd_noon';
    if (/Credit Card Statement/i.test(txt) && /LuLu/i.test(txt)) return 'enbd_lulu';
    if (/BROUGHT FORWARD/i.test(txt) && /Statement of Account/i.test(txt)) return 'enbd_account';
    if (/^\d{2}\/\d{2}\/\d{4} BROUGHT FORWARD/m.test(txt) && /Statement Details/.test(txt) && /Emirates NBD/i.test(txt)) return 'enbd_account'; // newer e-statement layout
    return null;
  }

  /* ---------- ENBD credit cards (noon, LuLu) ---------- */
  function parseEnbdCard(L, key) {
    const txt = L.join('\n');
    const last4 = txt.match(/(\d{4}) XXXX XXXX (\d{4})/)[2];
    const per = txt.match(/(\d{2})-([A-Za-z]{3})-(\d{2}) to (\d{2})-([A-Za-z]{3})-(\d{2})/);
    const from = dMonY(per[1], per[2], per[3]);
    let to = dMonY(per[4], per[5], per[6]);
    const hm = L.map((l) => l.match(new RegExp('^([\\d,]+(?:\\.\\d{2})?) ' + AMT + ' (\\d{2}/\\d{2}/\\d{4}) (\\d{2}/\\d{2}/\\d{4}) ' + AMT + '$'))).find(Boolean);
    const sm = L.map((l) => l.match(new RegExp('^' + AMT + ' ' + AMT + ' ' + AMT + ' ' + AMT + ' ' + AMT + ' ' + AMT + '$'))).find(Boolean);
    const summary = {
      limit: num(hm[1]), available: num(hm[2]), stmtDate: dmy(hm[3]), dueDate: dmy(hm[4]), minDue: num(hm[5]),
      prevDue: num(sm[1]), purchases: num(sm[2]), interest: num(sm[3]), payments: num(sm[4]), totalDue: num(sm[5]), balance: num(sm[6]),
    };
    if (Math.abs(Date.parse(to) - Date.parse(summary.stmtDate)) > 7 * 864e5) to = summary.stmtDate; // bank prints a wrong year in the period line sometimes
    const txns = [], plans = [];
    for (let i = 0; i < L.length; i++) {
      let m = L[i].match(new RegExp('^(\\d{2}/\\d{2}/\\d{4}) (\\d{2}/\\d{2}/\\d{4}) (.+?) ' + AMT + '(CR)?$'));
      if (m) {
        const desc = m[3], credit = !!m[5];
        txns.push({
          date: dmy(m[1]), postDate: dmy(m[2]), desc, amount: num(m[4]), dir: credit ? 'C' : 'D',
          type: /PAYMENT RECEIVED/i.test(desc) ? 'payment' : /^LOC-/.test(desc) ? 'loan' : /FEE|CHARGE|VAT|INTEREST/i.test(desc) ? 'fee' : 'purchase', // LOC = loan principal, not a purchase
        });
        continue;
      }
      m = L[i].match(new RegExp('^(\\d{2}/\\d{2}/\\d{4}) INSTALLMENT PLAN EMI \\((\\d+)/(\\d+)\\) ' + AMT + '$'));
      if (m) {
        const nxt = L.slice(i + 1, i + 4).join(' ');
        const orig = (nxt.match(/LOC-\S+ ([\d,.]+)/) || [])[1];
        const rem = (nxt.match(/Remaining Principle Balance ([\d,]+\.\d{2})/) || [])[1];
        const plan = { start: dmy(m[1]), k: +m[2], n: +m[3], emi: num(m[4]), original: orig ? num(orig) : null, remaining: rem ? num(rem) : null };
        plans.push(plan);
        txns.push({ date: to, postDate: to, desc: 'INSTALLMENT PLAN EMI (' + m[2] + '/' + m[3] + ')', amount: plan.emi, dir: 'D', type: 'installment', planStart: plan.start });
      }
    }
    const debits = txns.filter((t) => t.dir === 'D'), credits = txns.filter((t) => t.dir === 'C');
    const checks = [
      chkAny('Debits match statement purchases', [
        [summary.purchases, sum(debits.filter((t) => t.type !== 'loan').map((t) => t.amount))],
        [summary.purchases, sum(debits.filter((t) => t.type !== 'loan' && t.type !== 'fee').map((t) => t.amount))]]),
      chk('Credits match statement payments', summary.payments, sum(credits.map((t) => t.amount))),
      // available can be lower than limit - balance when card authorisations are pending
      { name: 'Available <= limit - balance (pending authorisations lower it)', expected: r2(summary.limit - summary.balance), got: r2(summary.available), ok: summary.available <= summary.limit - summary.balance + 0.011 },
    ];
    return { cardKey: key, last4, refs: [last4], period: { from, to }, summary, txns, plans, checks };
  }

  /* ---------- Emirates Islamic ---------- */
  function parseEI(L) {
    const txt = L.join('\n');
    const acct = txt.match(/Card Account Number\.?: (\d{4}) XXXX XXXX (\d{4})/);
    const prim = txt.match(/PRIMARY CARD NO:\d{4}X+(\d{4})/);
    const f = txt.match(/From: (\d{1,2})(?:st|nd|rd|th) ([A-Za-z]{3}) (\d{4})/), t = txt.match(/To: (\d{1,2})(?:st|nd|rd|th) ([A-Za-z]{3}) (\d{4})/);
    const from = dMonY(f[1], f[2], f[3]), to = dMonY(t[1], t[2], t[3]);
    const hm = L.map((l) => l.match(new RegExp('^' + AMT + ' ' + AMT + ' ' + AMT + ' (\\d{2}/\\d{2}/\\d{2}) ' + AMT + ' ' + AMT + ' ' + AMT + '$'))).find(Boolean);
    const open = txt.match(new RegExp('OPENING BALANCE ' + AMT));
    const summary = { limit: num(hm[1]), available: num(hm[2]), minDue: num(hm[3]), dueDate: dmy(hm[4]), totalDue: num(hm[5]), otherCharges: num(hm[6]), balance: num(hm[7]), opening: open ? num(open[1]) : 0, stmtDate: to };
    const txns = [];
    for (const l of L) {
      const m = l.match(new RegExp('^(\\d{2}) ([A-Z]{3}) (\\d{2}) ([A-Z]{3}) (.+?) ' + AMT + '(CR)?$'));
      if (!m || !(m[2] in MON) || !(m[4] in MON)) continue;
      const desc = m[5];
      txns.push({
        postDate: nearestDate(m[1], m[2], to), date: nearestDate(m[3], m[4], to), desc, amount: num(m[6]), dir: m[7] ? 'C' : 'D',
        type: /PAYMENT RECEIVED/i.test(desc) ? 'payment' : /FEE|CHARGE|VAT|PROFIT/i.test(desc) ? 'fee' : 'purchase',
      });
    }
    const deb = sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount)), cre = sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount));
    const checks = [chkAny('Opening - credits + debits (+ charges) = balance', [[summary.balance, summary.opening - cre + deb], [summary.balance, summary.opening - cre + deb + summary.otherCharges]])];
    return { cardKey: 'ei', last4: acct[2], refs: [acct[2], prim ? prim[1] : null].filter(Boolean), period: { from, to }, summary, txns, plans: [], checks };
  }

  /* ---------- DIB ---------- */
  function parseDIB(L) {
    const txt = L.join('\n');
    const last4 = txt.match(/\d{6}X{6}(\d{4})/)[1];
    const h1 = L.map((l) => l.match(new RegExp('^(\\d{2}/\\d{2}/\\d{4}) ' + AMT + ' ' + AMT + ' ' + AMT + ' (\\d{2}/\\d{2}/\\d{4}) ' + AMT + '$'))).find(Boolean);
    const h2 = L.map((l) => l.match(new RegExp('^' + AMT + ' ' + AMT + ' ' + AMT + ' ' + AMT + ' ' + AMT + '$'))).find(Boolean);
    const summary = {
      stmtDate: dmy(h1[1]), limit: num(h1[2]), totalDue: num(h1[3]), minDue: num(h1[4]), dueDate: dmy(h1[5]), overdue: num(h1[6]),
      prevBalance: num(h2[1]), usage: num(h2[2]), payments: num(h2[3]), available: num(h2[4]), availableCash: num(h2[5]),
    };
    summary.balance = summary.totalDue;
    const txns = [], plans = [];
    const rowRe = new RegExp('^(\\d{2}/\\d{2}/\\d{4}) (\\d{2}/\\d{2}/\\d{4}) (\\d+) (.*?)\\s?' + AMT + '(?: (CR))?$');
    for (let i = 0; i < L.length; i++) {
      const m = L[i].match(rowRe);
      if (!m) continue;
      let desc = m[4].trim();
      if (!desc) { // EPP rows wrap: description sits on the lines around the numbers
        desc = (L[i - 1] || '') + ' ' + (L[i + 1] && !rowRe.test(L[i + 1]) ? L[i + 1] : '');
      }
      desc = desc.replace(/\s+/g, ' ').trim();
      const credit = !!m[6];
      let type = 'purchase';
      if (/PAYMENT RECEIVED/i.test(desc)) type = 'payment';
      else if (/Salam Delivery/i.test(desc) || /Discretionary Reward/i.test(desc)) type = 'salam';
      else if (/EPP Installment/i.test(desc)) type = 'installment';
      else if (/Rev of Rew|FEE|CHARGE/i.test(desc)) type = 'fee';
      const t = { postDate: dmy(m[1]), date: dmy(m[2]), ref: m[3], desc, amount: num(m[5]), dir: credit ? 'C' : 'D', type };
      txns.push(t);
      const ep = desc.match(/EPP Installment \((\d+)\/(\d+)\) for transaction of ([\d,.]+)/);
      if (ep) plans.push({ k: +ep[1], n: +ep[2], emi: t.amount, original: num(ep[3]), remaining: null, label: 'EPP ' + (desc.match(/reference no\. (\d+)/) || [])[1] });
    }
    const debits = sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount)), credits = sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount));
    for (const p of plans) p.remaining = r2(summary.limit - summary.available - summary.totalDue); // derived from the available limit
    const checks = [
      chk('Previous + debits - credits = total due', summary.totalDue, summary.prevBalance + debits - credits),
      chkAny('Payments match statement', [[summary.payments, sum(txns.filter((t) => t.type === 'payment').map((t) => t.amount))], [summary.payments, sum(txns.filter((t) => t.dir === 'C' && t.type !== 'salam').map((t) => t.amount))]]), // the statement's Payments figure also includes refunds and reversals
    ];
    return { cardKey: 'dib', last4, refs: [last4], period: { from: null, to: summary.stmtDate }, summary, txns, plans, checks };
  }

  /* ---------- AMEX ---------- */
  function parseAmex(L) {
    const txt = L.join('\n');
    const last4 = txt.match(/\d{4}-X+-X(\d{4})/)[1];
    const per = txt.match(/(\d{2}\/\d{2}\/\d{2}) to (\d{2}\/\d{2}\/\d{2})/);
    const bal = L.find((l) => /^Previous Balance New Credits New Debits New Balance/.test(l) === false && /^\(AED\) [\d,]+\.\d{2} \(AED\) [\d,]+\.\d{2} \(AED\) [\d,]+\.\d{2} \(AED\) [\d,]+\.\d{2}$/.test(l));
    const b = bal.match(/\(AED\) ([\d,]+\.\d{2}) \(AED\) ([\d,]+\.\d{2}) \(AED\) ([\d,]+\.\d{2}) \(AED\) ([\d,]+\.\d{2})/);
    const lim = L.map((l) => l.match(/^\(AED\) ([\d,]+\.\d{2}) \(AED\) ([\d,]+\.\d{2}) (\d{2}\/\d{2}\/\d{2})$/)).find(Boolean);
    const stmt = txt.match(/Statement Date[\s\S]*?(\d{2}\/\d{2}\/\d{2}) \d{2}\/\d{2}\/\d{2} to/);
    const summary = { prevBalance: num(b[1]), credits: num(b[2]), debits: num(b[3]), balance: num(b[4]), totalDue: num(b[4]), limit: num(lim[1]), minDue: num(lim[2]), dueDate: dmy(lim[3]), stmtDate: stmt ? dmy(stmt[1]) : dmy(per[2]) };
    summary.available = r2(summary.limit - summary.balance);
    const txns = [], warnings = [];
    const re = new RegExp('^(\\d{2})-([A-Za-z]{3})-(\\d{4}) (\\d{2})-([A-Za-z]{3})-(\\d{4})(?: (.+?))? ' + AMT + '( CR)?$');
    for (let i = 0; i < L.length; i++) {
      const m = L[i].match(re);
      if (!m) continue;
      let desc = m[7];
      if (!desc) { // merchant is printed on the next line
        const nx = (L[i + 1] || '').trim();
        desc = /^\d{2}-[A-Za-z]{3}-\d{4}|^Total |^\d{10,}$/.test(nx) ? 'AMEX purchase' : nx;
        const half = desc.length / 2 - 0.5;
        if (desc.length % 2 === 1 && desc.slice(0, half) === desc.slice(half + 1)) desc = desc.slice(0, half); // "X X" -> "X"
      }
      const fx = desc.match(/^(.*?) ([\d,]+\.\d{2}) ([A-Z]{3})$/);
      const t = { date: dMonY(m[1], m[2], m[3]), postDate: dMonY(m[4], m[5], m[6]), desc, amount: num(m[8]), dir: m[9] ? 'C' : 'D', type: /PAYMENT RECEIVED/i.test(desc) ? 'payment' : /FEE|CHARGE|INTEREST/i.test(desc) ? 'fee' : 'purchase' };
      if (fx) { t.desc = fx[1]; t.fx = { amount: num(fx[2]), ccy: fx[3] }; }
      if (/^\d{10,}$/.test(L[i + 1] || '')) t.ref = L[i + 1];
      txns.push(t);
    }
    const checks = [
      chk('Previous - credits + debits = new balance', summary.balance, summary.prevBalance - sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount)) + sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount))),
      chk('Credits match statement', summary.credits, sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount))),
      chk('Debits match statement', summary.debits, sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount))),
    ];
    return { cardKey: 'amex', last4, refs: [last4], period: { from: dmy(per[1]), to: dmy(per[2]) }, summary, txns, plans: [], checks, warnings };
  }

  /* ---------- SBI (INR) ---------- */
  function parseSBI(L) {
    const txt = L.join('\n');
    const last = (txt.match(/XXXX XXXX XXXX XX(\d{2})/) || [])[1] || '';
    const per = txt.match(/Statement Period: (\d{2}) ([A-Za-z]{3}) (\d{2}) to (\d{2}) ([A-Za-z]{3}) (\d{2})/);
    const from = dMonY(per[1], per[2], per[3]), to = dMonY(per[4], per[5], per[6]);
    const ti = L.findIndex((l) => /Total Amount Due/.test(l));
    const totalDue = num(L.slice(ti, ti + 4).find((l) => /^[\d,]+\.\d{2}$/.test(l)));
    const minDue = num((txt.match(/CKYC No\. : \d+ ([\d,]+\.\d{2})/) || [])[1]);
    const lim = L.map((l) => l.match(new RegExp('^' + AMT + ' ' + AMT + ' (\\d{2} [A-Za-z]{3} \\d{4}|NO PAYMENT REQUIRED)$'))).filter(Boolean);
    const dm = (s) => { if (/NO PAYMENT/.test(s)) return null; const p = s.split(' '); return dMonY(p[0], p[1], p[2]); };
    const am = L.map((l) => l.match(new RegExp('^' + [1, 2, 3, 4, 5].map(() => AMT + '( CR)?').join(' ') + '$'))).find(Boolean); // a credit balance carries CR, on the previous or the closing figure
    if (!lim[0] || !lim[1] || !am) throw new Error('SBI summary layout not recognised');
    const summary = {
      limit: num(lim[0][1]), cashLimit: num(lim[0][2]), stmtDate: dm(lim[0][3]), available: num(lim[1][1]), dueDate: dm(lim[1][3]),
      totalDue, minDue, prevBalance: am[2] ? -num(am[1]) : num(am[1]), credits: num(am[3]), purchases: num(am[5]), fees: num(am[7]), balance: am[10] ? -num(am[9]) : num(am[9]),
    };
    const txns = [];
    const re = new RegExp('^(\\d{2}) ([A-Za-z]{3}) (\\d{2}) (.+?) ' + AMT + ' ([DCM])$'); // M = monthly instalment (EMI)
    let emiTax = 0; // an EMI row's "EXCL TAX x" appears in the statement's debit and credit totals
    for (const l of L) {
      const tx = l.match(new RegExp('^((?:[ICS]?GST)\\b.*?) ' + AMT + ' ([DC])$')); // tax line has no date: use the row above
      if (tx && txns.length) { const pv = txns[txns.length - 1]; txns.push({ date: pv.date, postDate: pv.date, desc: tx[1], amount: num(tx[2]), dir: tx[3], type: 'fee' }); continue; }
      const m = l.match(re);
      if (!m || !(m[2].toUpperCase() in MON)) continue;
      const desc = m[4];
      if (m[6] === 'M') {
        const tx = desc.match(/EXCL TAX ([\d,]+\.\d{2})/); if (tx) emiTax += num(tx[1]);
        txns.push({ date: dMonY(m[1], m[2], m[3]), postDate: dMonY(m[1], m[2], m[3]), desc, amount: num(m[5]), dir: 'D', type: 'installment' });
        continue;
      }
      txns.push({
        date: dMonY(m[1], m[2], m[3]), postDate: dMonY(m[1], m[2], m[3]), desc, amount: num(m[5]), dir: m[6],
        type: /PAYMENT RECEIVED/i.test(desc) ? 'payment' : /FUEL SURCHARGE WAIVER|CASHBACK/i.test(desc) ? 'cashback' : /FEE|CHARGE|GST|INTEREST/i.test(desc) ? 'fee' : 'purchase',
      });
    }
    const D = sum(txns.filter((t) => t.dir === 'D' && t.type !== 'installment').map((t) => t.amount)), C = sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount));
    const checks = [
      chkAny('Debits match statement', [[summary.purchases, D], [summary.purchases + summary.fees, D], [summary.purchases + summary.fees, D + emiTax], [summary.purchases, sum(txns.filter((t) => t.dir === 'D' && t.type !== 'fee' && t.type !== 'installment').map((t) => t.amount))]]),
      chkAny('Credits match statement', [[summary.credits, C], [summary.credits, C + emiTax]]),
      chk('Previous - credits + debits = outstanding (SBI rounds)', summary.balance, summary.prevBalance - summary.credits + summary.purchases + summary.fees, 1.0),
    ];
    return { cardKey: 'sbi', last4: last, refs: [last], period: { from, to }, summary, txns, plans: [], checks };
  }

  /* ---------- ENBD current account ---------- */
  const NOISE = /^(Date Details|Date Description|Page \d|MR\.\.|Brought Forward|CARRIED FORWARD|Confirmation|Conﬁrmation|is received by|Statement Date|Statement of Account|POST BOX|UNITED ARAB|Emirates NBD Bank|Head Office|Tel \+971|Registered Details|Paid Up|Commercial Registration|Tax Registration|[؀-ۿ])/i;
  // Who a transfer was to or from, as far as the bank prints it: a remark, a beneficiary name, a remitter, or a masked account.
  function who(kind, lines) {
    lines = lines.filter((x) => !/[؀-ۿ]|^Confirmation|^is received|^This is an electronically|^Page \d/i.test(x));
    const acct = (lines.join(' ').match(/AE[\dA-Z]*-\dX+-X+-\d+/) || [])[0];
    let party = '';
    if (/BANKNET/.test(kind)) {
      const i = lines.findIndex((x) => /REF ?NO|^O:-/.test(x));
      party = (i >= 0 ? [lines[i].replace(/^.*?(REF ?NO:?-|O:-)[A-Z0-9]+\s*/, '')].concat(lines.slice(i + 1)) : lines.filter((x) => /^ADVANCE|NOTE|FOR /i.test(x))).filter((x) => x && !/^(TRANSFER|AMOUNT)$/i.test(x)).join(' ');
    } else if (/TELEGRAPHIC/.test(kind)) {
      party = lines.filter((x) => !/^RMA\b|^[A-Z0-9]{12,}$|TT REF/.test(x) || /^[0-9A-F]{10,} /.test(x)).map((x) => x.replace(/^[0-9A-F]{10,} /, '')).filter((x) => x && !/^[A-Z0-9]{12,}$/.test(x)).join(' ');
    } else if (/REMITTANCE/.test(kind)) {
      party = lines.filter((x) => !/TT REF|^\/REF\/|MANAGEMENT|RVICES/.test(x)).map((x) => x.replace(/^\d+ \/\d+\/\d+ /, '')).join(' ');
    }
    return { party: party.replace(/\s+/g, ' ').trim().slice(0, 60), acct };
  }
  // Newer ENBD e-statement: a record's details wrap above and below its "dd/mm/yyyy [text] debit-or-credit balance Cr" line.
  const V2START = /^(MOBILE BANKING TRANSFER|IP[PI] |RMA |CARD NO|Salary|INWARD|TELEGRAPHIC|SERVICE|CHEQUE|ATM|SWITCH|VALUE ADDED|CHARGE|CC NO)/i;
  const V2DATE = /^(\d{2})\/(\d{2})\/(\d{4})(?: (.*?))? ([\d,]+\.\d{2}) ([\d,]+\.\d{2}) ?(Cr|Dr)$/;
  const V2BF = /^(\d{2})\/(\d{2})\/(\d{4}) BROUGHT FORWARD ([\d,]+\.\d{2}) ?(Cr|Dr)$/;
  const MONS = Object.keys(MON);
  function collectV2(L) {
    const pages = []; let cur = null;
    for (const l of L) { if (/^Page \d+ of \d+/.test(l)) { cur = []; pages.push(cur); } else if (cur) cur.push(l); }
    let bf = null; const recs = [];
    for (const pg of pages) {
      const h = pg.findIndex((l) => /^Date Details Debit Credit Balance/.test(l));
      if (h < 0) continue;
      let body = pg.slice(h + 1); const end = body.findIndex((l) => /[؀-ۿﭐ-﷿ﹰ-﻿]/.test(l)); if (end >= 0) body = body.slice(0, end);
      const idx = []; body.forEach((l, i) => { if (V2DATE.test(l) || V2BF.test(l)) idx.push(i); });
      const pre = idx.map(() => []), post = idx.map(() => []);
      if (idx.length) {
        body.slice(0, idx[0]).forEach((l) => pre[0].push(l));
        idx.forEach((a, k) => {
          const seg = body.slice(a + 1, k + 1 < idx.length ? idx[k + 1] : body.length);
          let cut = seg.findIndex((l) => V2START.test(l)); if (k + 1 >= idx.length || cut < 0) cut = k + 1 >= idx.length ? seg.length : seg.length; // text after the last record of a page belongs to it
          if (k + 1 < idx.length) { const c = seg.findIndex((l) => V2START.test(l)); cut = c < 0 ? seg.length : c; }
          post[k] = seg.slice(0, cut);
          if (k + 1 < idx.length) pre[k + 1] = seg.slice(cut);
        });
      }
      idx.forEach((a, k) => {
        const b = body[a].match(V2BF);
        if (b) { if (!bf) bf = [null, b[1], MONS[+b[2] - 1], b[3].slice(2), b[4], b[5]]; return; }
        const m = body[a].match(V2DATE);
        const kind = m[4] || pre[k][0] || '', detail = (m[4] ? pre[k] : pre[k].slice(1)).concat(post[k]);
        recs.push({ m: [null, m[1], MONS[+m[2] - 1], m[3].slice(2), kind, m[5], m[6], m[7]], detail });
      });
    }
    return { bf, recs };
  }
  function typeV2(kind, detail, dir) {
    const d = detail.join(' ');
    let m;
    if ((m = kind.match(/^CC NO\.-\d+X+(\d{4})/))) return { type: 'card_payment', desc: 'Card payment ' + m[1], target: m[1] };
    if (/^Salary/i.test(kind)) return { type: 'income', desc: 'Salary' };
    if (/^CARD NO/i.test(kind)) return { type: 'purchase', desc: kind.replace(/^CARD NO\.\S+\s+/i, '').replace(/:[A-Z]{2}\b.*$/, '').trim() || kind };
    if (/^RMA /.test(kind)) return { type: 'transfer', desc: 'Telegraphic transfer - ' + [kind].concat(detail).join(' | ').slice(0, 80) };
    if ((m = kind.match(/^MOBILE BANKING TRANSFER (FROM|TO)\s*(.*)$/i))) {
      const acct = ((kind + ' ' + d).match(/AE\d{2}\*+\d{4}/) || [])[0];
      const remark = d.replace(/AE\d{2}\*+\d{4}/g, '').replace(/RefNo:-\s*[0-9A-F]*/i, '').replace(/^\s*[0-9A-F]{12}\s+/, '').trim();
      const from = /FROM/i.test(m[1]), name = from ? m[2].trim() : remark;
      return { type: 'transfer', desc: 'Mobile transfer ' + (from ? 'from ' + name : 'to ' + (acct || '') + (remark ? ' - ' + remark : '')), party: name.slice(0, 60), acct };
    }
    if ((m = kind.match(/^IP[PI] \S+ \S+ AED [\d.,]+ ?(.*)$/))) {
      const party = (m[1] + ' ' + d).replace(/\s+/g, ' ').trim().slice(0, 60);
      return { type: 'transfer', desc: 'Instant payment ' + (dir === 'D' ? 'to ' : 'from ') + party, party, acct: (kind.match(/\b\d{2}\*{3}\d{4}\b/) || [])[0] };
    }
    if (/SERVICE CHG|CHGS|CHARGE|VALUE ADDED TAX|CHEQUE BOOK/i.test(kind)) return { type: 'fee', desc: kind };
    if (/WDL|WITHDRAWAL/i.test(kind) && dir === 'D') return { type: 'cash', desc: 'Cash withdrawal' + (d ? ' - ' + d.slice(0, 60) : '') };
    return { type: 'other', desc: (kind + (d ? ' - ' + d : '')).slice(0, 80) };
  }
  function parseBank(L) {
    const txt = L.join('\n');
    const V2 = /^\d{2}\/\d{2}\/\d{4} BROUGHT FORWARD/m.test(txt) && /Statement Details/.test(txt);
    const iban = (txt.match(/AE\d{2} (?:\d{4} ){4}\d{3}/) || txt.match(/AE\d{2}\*+\d{4}/) || [''])[0];
    const p2 = V2 && txt.match(/Statement period (\d{2})\D(\d{2})\D(\d{4}) to (\d{2})\D(\d{2})\D(\d{4})/);
    const per = p2 ? [null, p2[1] + '/' + p2[2] + '/' + p2[3], p2[4] + '/' + p2[5] + '/' + p2[6]] : txt.match(/(\d{2}\/\d{2}\/\d{4}) - (\d{2}\/\d{2}\/\d{4})/) || txt.match(/From (\d{2}\/\d{2}\/\d{4}) to (\d{2}\/\d{2}\/\d{4})/);
    const sdm = txt.match(/Statement Date: (\d{1,2}) ([A-Za-z]{3})[A-Za-z]*,? (\d{4})/), sd2 = V2 && txt.match(/Statement Date: (\d{2}\/\d{2}\/\d{4})/);
    const v2 = V2 ? collectV2(L) : null;
    const bf = v2 ? v2.bf : L.map((l) => l.match(new RegExp('^(\\d{2})([A-Z]{3})(\\d{2}) BROUGHT FORWARD ' + AMT + '(Cr|Dr)$'))).find(Boolean);
    const signed = (a, s) => (s === 'Dr' ? -num(a) : num(a));
    let prev = signed(bf[4], bf[5]);
    const opening = prev;
    const recRe = new RegExp('^(\\d{2})([A-Z]{3})(\\d{2}) (.+?) ' + AMT + ' ' + AMT + '(Cr|Dr)$');
    const recs = v2 ? v2.recs : [];
    // Two layouts: amounts on the first line (current), or on the last line of the record (older, one page per day).
    const startRe = /^(\d{2})([A-Z]{3})(\d{2}) (.+)$/, tailRe = /(?:^|\s)([\d,]+\.\d{2}) ([\d,]+\.\d{2})(Cr|Dr)$/;
    let cur = null, pend = null;
    for (const l of (v2 ? [] : L)) {
      if (/BROUGHT FORWARD|CARRIED FORWARD/i.test(l)) { cur = null; pend = null; continue; }
      const m = l.match(recRe);
      if (m && m[2] in MON) { cur = { m, detail: [] }; recs.push(cur); pend = null; continue; }
      const st = l.match(startRe);
      if (st && st[2] in MON) { pend = { st, detail: [], done: false }; cur = null; continue; }
      if (pend && !pend.done) {
        const t = l.match(tailRe);
        if (t) {
          const rest = l.slice(0, l.length - t[0].length).trim();
          if (rest && !/^AMOUNT$/i.test(rest)) pend.detail.push(rest);
          recs.push({ m: [null, pend.st[1], pend.st[2], pend.st[3], pend.st[4], t[1], t[2], t[3]], detail: pend.detail });
          pend.done = true;
        } else if (!NOISE.test(l)) pend.detail.push(l);
        continue;
      }
      if (cur && !NOISE.test(l)) cur.detail.push(l);
    }
    const txns = [], rowChecks = [];
    for (const r of recs) {
      const m = r.m, amount = num(m[5]), bal = signed(m[6], m[7]);
      const dir = bal - prev < 0 ? 'D' : 'C';
      rowChecks.push(Math.abs(Math.abs(bal - prev) - amount) <= 0.011);
      prev = bal;
      const kind = m[4], d = r.detail.join(' | ');
      const date = iso(2000 + +m[3], MON[m[2]], +m[1]);
      let type = 'other', desc = kind, target = null;
      let w2 = null;
      if (v2) { w2 = typeV2(kind, r.detail, dir); type = w2.type; desc = w2.desc; target = w2.target || null; }
      else if (/CREDIT CARD PAYMENT/.test(kind)) { type = 'card_payment'; const c = d.match(/CC NO\.-\d{4}-\dX+-X+-(\d{4})/) || d.match(/(\d{4})\s*$/); target = c ? c[1] : null; desc = 'Card payment ' + (target || ''); }
      else if (/POS-PURCHASE/.test(kind)) { type = 'purchase'; const mm = r.detail.find((x, i) => /^CARD NO/.test(r.detail[i - 1] || '')); desc = mm ? mm.replace(/:AE$/, '') : kind; }
      else if (/SALARY/.test(kind)) { type = 'income'; desc = 'Salary'; }
      else if (/TELEGRAPHIC/.test(kind)) { type = 'transfer'; desc = 'Telegraphic transfer' + (d ? ' - ' + d.slice(0, 80) : ''); }
      else if (/BANKNET/.test(kind)) { type = 'transfer'; const note = r.detail.find((x) => /^ADVANCE|NOTE|FOR /i.test(x)); desc = 'Mobile transfer - ' + (note || d.slice(0, 80) || 'no details'); }
      else if (/SERVICE CHG|CHGS/.test(kind)) { type = 'fee'; desc = kind; }
      else if (/SWITCH WDL|WDL|WITHDRAWAL/.test(kind) && dir === 'D') { type = 'cash'; desc = 'Cash withdrawal' + (d ? ' - ' + d.slice(0, 60) : ''); }
      else if (/TRANSFER|REMITTANCE|IPI|IPP/.test(kind)) { type = 'transfer'; desc = kind + (d ? ' - ' + d.slice(0, 80) : ''); }
      else if (/CHEQUE BOOK|VALUE ADDED TAX|CHARGE/.test(kind)) { type = 'fee'; desc = kind.replace(/ FOR$/, ''); }
      else if (dir === 'D') desc = kind + (d ? ' - ' + d.slice(0, 80) : '');
      const w = type === 'transfer' || type === 'income' ? (v2 ? { party: w2.party, acct: w2.acct } : who(kind, r.detail)) : {};
      txns.push({ date, postDate: date, desc, amount, dir, type, balance: bal, target, raw: kind, ...(w.party ? { party: w.party } : {}), ...(w.acct ? { acct: w.acct } : {}) });
    }
    const closing = prev;
    const D = sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount)), C = sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount));
    const checks = [
      chk('Opening + credits - debits = closing balance', closing, opening + C - D),
      { name: 'Every row matches its running-balance change', expected: rowChecks.length, got: rowChecks.filter(Boolean).length, ok: rowChecks.length > 0 && rowChecks.every(Boolean) }, // zero rows never counts as a pass
    ];
    const lastDate = txns.length ? txns[txns.length - 1].date : null;
    const pFrom = per ? dmy(per[1]) : (txns[0] ? txns[0].date : null), pTo = per ? dmy(per[2]) : lastDate;
    const summary = { opening, closing, balance: closing, available: closing, stmtDate: sd2 ? dmy(sd2[1]) : sdm ? dMonY(sdm[1], sdm[2], sdm[3]) : pTo };
    return { cardKey: 'enbd_account', last4: iban.slice(-3), refs: [], iban, period: { from: pFrom, to: pTo }, summary, txns, plans: [], checks };
  }

  /* ---------- South Indian Bank NRE / NRO ---------- */
  const SELF = /SHAHEEM\s+HUSSA/i; // your own name: credits are remittances you sent yourself, debits are moves between your own accounts
  const REMIT_CO = /VANCE MONEY|REAL TRANSFER|ASPORA/i; // remittance companies that pay into the NRE
  const FAMILY = /JASHEERA/i; // names always counted as family support
  function parseSIB(L, key) {
    const txt = L.join('\n');
    const acctNo = (txt.match(/A\/C No: ?([\d*]+)/) || [])[1] || ''; // newer statements mask the middle digits
    const per = txt.match(/PERIOD FROM (\d{2}-\d{2}-\d{4}) to (\d{2}-\d{2}-\d{4})/i);
    const d8 = (s) => { const [d, m, y] = s.split('-').map(Number); return iso(y, m - 1, d); };
    const signed = (a, s) => (s === 'Dr' ? -num(a) : num(a));
    const bf = L.map((l) => l.match(/^\d{2}-\d{2}-\d{4} B\/F ([\d,]+\.\d{2})(?: (Cr|Dr))?$/)).find(Boolean); // a zero balance prints without Cr or Dr
    if (!bf) throw new Error('SIB opening balance not found');
    const opening = signed(bf[1], bf[2]);
    const recRe = /^(\d{2})-(\d{2})-(\d{4}) (.+?) ([\d,]+\.\d{2}) ([\d,]+\.\d{2})(?: (Cr|Dr))?$/;
    const recs = [];
    let cur = null;
    for (const l of L) {
      if (/^Page Total|^Grand Total|system-generated/i.test(l)) { cur = null; continue; }
      const m = l.match(recRe);
      if (m) { cur = { m, detail: [] }; recs.push(cur); continue; }
      if (cur && cur.detail.length < 3) cur.detail.push(l); // reference tail, name and remark, branch or surname tail
    }
    let prev = opening;
    const txns = [], rowChecks = [];
    for (const r of recs) {
      const m = r.m, amount = num(m[5]), bal = signed(m[6], m[7]);
      const dir = bal - prev < 0 ? 'D' : 'C';
      rowChecks.push(Math.abs(Math.abs(bal - prev) - amount) <= 0.011);
      prev = bal;
      const date = iso(+m[3], +m[2] - 1, +m[1]);
      const d0 = r.detail[0] || '', d1 = r.detail[1] || '';
      const full = m[4] + d0; // a wrapped reference number has no space at the break
      const p = full.split('/');
      let type = 'transfer', desc = m[4].slice(0, 60), party = '', acct, family = false, own = false, remit = false;
      const all = r.detail.join(' ');
      if (/^IMPS Charges/i.test(m[4])) { type = 'fee'; desc = 'IMPS charges'; }
      else if (/^Unrecovered Account|^SMS Charges|Charge:/i.test(full)) { type = 'fee'; desc = /^Unrecovered/i.test(full) ? 'Account service charge' : m[4].slice(0, 60); }
      else if (dir === 'C' && /^Int\.? ?Pd/i.test(m[4])) { type = 'other'; desc = 'Interest'; }
      else if (p.includes('UPI')) {
        party = (p[p.indexOf('UPI') + 3] || '').trim();
        if (/^CRED( Club)?$/i.test(party)) { party = 'CRED'; desc = 'CRED bill payment'; }
        else { family = dir === 'D' && FAMILY.test(party); desc = family ? 'Family transfer' : (dir === 'D' ? 'UPI to ' : 'UPI from ') + (party || 'unknown'); if (party) acct = 'UPI:' + party.toUpperCase(); }
      } else if (dir === 'C' && p.includes('IMPS')) {
        const name = (p[4] || '').trim(), rda = /\/RDA/.test(full), self = SELF.test(name);
        if (/^SIBL/.test(p[0]) && self) { own = true; party = 'Own account'; desc = 'Moved from own account'; }
        else if (rda || self || REMIT_CO.test(name)) {
          remit = true; party = /RDA IM/.test(full) || /VANCE/i.test(name) ? 'Aspora' : /REAL TRANSFER/i.test(name) ? 'Real Transfer' : rda ? 'Federal RDA' : 'Own remittance';
          desc = 'Remittance in (' + party + ')'; acct = 'IN:' + party.toUpperCase();
        } else { party = name; desc = 'IMPS from ' + (name || 'unknown'); }
      } else if (dir === 'D' && /^MOB\/MOB\//.test(m[4])) {
        const q = m[4].split('/'), ref = /^\d+$/.test(q[2] || '');
        const remark = ((ref ? q[3] : q[2]) || '').trim();
        const ac = all.match(/([A-Z]{4}0\w{6}#[A-Z0-9]+)#(.*)$/);
        if (ac) { party = ac[2].replace(/\s+/g, ' ').trim(); acct = ac[1]; }
        else if (!ref) party = (q.slice(3).join('/') + ' ' + d0).replace(/\s+MELAMURI.*$|\s+[A-Z]+,[A-Z]+$/, '').trim(); // an own-name transfer prints the name, then the branch
        own = SELF.test(party) || SELF.test(q.slice(3).join('/'));
        family = !own && (/^Family$/i.test(remark) || FAMILY.test(party));
        desc = own ? 'Moved to own account' : family ? 'Family transfer' : 'IMPS to ' + (party || 'unknown') + (remark && !/^(Friends|IMPS)$/i.test(remark) ? ' (' + remark + ')' : '');
        if (own) party = 'Own account';
      }
      txns.push({ date, postDate: date, desc, amount, dir, type, balance: bal, target: null, raw: m[4], ...(party ? { party } : {}), ...(acct ? { acct } : {}), ...(family ? { family: true } : {}), ...(own ? { own: true } : {}), ...(remit ? { remit: true } : {}) });
    }
    const closing = prev;
    const D = sum(txns.filter((t) => t.dir === 'D').map((t) => t.amount)), C = sum(txns.filter((t) => t.dir === 'C').map((t) => t.amount));
    const gt = txt.match(/Grand Total : ([\d,]+\.\d{2}) ([\d,]+\.\d{2}) /) || txt.match(/Page Total : ([\d,]+\.\d{2}) ([\d,]+\.\d{2}) /);
    const checks = [
      chk('Opening + deposits - withdrawals = closing balance', closing, opening + C - D),
      { name: 'Every row matches its running-balance change', expected: rowChecks.length, got: rowChecks.filter(Boolean).length, ok: rowChecks.every(Boolean) && (rowChecks.length > 0 || (/No transaction for this period/i.test(txt) && Math.abs(opening) >= 0)) }, // a month with no activity is valid when the bank says so
    ];
    if (gt) checks.push(chk('Withdrawals and deposits match the statement totals', num(gt[1]) + num(gt[2]), D + C));
    const pFrom = per ? d8(per[1]) : (txns[0] ? txns[0].date : null), pTo = per ? d8(per[2]) : (txns.length ? txns[txns.length - 1].date : null);
    const summary = { opening, closing, balance: closing, available: closing, stmtDate: pTo };
    return { cardKey: key, last4: acctNo.slice(-4), refs: [acctNo], acctNo, period: { from: pFrom, to: pTo }, summary, txns, plans: [], checks };
  }

  /* ---------- entry point ---------- */
  function parseStatement(pages) {
    const L = pages.flat();
    const key = detect(L.join('\n'));
    if (!key) throw new Error('Unrecognised statement layout');
    const out = key === 'enbd_noon' || key === 'enbd_lulu' ? parseEnbdCard(L, key) : key === 'ei' ? parseEI(L) : key === 'dib' ? parseDIB(L) : key === 'amex' ? parseAmex(L) : key === 'sbi' ? parseSBI(L) : key === 'sib_nre' || key === 'sib_nro' ? parseSIB(L, key) : parseBank(L);
    const meta = CARDS[out.cardKey];
    out.cardName = meta.name; out.ccy = meta.ccy;
    out.id = out.cardKey + '_' + (out.period.to || out.summary.stmtDate);
    out.ok = out.checks.every((c) => c.ok);
    if (!out.ok) { // keep what the parser saw so the issue can be reported
      const flat = out.txns.map((t) => ({ d: t.desc || '', a: t.amount.toFixed(2) }));
      out.debug = {
        lines: L.slice(),
        unread: L.filter((l) => /\d{2}[\/-][A-Za-z0-9]{2,3}[\/-]\d{2,4}/.test(l) && /[\d,]+\.\d{2}/.test(l) && !flat.some((t) => l.replace(/,/g, '').includes(t.a) && l.includes(t.d))),
      };
    }
    const seen = {};
    out.txns.forEach((t) => {
      t.ccy = meta.ccy; t.cardKey = out.cardKey;
      t.merchant = cleanMerchant(t.desc);
      const base = [out.cardKey, t.date, t.desc, t.amount, t.dir].join('|');
      seen[base] = (seen[base] || 0) + 1;
      t.id = hash(base + '|' + seen[base]);
    });
    return out;
  }

  const api = { parseStatement, extractPages, groupLines, detect, cleanMerchant, CARDS, nearestDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.StatementParsers = api;
})(typeof window !== 'undefined' ? window : globalThis);
