/* Analytics over parsed statements: categories, payment matching, dues, installments, monthly totals. */
(function (root) {
  'use strict';
  const r2 = (x) => Math.round(x * 100) / 100;
  const day = (iso) => Date.parse(iso + 'T00:00:00Z') / 86400000;

  const CATEGORIES = ['Groceries', 'Dining', 'Fuel', 'Transport', 'Car care', 'Travel', 'Remittance', 'Bills & subscriptions', 'Government & fees', 'Insurance', 'Shopping', 'Leisure', 'Services', 'Installments', 'Bank fees', 'Transfers', 'Cash', 'Other'];
  const RULES = [
    [/ASPORA/, 'Remittance'],
    [/AIR ARABIA|AIRLINE|FLYDUBAI|EMIRATES AIR|BOOKING\.COM|HOTEL|DTPC/, 'Travel'],
    [/ADNOC|ENOC|EPPCO|FUEL|PETROL|PETROLEUM|BPCL|SHELL/, 'Fuel'],
    [/CAR WASH|CARS WASH/, 'Car care'],
    [/SALIK|PARKING|VALET|TAXI|CAREEM|UBER|RTA|DARB|METRO/, 'Transport'],
    [/NOON ONE|NETFLIX|SPOTIFY|APPLE\.COM|GOOGLE|ANGHAMI|E& DIGITAL|ETISALAT|DU TELE|\bDU\b/, 'Bills & subscriptions'],
    [/DIGITAL DUBAI|FINANCE DEPART|DEWA|MUNICIPAL|GOVERNMENT/, 'Government & fees'],
    [/FIDELITY UNITED|INSURANCE|TAKAFUL|ASSURANCE/, 'Insurance'],
    [/SUPERMARKET|HYPERMARKET|HYPER MA|SUPERMARK|GROC|MINI MART|MARKET|UNION COOP|COOP|VIVA|LULU|CARREFOUR|NOON MINUTES|SPINNEYS|WAITROSE/, 'Groceries'],
    [/SMILES FOOD|CAFE|REST\b|RESTAURANT|OVEN|BAKERY|CONFECTION|MAJLIS|BALI|QLUB|LOKMET|KITCHEN|COFFEE|PIZZA|BURGER|TALABAT|DELIVEROO/, 'Dining'],
    [/IRONI|IRONING|LAUNDRY|TAILOR|SALON|BARBER/, 'Services'],
    [/PARK\b|ULTRA PARK|CINEMA|VOX|GAME/, 'Leisure'],
    [/AMAZON|NOON\b|NAMSHI|SHEIN|IKEA|SHARAF|JUMBO/, 'Shopping'],
  ];
  function categorize(t, overrides) {
    const m = (t.merchant || t.desc || '').toUpperCase();
    if (overrides && overrides[m]) return overrides[m];
    if (t.type === 'installment') return 'Installments';
    if (t.type === 'fee') return 'Bank fees';
    if (t.type === 'transfer') return 'Transfers';
    if (t.type === 'cash') return 'Cash';
    for (const [re, cat] of RULES) if (re.test(m)) return cat;
    return 'Other';
  }

  const signed = (t) => (t.dir === 'D' ? t.amount : -t.amount);

  function latestPerCard(statements) {
    const by = {};
    for (const s of statements) {
      if (s.cardKey === 'enbd_account') continue;
      const k = s.cardKey;
      if (!by[k] || (s.period.to || '') > (by[k].period.to || '')) by[k] = s;
    }
    return by;
  }

  /* Match bank outflows to card payment rows. Returns {links, internalIds}. */
  function matchPayments(statements) {
    const bank = statements.filter((s) => s.cardKey === 'enbd_account').flatMap((s) => s.txns);
    const cardPays = [];
    for (const s of statements) if (s.cardKey !== 'enbd_account') for (const t of s.txns) if (t.type === 'payment' && t.dir === 'C') cardPays.push({ cardKey: s.cardKey, refs: s.refs, t });
    const links = [], used = new Set(), internal = new Set();
    const outs = bank.filter((t) => t.dir === 'D' && (t.type === 'card_payment' || t.type === 'transfer'));
    for (const b of outs) {
      let hit = null;
      for (const c of cardPays) {
        if (used.has(c.t.id)) continue;
        if (Math.abs(c.t.amount - b.amount) > 0.01) continue;
        const dd = day(c.t.date) - day(b.date);
        if (dd < -3 || dd > 7) continue;
        if (b.type === 'card_payment' && b.target && !c.refs.includes(b.target)) continue;
        hit = c; break;
      }
      if (hit) { used.add(hit.t.id); links.push({ bankId: b.id, cardKey: hit.cardKey, cardTxnId: hit.t.id, amount: b.amount, date: b.date, via: b.type }); internal.add(b.id); }
      else if (b.type === 'card_payment') {
        const ck = Object.values(statements).find((s) => s.cardKey !== 'enbd_account' && s.refs.includes(b.target));
        links.push({ bankId: b.id, cardKey: ck ? ck.cardKey : null, cardTxnId: null, amount: b.amount, date: b.date, via: 'card_payment', target: b.target });
        internal.add(b.id);
      }
    }
    return { links, internal };
  }

  function dueStatus(s, links, manualPaid, today) {
    const T = s.summary.totalDue || 0, due = s.summary.dueDate, stmt = s.summary.stmtDate || s.period.to;
    const paid = links.filter((l) => l.cardKey === s.cardKey && l.date > stmt).reduce((a, l) => a + l.amount, 0);
    let status, label;
    if (T <= 0.005) { status = 'clear'; label = 'Nothing due'; }
    else if (manualPaid) { status = 'paid'; label = 'Marked paid'; }
    else if (paid >= T - 0.01) { status = 'paid'; label = 'Paid'; }
    else if (paid > 0) { status = 'partial'; label = 'Part-paid'; }
    else if (today > due) { status = 'late'; label = 'Past due, no payment on record'; }
    else if (today === due) { status = 'today'; label = 'Due today'; }
    else { status = 'upcoming'; label = 'Upcoming'; }
    const daysTo = Math.round(day(due) - day(today));
    return { status, label, paid: r2(paid), remaining: r2(Math.max(0, T - paid)), daysTo };
  }

  function addMonths(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }

  function build(statements, opts) {
    opts = opts || {};
    const today = opts.today, overrides = opts.overrides || {}, manual = opts.manualPaid || {};
    const { links, internal } = matchPayments(statements);
    const latest = latestPerCard(statements);

    const dues = Object.values(latest).map((s) => {
      const st = dueStatus(s, links, !!manual[s.id], today);
      const used = s.summary.limit ? r2(s.summary.limit - (s.summary.available !== undefined ? s.summary.available : 0)) : 0;
      return { cardKey: s.cardKey, name: s.cardName, ccy: s.ccy, stmtId: s.id, stmtDate: s.summary.stmtDate || s.period.to, due: s.summary.dueDate, totalDue: s.summary.totalDue, minDue: s.summary.minDue, balance: s.summary.balance, limit: s.summary.limit, used, utilization: s.summary.limit ? Math.min(1, (s.summary.limit - s.summary.available) / s.summary.limit) : 0, ...st };
    }).sort((a, b) => (a.due < b.due ? -1 : 1));

    /* all spending rows */
    const rows = [];
    for (const s of statements) {
      for (const t of s.txns) {
        const isBank = s.cardKey === 'enbd_account';
        if (isBank && internal.has(t.id)) continue;
        if (t.type === 'salam' || t.type === 'income') continue; // salary is never shown
        // account money out counts as spending unless it is a card payment (already in the card's own statement)
        const bankOut = isBank && t.dir === 'D' && (t.type === 'transfer' || t.type === 'cash' || t.type === 'other');
        const spend = (t.type === 'purchase' || t.type === 'fee' || t.type === 'installment' || bankOut);
        rows.push({ ...t, stmtId: s.id, cardName: s.cardName, category: categorize(t, overrides), spend, month: t.date.slice(0, 7) });
      }
    }
    rows.sort((a, b) => (a.date < b.date ? 1 : -1));

    const spend = rows.filter((r) => r.spend);
    const byMonth = {}, byCat = {};
    for (const r of spend) {
      const k = r.ccy + '|' + r.month;
      byMonth[k] = r2((byMonth[k] || 0) + signed(r));
      const c = r.ccy + '|' + r.month + '|' + r.category;
      byCat[c] = r2((byCat[c] || 0) + signed(r));
    }

    /* installments from latest statements */
    const plans = [];
    for (const s of Object.values(latest)) {
      const feeRows = s.txns.filter((t) => t.type === 'fee' && t.dir === 'D');
      (s.plans || []).forEach((p, i) => {
        const left = p.n - p.k;
        plans.push({ cardKey: s.cardKey, card: s.cardName, ccy: s.ccy, label: p.label || ('EMI ' + p.k + '/' + p.n), k: p.k, n: p.n, emi: p.emi, original: p.original, remaining: p.remaining, left, paymentsLeft: r2(left * p.emi), endMonth: addMonths((s.summary.stmtDate || s.period.to), left), fee: s.cardKey === 'dib' && i === 0 ? r2(feeRows.reduce((a, t) => a + t.amount, 0)) : 0 });
      });
    }
    const commitment = r2(plans.reduce((a, p) => a + p.emi + p.fee, 0));

    const bank = statements.filter((s) => s.cardKey === 'enbd_account').sort((a, b) => (a.period.to < b.period.to ? 1 : -1))[0] || null;
    const billedDue = r2(dues.filter((d) => d.ccy === 'AED').reduce((a, d) => a + d.remaining, 0));
    const aedBalance = r2(dues.filter((d) => d.ccy === 'AED').reduce((a, d) => a + (d.limit ? d.used : d.balance), 0));
    return { dues, rows, spend, byMonth, byCat, plans, commitment, links, bank, billedDue, aedBalance, latest };
  }

  const api = { build, categorize, CATEGORIES, matchPayments };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TrackerAnalytics = api;
})(typeof window !== 'undefined' ? window : globalThis);
