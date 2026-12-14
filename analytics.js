/* Analytics over parsed statements: categories, payment matching, dues, installments, monthly totals. */
(function (root) {
  'use strict';
  const r2 = (x) => Math.round(x * 100) / 100;
  const BANKS = ['enbd_account', 'sib_nre', 'sib_nro'];
  const isBank = (k) => BANKS.includes(k);
  const day = (iso) => Date.parse(iso + 'T00:00:00Z') / 86400000;

  const CATEGORIES = ['Groceries', 'Dining', 'Fuel', 'Transport', 'Car care', 'Travel', 'Remittance', 'Family support', 'Own account', 'Bills & subscriptions', 'Government & fees', 'Insurance', 'Shopping', 'Leisure', 'Services', 'Health', 'Installments', 'Bank fees', 'Transfers', 'Cash', 'Other'];
  const RULES = [
    [/ASPORA/, 'Remittance'],
    [/AIR ARABIA|AIRLINE|FLYDUBAI|EMIRATES AIR|BOOKING\.COM|HOTEL|DTPC/, 'Travel'],
    [/ADNOC|ENOC|EPPCO|FUEL|PETROL|PETROLEUM|BPCL|SHELL/, 'Fuel'],
    [/CAR WASH|CARS WASH|CAR CARE|AUTO MAINT|MAINTENANCE|GARAGE|TYRE/, 'Car care'],
    [/PHARMACY|CLINIC|MEDICAL|HOSPITAL|DENTAL/, 'Health'],
    [/SALIK|PARKING|VALET|TAXI|CAREEM|UBER|\bRTA\b|DARB|METRO/, 'Transport'],
    [/NOON ONE|NETFLIX|SPOTIFY|APPLE\.COM|GOOGLE|ANGHAMI|E& DIGITAL|ETISALAT|DU TELE|\bDU\b/, 'Bills & subscriptions'],
    [/DIGITAL DUBAI|FINANCE DEPART|DEWA|MUNICIPAL|GOVERNMENT/, 'Government & fees'],
    [/FIDELITY UNITED|INSURANCE|TAKAFUL|ASSURANCE/, 'Insurance'],
    [/SUPERMARKET|HYPERMARKET|HYPER MA|SUPERMARK|GROC|MINI MART|MARKET|UNION COOP|COOP|VIVA|LULU|CARREFOUR|NOON MINUTES|SPINNEYS|WAITROSE/, 'Groceries'],
    [/SMILES FOOD|CAFE|REST\b|RESTAURAN|\bRES\b|OVEN|BAKERY|CONFECTION|MAJLIS|BALI|QLUB|LOKMET|KITCHEN|COFFEE|PIZZA|BURGER|TALABAT|DELIVEROO/, 'Dining'],
    [/IRONI|IRONING|LAUNDRY|TAILOR|SALON|BARBER/, 'Services'],
    [/PARK\b|ULTRA PARK|CINEMA|VOX|GAME|ENTERTAINMENT/, 'Leisure'],
    [/AMAZON|NOON\b|NAMSHI|SHEIN|IKEA|SHARAF|JUMBO/, 'Shopping'],
  ];
  function categorize(t, overrides) {
    const m = (t.merchant || t.desc || '').toUpperCase();
    if (overrides && overrides[m]) return overrides[m];
    if (t.own) return 'Own account';
    if (t.family) return 'Family support';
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
      if (isBank(s.cardKey)) continue;
      const k = s.cardKey;
      if (!by[k] || (s.period.to || '') > (by[k].period.to || '')) by[k] = s;
    }
    return by;
  }

  /* Match bank outflows to card payment rows. Returns {links, internalIds}. */
  function matchPayments(statements) {
    const bank = statements.filter((s) => isBank(s.cardKey)).flatMap((s) => s.txns);
    const cardPays = [];
    for (const s of statements) if (!isBank(s.cardKey)) for (const t of s.txns) if (t.type === 'payment' && t.dir === 'C') cardPays.push({ cardKey: s.cardKey, refs: s.refs, t });
    const links = [], used = new Set(), internal = new Set();
    const outs = bank.filter((t) => t.dir === 'D' && (t.type === 'card_payment' || t.type === 'transfer'));
    for (const b of outs) {
      let hit = null;
      for (const c of cardPays) {
        if (used.has(c.t.id)) continue;
        if (Math.abs(c.t.amount - b.amount) > 0.01 || c.t.ccy !== b.ccy) continue;
        const dd = day(c.t.date) - day(b.date);
        if (dd < -3 || dd > 7) continue;
        if (b.type === 'card_payment' && b.target && !c.refs.includes(b.target)) continue;
        hit = c; break;
      }
      if (hit) { used.add(hit.t.id); links.push({ bankId: b.id, cardKey: hit.cardKey, cardTxnId: hit.t.id, amount: b.amount, date: b.date, via: b.type }); internal.add(b.id); }
      else if (b.type === 'transfer' && b.ccy === 'INR') { // an INR bill payment whose card credit is not in the uploaded statements yet: equal to the card's total due, paid after the statement date
        const st = Object.values(latestPerCard(statements)).find((s) => s.ccy === 'INR' && s.summary.totalDue > 0 && Math.abs(s.summary.totalDue - b.amount) <= 0.01 && b.date >= (s.summary.stmtDate || s.period.to) && day(b.date) - day(s.summary.dueDate) <= 10);
        if (st) { links.push({ bankId: b.id, cardKey: st.cardKey, cardTxnId: null, amount: b.amount, date: b.date, via: 'transfer' }); internal.add(b.id); }
      }
      else if (b.type === 'card_payment') {
        const ck = Object.values(statements).find((s) => !isBank(s.cardKey) && s.refs.includes(b.target));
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

  /* INR accounts, plus each Aspora credit paired by date with the AED card purchases that funded it (best effort). */
  function indiaView(statements, rows) {
    const accounts = ['sib_nre', 'sib_nro'].map((k) => statements.filter((s) => s.cardKey === k).sort((a, b) => (a.period.to < b.period.to ? 1 : -1))[0]).filter(Boolean)
      .map((s) => ({ key: s.cardKey, name: s.cardName, stmt: s, closing: s.summary.closing, period: s.period, in: r2(s.txns.filter((t) => t.dir === 'C').reduce((a, t) => a + t.amount, 0)), out: r2(s.txns.filter((t) => t.dir === 'D').reduce((a, t) => a + t.amount, 0)) }));
    const seen = {}, credits = [];
    for (const s of statements) if (s.cardKey === 'sib_nre') for (const t of s.txns) if (t.dir === 'C' && t.remit && !seen[t.id]) { seen[t.id] = 1; credits.push(t); }
    credits.sort((a, b) => (a.date < b.date ? -1 : 1));
    const buys = rows.filter((r) => r.ccy === 'AED' && r.dir === 'D' && /ASPORA/i.test(r.merchant || r.desc)).sort((a, b) => (a.date < b.date ? -1 : 1));
    const used = new Set();
    const pairs = credits.map((c) => {
      const mine = buys.filter((b) => !used.has(b.id) && day(c.date) - day(b.date) >= -1 && day(c.date) - day(b.date) <= 6);
      mine.forEach((b) => used.add(b.id));
      const aed = r2(mine.reduce((a, b) => a + b.amount, 0));
      return { credit: c, aed, inrPerAed: aed > 0 ? r2(c.amount / aed) : null, count: mine.length };
    });
    // own-account moves: a debit in one SIB account matched to an equal credit in the other, so the spending is counted once, when it leaves the second account
    const own = [];
    for (const s of statements) if (s.cardKey === 'sib_nre' || s.cardKey === 'sib_nro') for (const t of s.txns) if (t.own) own.push({ ...t, acctKey: s.cardKey });
    const dedup = (a) => { const m = {}; return a.filter((t) => (m[t.id] ? false : (m[t.id] = 1))); };
    const outs = dedup(own.filter((t) => t.dir === 'D')), ins = dedup(own.filter((t) => t.dir === 'C')), taken = new Set();
    const moves = outs.map((o) => {
      const hit = ins.find((i) => !taken.has(i.id) && i.acctKey !== o.acctKey && Math.abs(i.amount - o.amount) < 0.01 && Math.abs(day(i.date) - day(o.date)) <= 3);
      if (hit) taken.add(hit.id);
      return { out: o, to: hit ? hit.acctKey : null };
    });
    const movedTotal = r2(moves.reduce((a, m) => a + m.out.amount, 0)), movedTracked = r2(moves.filter((m) => m.to).reduce((a, m) => a + m.out.amount, 0));
    return { accounts, pairs, movedTotal, movedTracked };
  }

  // The same account activity can arrive in two statements (a monthly one and a longer one) worded differently, so ids differ.
  // Date, direction, amount and running balance are the same in both: keep each once, preferring the shorter statement.
  function dedupBanks(statements) {
    const seen = new Set(), keep = {};
    statements.filter((s) => isBank(s.cardKey)).sort((a, b) => (day(a.period.to) - day(a.period.from)) - (day(b.period.to) - day(b.period.from))).forEach((s) => {
      keep[s.id] = s.txns.filter((t) => { if (t.balance === undefined) return true; const k = [s.cardKey, t.date, t.dir, t.amount, t.balance].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
    });
    return statements.map((s) => (keep[s.id] && keep[s.id].length !== s.txns.length ? { ...s, txns: keep[s.id] } : s));
  }

  function build(statements, opts) {
    const original = statements;
    statements = dedupBanks(statements);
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
    // Cash-on-EMI is a loan: its proceeds are not income and its repayments are not spending (the cash is counted when it leaves the account).
    const refOf = (d) => (String(d).match(/reference no\. (\d+)/) || [])[1];
    const loanRefs = new Set(Object.keys(overrides).filter((k) => k.startsWith('#LOAN:')).map((k) => k.slice(6))); // plan numbers the owner marked as loans
    for (const s of statements) {
      const co = s.txns.filter((t) => /COCEMI/i.test(t.desc) && t.dir === 'D');
      s.txns.forEach((t) => { if (t.dir === 'C' && /EPP Booking/i.test(t.desc) && refOf(t.desc) && co.some((c) => c.date === t.date && Math.abs(c.amount - t.amount) < 0.01)) loanRefs.add(refOf(t.desc)); });
    }
    const isDebt = (t) => !isBank(t.cardKey || '') && (/COCEMI/i.test(t.desc) || (/EPP (Booking|Installment)|Early Settlement/i.test(t.desc) && loanRefs.has(refOf(t.desc))));
    const rows = [], taken = new Set(); // a transaction in two overlapping statements counts once
    for (const s of statements) {
      for (const t of s.txns) {
        if (taken.has(t.id)) continue;
        taken.add(t.id);
        const inBank = isBank(s.cardKey);
        if (inBank && internal.has(t.id)) continue;
        if (t.type === 'salam') continue;
        // account money out counts as spending unless it is a card payment (already in the card's own statement)
        const bankOut = inBank && !t.own && t.dir === 'D' && (t.type === 'transfer' || t.type === 'cash' || t.type === 'other');
        const debt = isDebt({ ...t, cardKey: s.cardKey });
        const spend = !debt && (t.type === 'purchase' || t.type === 'fee' || t.type === 'installment' || bankOut);
        rows.push({ ...t, stmtId: s.id, cardName: s.cardName, category: debt ? 'Loan repayment' : categorize(t, overrides), spend, debt, month: t.date.slice(0, 7) });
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

    const bank = original.filter((s) => s.cardKey === 'enbd_account').sort((a, b) => (a.period.to < b.period.to ? 1 : -1))[0] || null;
    const india = indiaView(statements, rows);
    const billedDue = r2(dues.filter((d) => d.ccy === 'AED').reduce((a, d) => a + d.remaining, 0));
    const aedBalance = r2(dues.filter((d) => d.ccy === 'AED').reduce((a, d) => a + (d.limit ? d.used : d.balance), 0));
    return { statements, dues, rows, spend, byMonth, byCat, plans, commitment, links, bank, india, billedDue, aedBalance, latest };
  }

  const api = { build, categorize, CATEGORIES, matchPayments, isBank };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TrackerAnalytics = api;
})(typeof window !== 'undefined' ? window : globalThis);
