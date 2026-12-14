// Printable spending report: summary tables plus every transaction as the statement lists it, with the app's category.
(function () {
  'use strict';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const r2 = (x) => Math.round(x * 100) / 100;
  const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nfIN = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fm = (v, ccy) => (v < 0 ? '-' : '') + (ccy === 'INR' ? '₹' + nfIN.format(Math.abs(v)) : nf.format(Math.abs(v)));
  const dmy = (iso) => { const p = iso.split('-'); return +p[2] + ' ' + MON[+p[1] - 1] + ' ' + p[0]; };
  const ml = (ym) => MON[+ym.slice(5) - 1] + ' ' + ym.slice(0, 4);
  function el(tag, attrs) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) { if (k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); }
    for (let i = 2; i < arguments.length; i++) [].concat(arguments[i]).forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : String(c)); });
    return e;
  }
  function table(head, rows, cls) {
    return el('table', { class: 'rt ' + (cls || '') }, el('thead', null, el('tr', null, head.map((x) => el('th', null, x)))),
      el('tbody', null, rows.map((r) => el('tr', null, r.map((c, i) => el('td', { class: typeof c === 'number' || /^[-₹\d,.]+$/.test(String(c)) ? 'n' : '' }, c))))));
  }
  const sec = (title, note, brk) => el('h2', brk ? { class: 'pb' } : null, title, note ? el('span', { class: 'rn' }, note) : null);

  function months(rows, n) {
    const last = rows.reduce((a, r) => (r.date.slice(0, 7) > a ? r.date.slice(0, 7) : a), '0000-00');
    const out = [];
    for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(+last.slice(0, 4), +last.slice(5, 7) - 1 - i, 1)); out.push(d.toISOString().slice(0, 7)); }
    return out;
  }

  // ctx: { D, statements, overrides, names, categorize, today }
  function build(ctx, n, only) { // only: a list of months to cover instead of the last n
    if (only) n = only.length;
    const { D, statements } = ctx;
    const all = D.rows;
    const ms = only || months(all, n), first = ms[0], lastM = ms[ms.length - 1];
    const inWin = (iso) => iso.slice(0, 7) >= first && iso.slice(0, 7) <= lastM;
    const rows = all.filter((r) => inWin(r.date));
    const counted = new Set(rows.filter((r) => r.spend).map((r) => r.id));
    const root = el('div', { class: 'rpt' });
    const sgn = (r) => (r.dir === 'D' ? r.amount : -r.amount);

    root.append(el('h1', null, 'Personal spending report'),
      el('p', { class: 'rn' }, (n > 1 ? ml(first) + ' to ' + ml(lastM) + ' (' + n + ' months)' : ml(first)) + '. Amounts in AED unless marked ₹ (SBI card, rupees). Generated from bank and card statements; every figure below comes from the statements, nothing is estimated.'));

    // How to read
    root.append(sec('How to read this report'), el('ul', null,
      el('li', null, '"Spend" counts purchases, fees, installments, and money leaving the ENBD account by transfer or cash. Refunds reduce it.'),
      el('li', null, 'Card payments from the bank account are NOT spend: the purchases they pay are already counted on the card statements. Counting both would double count.'),
      el('li', null, 'Categories are assigned automatically from the merchant text by keyword rules and can be wrong. The ledger at the end lists every transaction with its category so you can judge each one.'),
      el('li', null, 'Transfers to people carry only what the bank printed (a note or masked account), plus any name the owner added.')));

    // Monthly overview
    const bank = []; const seen = {};
    statements.filter((s) => s.cardKey === 'enbd_account').forEach((s) => s.txns.forEach((t) => { if (!seen[t.id] && inWin(t.date)) { seen[t.id] = 1; bank.push(t); } }));
    const aed = rows.filter((r) => r.ccy === 'AED'), inr = rows.filter((r) => r.ccy === 'INR');
    const monthRows = ms.map((m) => {
      const sp = r2(aed.filter((r) => r.spend && r.month === m).reduce((a, r) => a + sgn(r), 0));
      const bi = r2(bank.filter((t) => t.date.slice(0, 7) === m && t.dir === 'C').reduce((a, t) => a + t.amount, 0));
      const bo = r2(bank.filter((t) => t.date.slice(0, 7) === m && t.dir === 'D').reduce((a, t) => a + t.amount, 0));
      const cp = r2(bank.filter((t) => t.date.slice(0, 7) === m && t.dir === 'D' && t.type === 'card_payment').reduce((a, t) => a + t.amount, 0));
      const inc = r2(bank.filter((t) => t.date.slice(0, 7) === m && t.type === 'income').reduce((a, t) => a + t.amount, 0));
      return [ml(m), fm(sp), fm(inc), fm(bi), fm(bo), fm(cp), fm(r2(bi - bo))];
    });
    const sum = (i) => fm(r2(monthRows.reduce((a, r) => a + parseFloat(String(r[i]).replace(/,/g, '')), 0)));
    monthRows.push(['Total', sum(1), sum(2), sum(3), sum(4), sum(5), sum(6)]);
    monthRows.forEach((r) => { r[2] = '******'; }); // salary is shown masked; the other columns still include it
    root.append(sec('Month by month (AED)', 'Spend vs what moved through the ENBD account'), table(['Month', 'Spend', 'Regular credit', 'Account in', 'Account out', 'of which card payments', 'Account net'], monthRows));

    // Categories
    const cats = {}; aed.filter((r) => r.spend).forEach((r) => { const c = cats[r.category] = cats[r.category] || { v: 0, n: 0, by: {} }; c.v += sgn(r); c.n++; c.by[r.month] = (c.by[r.month] || 0) + sgn(r); });
    const total = r2(Object.values(cats).reduce((a, c) => a + c.v, 0));
    const cl = Object.keys(cats).sort((a, b) => cats[b].v - cats[a].v);
    root.append(sec('Spending by category (AED)', 'Total ' + fm(total), true), table(['Category', 'Total', '% of spend', 'Count'].concat(ms.map(ml)),
      cl.map((c) => [c, fm(r2(cats[c].v)), (total ? Math.round((cats[c].v / total) * 100) : 0) + '%', cats[c].n].concat(ms.map((m) => fm(r2(cats[c].by[m] || 0)))))));

    // Merchants and people
    const who = (r) => (r.cardKey === 'enbd_account' && (r.type === 'transfer' || r.type === 'income') && (ctx.names[r.acct ? 'a:' + r.acct : 't:' + r.id] || r.party)) || r.merchant || r.desc;
    const mer = {}; aed.filter((r) => r.spend).forEach((r) => { const k = who(r), x = mer[k] = mer[k] || { v: 0, n: 0, m: {}, c: r.category }; x.v += sgn(r); x.n++; x.m[r.month] = 1; });
    const ml15 = Object.keys(mer).sort((a, b) => mer[b].v - mer[a].v).slice(0, 20);
    root.append(sec('Biggest merchants and people (AED)', null, true), table(['Merchant or person', 'Total', 'Transactions', 'Months seen', 'Category'], ml15.map((k) => [k, fm(r2(mer[k].v)), mer[k].n, Object.keys(mer[k].m).length, mer[k].c])));
    const rec = Object.keys(mer).filter((k) => Object.keys(mer[k].m).length >= 3 && mer[k].v > 0).sort((a, b) => mer[b].v - mer[a].v).slice(0, 20);
    if (rec.length) root.append(sec('Recurring (seen in 3 or more months)', 'candidates for subscriptions and habits'), table(['Merchant or person', 'Total', 'Average per month seen', 'Months'], rec.map((k) => { const mm = Object.keys(mer[k].m).length; return [k, fm(r2(mer[k].v)), fm(r2(mer[k].v / mm)), mm]; })));

    // Fees and charges
    const fees = aed.filter((r) => r.type === 'fee' && r.dir === 'D');
    const fd = {}; fees.forEach((r) => { const k = (r.merchant || r.desc).slice(0, 60); fd[k] = (fd[k] || 0) + r.amount; });
    root.append(sec('Fees, charges and interest (AED)', 'Total ' + fm(r2(fees.reduce((a, r) => a + r.amount, 0)))), Object.keys(fd).length ? table(['Description', 'Total'], Object.keys(fd).sort((a, b) => fd[b] - fd[a]).map((k) => [k, fm(r2(fd[k]))])) : el('p', { class: 'rn' }, 'No fees found.'));

    // Cards and commitments
    const cards = D.dues.map((d) => [d.name, dmy(d.stmtDate), fm(d.totalDue, d.ccy), fm(d.minDue || 0, d.ccy), d.limit ? fm(d.limit, d.ccy) : '', d.limit ? Math.round(d.utilization * 100) + '%' : '']);
    root.append(sec('Cards: latest statement', 'balances and credit use', true), table(['Card', 'Statement date', 'Total due', 'Minimum due', 'Limit', 'Limit used'], cards));
    if (D.plans.length) root.append(sec('Installment plans', 'commitments still running'), table(['Card', 'Plan', 'Monthly', 'Payments left', 'Left to pay', 'Ends'], D.plans.map((p) => [p.card, p.label + ' (' + p.k + '/' + p.n + ')', fm(p.emi + p.fee, p.ccy), p.left, fm(p.paymentsLeft, p.ccy), p.endMonth])));

    // Ledger
    const reason = (r) => (r.category === 'Card payment' && r.type === 'transfer' ? 'No: card payment from account (sent as a transfer)' : r.debt ? 'No: cash-on-EMI loan, repayment of money already counted' : r.spend ? (r.dir === 'C' ? 'Yes (refund, reduces spend)' : 'Yes') : r.type === 'payment' ? 'No: payment received on card' : r.type === 'card_payment' ? 'No: card payment from account' : r.type === 'income' ? 'No: not spending' : r.type === 'salam' ? 'No: DIB Salam pair' : 'No');
    const ledgerRow = (r) => [dmy(r.date), r.cardName, (r.type === 'income' ? 'Regular credit' : (r.desc || '').slice(0, 120)) + (r.type !== 'income' && who(r) && who(r) !== (r.merchant || r.desc) ? ' [' + (r.dir === 'D' ? 'to ' : 'from ') + who(r) + ']' : ''), r.type === 'income' ? '******' : (r.dir === 'D' ? '' : '-') + fm(r.amount, r.ccy).replace('-', ''), r.dir === 'D' ? 'Debit' : 'Credit', r.type === 'income' ? 'credit' : r.type, r.category, reason(r)];
    const extra = []; // account rows that are matched to a card payment: not in the analytics rows
    statements.filter((s) => s.cardKey === 'enbd_account').forEach((s) => s.txns.forEach((t) => { if (inWin(t.date) && !all.some((r) => r.id === t.id)) extra.push({ ...t, cardName: s.cardName, ccy: 'AED', category: 'Card payment', spend: false, month: t.date.slice(0, 7) }); }));
    const head = ['Date', 'Card / account', 'Description as on the statement', 'Amount', 'Dr/Cr', 'Type', 'App category', 'Counted as spend'];
    const led = (list) => list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map(ledgerRow);
    root.append(sec('Full transaction ledger, AED', 'every transaction in the period, oldest first', true), table(head, led(aed.concat(extra)), 'ledger'));
    if (inr.length) root.append(sec('Full transaction ledger, SBI card (₹)', 'rupees, tracked separately', true), table(head, led(inr), 'ledger'));
    return root;
  }
  const CSS = 'body{margin:0;background:#fff}.rpt{font:13px/1.45 Arial,Helvetica,sans-serif;color:#111;max-width:1100px;margin:0 auto;padding:20px}.rpt h1{font-size:22px;margin:0 0 4px}.rpt h2{font-size:15px;margin:22px 0 6px;border-bottom:2px solid #1757ac;padding-bottom:3px;color:#1757ac}.rpt .rn{font-weight:400;color:#555;font-size:12px;margin-left:8px}.rpt p.rn{margin:0 0 8px}.rpt ul{margin:4px 0 0 18px;padding:0}.rpt table.rt{width:100%;border-collapse:collapse;font-size:11.5px;margin:4px 0}.rpt .rt th{background:#eef2f8;text-align:left;padding:4px 6px;border:1px solid #cfd8e6}.rpt .rt td{padding:3px 6px;border:1px solid #dfe5ee;vertical-align:top}.rpt .rt td.n{text-align:right;white-space:nowrap}.rpt .ledger{font-size:10px}.rpt .ledger td:nth-child(3){word-break:break-word}.rpt thead{display:table-header-group}.rpt tr{page-break-inside:avoid}@media print{.rpt{padding:0;max-width:none}.rpt h2.pb{page-break-before:always;margin-top:0}@page{size:A4 landscape;margin:12mm}}';
  // A standalone, print-ready HTML document for one month or, with no month, every month on file.
  function document_(ctx, month) {
    const ms = month ? [month] : months(ctx.D.rows, 120).filter((m) => ctx.D.rows.some((r) => r.date.slice(0, 7) === m));
    const body = build(ctx, ms.length, ms).outerHTML;
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Spending report ' + (month ? ml(month) : 'all months') + '</title><style>' + CSS + '</style></head><body>' + body + '</body></html>';
  }
  window.PwaReport = { build, document: document_ };
})();
