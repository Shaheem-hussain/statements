(function () {
  'use strict';
  const P = window.StatementParsers, A = window.TrackerAnalytics;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const pad = (n) => String(n).padStart(2, '0');
  const r2 = (x) => Math.round(x * 100) / 100;

  /* ---------- tiny DOM helpers (all text via textContent) ---------- */
  function h(tag, a) {
    const e = document.createElement(tag);
    if (a) for (const k in a) {
      const v = a[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (let i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach((x) => add(e, x));
    else e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  const NS = 'http://www.w3.org/2000/svg';
  function sv(tag, a) {
    const e = document.createElementNS(NS, tag);
    if (a) for (const k in a) e.setAttribute(k, a[k]);
    for (let i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }

  /* ---------- formatting ---------- */
  const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nfIN = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function money(n, ccy) { const v = Math.abs(n); return (n < 0 ? '−' : '') + (ccy === 'INR' ? '₹' + nfIN.format(v) : 'AED ' + nf.format(v)); }
  const SECRET = 'Regular credit'; // shown instead of the salary label, name and amount
  const amt = (n, ccy, cls) => h('span', { class: 'amt ' + (cls || '') }, money(n, ccy));
  function dfmt(iso, y) { if (!iso) return '—'; const d = new Date(iso + 'T00:00:00Z'); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + (y ? ' ' + d.getUTCFullYear() : ''); }
  function mlabel(ym, short) { const [y, m] = ym.split('-'); return (short ? MONTHS[+m - 1] : MONTHS_LONG[+m - 1]) + (short ? '' : ' ' + y); }
  function todayIso() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  /* ---------- identity colors (fixed per card: categorical slots in order) ---------- */
  const CARD_SLOT = { enbd_noon: 1, enbd_lulu: 2, ei: 3, dib: 4, amex: 5, sbi: 6, enbd_account: 7, sib_nre: 8, sib_nro: 3 };
  const cardDot = (k) => h('span', { class: 'dot', style: 'background:var(--s' + (CARD_SLOT[k] || 8) + ')' });
  const CAT_SLOT = { Remittance: 1, Installments: 2, Groceries: 3, Fuel: 4, Dining: 5, Travel: 6, Insurance: 7 };

  /* ---------- state ---------- */
  const S = {
    tab: 'overview', from: '', to: '', month: null, cat: 'All', card: 'All', q: '', limit: 40,
    statements: [], overrides: {}, names: {}, manualPaid: {}, settings: { inrRate: '' }, profile: null, seen: {}, session: null, pin: null, locked: false, sync: null,
    persist: true, storeNote: '', loaded: false, uploads: [], hide: false, gate: '',
  };
  try { S.hide = localStorage.getItem('hide') === '1'; } catch (e) { /* storage may be unavailable */ }

  /* ---------- persistence (IndexedDB on this device) ---------- */
  const DB = window.PwaStore;
  let chain = Promise.resolve();
  const Sy = window.PwaSync;
  let driveTimer = null;
  function schedDrive() { clearTimeout(driveTimer); driveTimer = setTimeout(() => { if (S.session && !S.locked) syncDrive(true); }, 4000); }
  function save(id, data) {
    const body = JSON.parse(JSON.stringify(data));
    if (id === 'rules' || id === 'paid' || id === 'names' || id === 'seen') { Sy.noteMap(id, body.map); schedDrive(); }
    else if (id.slice(0, 3) === 'st_') { Sy.noteStatement(id.slice(3)); schedDrive(); }
    chain = chain.then(() => DB.set(id, body)).catch(() => { S.storeNote = 'Could not save on this device. Changes last until you close the app.'; render(); });
    return chain;
  }
  function remove(id) { if (id.slice(0, 3) === 'st_') { Sy.noteRemoved(id.slice(3)); schedDrive(); } chain = chain.then(() => DB.del(id)).catch(() => {}); return chain; }
  async function initStore() {
    try {
      const docs = await DB.all();
      docs.forEach((d) => {
        const v = d.data;
        if (d.id === 'profile') S.profile = v;
        else if (d.id === 'rules') S.overrides = v.map || {};
        else if (d.id === 'paid') S.manualPaid = v.map || {};
        else if (d.id === 'names') S.names = v.map || {};
        else if (d.id === 'settings') S.settings = Object.assign(S.settings, v);
        else if (d.id === 'seen') S.seen = v.map || {};
        else if (d.id === 'synclog') S.syncLog = v;
        else if (d.id === 'syncmeta') Sy.load(v);
        else if (d.id === 'session') S.session = v;
        else if (d.id === 'pin') S.pin = v;
        else if (d.id.slice(0, 3) === 'st_') S.statements.push(v);
      });
    } catch (e) { S.storeNote = 'Saving is not available here. Data lasts until you close the app.'; }
    { const m = Sy.meta(); [['rules', S.overrides], ['paid', S.manualPaid], ['names', S.names], ['seen', S.seen]].forEach(([id, v]) => { if (!m.base[id]) m.base[id] = JSON.parse(JSON.stringify(v || {})); }); }
    S.statements.filter((x) => /_null$/.test(x.id)).forEach((x) => remove('st_' + x.id)); // saved by an older version that could not read the layout
    S.statements = S.statements.filter((x) => !/_null$/.test(x.id));
    S.loaded = true;
    S.locked = !!(S.session && S.pin);
    if (!S.statements.length && !S.profile) S.tab = 'upload';
    render();
    if (S.session && !S.locked) afterUnlock();
  }

  /* ---------- passwords ---------- */
  function candidates(p) {
    if (!p) return [];
    const n = (p.first || '').replace(/[^A-Za-z]/g, '').slice(0, 4);
    const m = (p.dob || '').match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!n || !m) return [];
    const dd = pad(+m[1]), mm = pad(+m[2]), yyyy = m[3];
    const out = [
      { id: 'enbd', pw: n.toUpperCase() + dd + mm },
      { id: 'amex', pw: dd + mm + yyyy },
    ];
    out.push({ id: 'sib', pw: n.toLowerCase() + dd + mm });
    if (p.mobile) out.push({ id: 'dib', pw: n.toLowerCase() + p.mobile });
    (p.sbi || '').split(/[\s,]+/).filter(Boolean).forEach((l) => out.push({ id: 'sbi', pw: dd + mm + yyyy + l }));
    return out;
  }
  async function openPdf(buf, extra) {
    const tries = [undefined].concat(extra ? [extra] : candidates(S.profile).map((c) => c.pw));
    let last;
    for (const pw of tries) {
      try { return await P.extractPages(window.pdfjsLib, new Uint8Array(buf.slice(0)), pw); }
      catch (e) { if (e && e.name === 'PasswordException') { last = e; continue; } throw e; }
    }
    throw last || new Error('Could not open the file');
  }

  /* ---------- upload ---------- */
  async function handleFiles(files) {
    for (const f of Array.from(files)) await processFile(f);
  }
  async function processFile(file, buf, manualPw, item) {
    item = item || { name: file.name, state: 'work', msg: 'Reading' };
    if (!S.uploads.includes(item)) S.uploads.unshift(item);
    item.state = 'work'; render();
    try {
      buf = buf || (await file.arrayBuffer());
      item.buf = buf;
      if (!window.pdfjsLib) throw new Error('The PDF reader did not load. Check your connection and reload.');
      const pages = await openPdf(buf, manualPw);
      item.lines = pages.flat(); // kept so a failed read can be reported
      const st = P.parseStatement(pages);
      item.stmt = st; item.state = st.ok ? 'ok' : 'warn';
      await addStatement(st);
      delete item.buf; delete item.lines;
    } catch (e) {
      item.state = 'error'; item.err = (e && e.message) || '';
      item.needPw = e && e.name === 'PasswordException';
      item.msg = item.needPw ? 'The saved password rules did not open this file. Enter its password below.' : (e && e.message) || 'Could not read this file';
    }
    render();
  }
  function saveProfile(p) { S.profile = p; return save('profile', p); }

  /* ---------- chart bits ---------- */
  const tip = h('div', { class: 'tip', role: 'status' });
  function tipOn(el, text) {
    const show = (ev) => { tip.textContent = text; tip.style.display = 'block'; const r = el.getBoundingClientRect(); tip.style.left = Math.min(window.innerWidth - 150, Math.max(8, r.left + r.width / 2 - 70)) + 'px'; tip.style.top = Math.max(8, r.top - 34) + 'px'; };
    el.addEventListener('pointerenter', show); el.addEventListener('focus', show);
    el.addEventListener('pointerleave', () => { tip.style.display = 'none'; }); el.addEventListener('blur', () => { tip.style.display = 'none'; });
  }
  function hbars(items, ccy, total, onPick, selLabel) {
    const max = Math.max.apply(null, items.map((i) => Math.abs(i.v)).concat([1]));
    return h('div', { class: 'hbars' }, items.map((i) => {
      const row = h('div', Object.assign({ class: 'hrow' + (onPick ? ' pick' : '') + (selLabel === i.label ? ' sel' : ''), tabindex: '0' }, onPick ? { role: 'button', 'aria-pressed': String(selLabel === i.label), onclick: () => onPick(i.label), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(i.label); } } } : {}),
        h('div', { class: 'hlab' }, i.label),
        h('div', { class: 'htrack' }, h('div', { class: 'hfill', style: 'width:' + Math.max(1.5, (Math.abs(i.v) / max) * 100) + '%' })),
        h('div', { class: 'hval' }, amt(i.v, ccy), total ? h('span', { class: 'pct' }, Math.round((Math.abs(i.v) / total) * 100) + '%') : null));
      tipOn(row, i.label + ': ' + money(i.v, ccy) + (total ? ' (' + Math.round((Math.abs(i.v) / total) * 100) + '%)' : ''));
      return row;
    }));
  }
  function columns(items, ccy, sel, onPick) {
    const max = Math.max.apply(null, items.map((i) => i.v).concat([1])), W = 100 / Math.max(items.length, 1);
    const wrap = h('div', { class: 'cols' });
    items.forEach((i) => {
      const b = h('button', { class: 'col' + (i.key === sel ? ' sel' : ''), 'aria-label': i.label + ' ' + money(i.v, ccy), onclick: () => onPick(i.key) },
        h('span', { class: 'colbar', style: 'height:' + Math.max(3, (i.v / max) * 100) + '%' }), h('span', { class: 'collab' }, i.label));
      tipOn(b, i.label + ': ' + money(i.v, ccy));
      wrap.append(b);
    });
    return wrap;
  }
  function segBar(parts, ccy) { // part-to-whole, <= 6 segments, 2px gaps
    const total = parts.reduce((a, p) => a + p.v, 0) || 1;
    const bar = h('div', { class: 'seg' });
    parts.forEach((p) => { const s = h('span', { class: 'segp', style: 'flex:' + p.v + ';background:var(--s' + p.slot + ')', tabindex: '0' }); tipOn(s, p.label + ': ' + money(p.v, ccy)); bar.append(s); });
    const leg = h('div', { class: 'segleg' }, parts.map((p) => h('span', { class: 'lg' }, h('span', { class: 'dot', style: 'background:var(--s' + p.slot + ')' }), p.label + ' ', amt(p.v, ccy))));
    return h('div', null, bar, leg);
  }

  /* ---------- components ---------- */
  const STATUS = {
    late: { cls: 'bad', icon: '!', t: 'Past due' }, today: { cls: 'warn', icon: '●', t: 'Due today' }, upcoming: { cls: 'mute', icon: '○', t: 'Upcoming' },
    paid: { cls: 'good', icon: '✓', t: 'Paid' }, partial: { cls: 'warn', icon: '◐', t: 'Part-paid' }, clear: { cls: 'good', icon: '✓', t: 'Nothing due' },
  };
  const pill = (st) => { const s = STATUS[st] || STATUS.upcoming; return h('span', { class: 'pill ' + s.cls }, h('span', { 'aria-hidden': 'true' }, s.icon), s.t); };
  const card = (...kids) => h('section', { class: 'card' }, kids);
  const stat = (label, val, sub) => h('div', { class: 'stat' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, val), sub ? h('div', { class: 'sub' }, sub) : null);
  const btn = (label, fn, cls) => h('button', { class: 'btn ' + (cls || ''), type: 'button', onclick: fn }, label);

  function dueWhen(d) {
    if (d.status === 'late') return Math.abs(d.daysTo) + (Math.abs(d.daysTo) === 1 ? ' day' : ' days') + ' ago';
    if (d.daysTo === 0) return 'today';
    return 'in ' + d.daysTo + (d.daysTo === 1 ? ' day' : ' days');
  }

  function emptyState() {
    return card(h('h2', null, 'Add your first statement'),
      h('p', { class: 'lead' }, 'Drop in a card or bank statement PDF. It is unlocked and read in this browser, and only the parsed rows are saved.'),
      h('p', null, 'Supported: ENBD (noon, LuLu and account), Emirates Islamic, DIB, AMEX, SBI and South Indian Bank NRE and NRO.'),
      btn('Fetch from Gmail', () => syncGmail(false), 'primary'), btn('Add PDFs by hand', () => { S.tab = 'upload'; render(); }));
  }

  /* ---------- views ---------- */
  function vOverview(D) {
    if (!S.statements.length) return emptyState();
    const aed = D.dues.filter((d) => d.ccy === 'AED'), inr = D.dues.filter((d) => d.ccy === 'INR');
    const owing = aed.filter((d) => d.remaining > 0.005);
    const late = owing.filter((d) => d.status === 'late').length, tod = owing.filter((d) => d.status === 'today').length;
    const parts = owing.slice().sort((a, b) => b.remaining - a.remaining).map((d) => ({ label: d.name, v: d.remaining, slot: CARD_SLOT[d.cardKey] || 8 }));
    const hero = card(
      h('div', { class: 'k' }, 'Billed and unpaid on AED cards'),
      h('div', { class: 'hero' }, amt(D.billedDue, 'AED')),
      h('div', { class: 'sub' }, [late ? late + ' past due' : null, tod ? tod + ' due today' : null, owing.length - late - tod ? (owing.length - late - tod) + ' upcoming' : null].filter(Boolean).join('  ·  ') || 'Everything is settled'),
      parts.length ? segBar(parts, 'AED') : null,
      inr.length && inr[0].remaining > 0 ? h('div', { class: 'inr-line' }, 'SBI (separate, INR): ', amt(inr[0].remaining, 'INR'), ' due ' + dfmt(inr[0].due)) : null,
      D.bank ? h('div', { class: 'cover' }, 'ENBD account was ', amt(D.bank.summary.closing, 'AED'), ' on ' + dfmt(D.bank.period.to) + '. After these dues: ', amt(D.bank.summary.closing - D.billedDue, 'AED'), '.') : null,
      h('div', { class: 'note' }, 'Payment status comes from statements you have uploaded. Mark a card paid in Dues if you settled it outside them.'));

    const next = card(h('div', { class: 'row between' }, h('h2', null, 'Next up'), btn('All dues', () => { S.tab = 'dues'; render(); }, 'link')),
      h('div', { class: 'list' }, D.dues.filter((d) => d.remaining > 0.005).slice(0, 4).map((d) => h('div', { class: 'li' },
        h('div', { class: 'li-main' }, cardDot(d.cardKey), h('div', null, h('div', { class: 'strong' }, d.name), h('div', { class: 'sub' }, 'Due ' + dfmt(d.due) + ' · ' + dueWhen(d)))),
        h('div', { class: 'li-end' }, amt(d.remaining, d.ccy), pill(d.status))))));

    const months = monthsFor('AED');
    const sel = S.month && months.includes(S.month) ? S.month : months[months.length - 1];
    const spend = h('div', null);
    if (sel) {
      const rowsM = D.spend.filter((r) => r.ccy === 'AED' && r.month === sel && !isNonSpendFilter(r));
      const total = r2(rowsM.reduce((a, r) => a + (r.dir === 'D' ? r.amount : -r.amount), 0));
      const cats = catTotals(rowsM).slice(0, 7);
      const trend = months.slice(-6).map((m) => ({ key: m, label: mlabel(m, true), v: Math.max(0, D.byMonth['AED|' + m] || 0) }));
      add(spend, card(h('div', { class: 'row between' }, h('h2', null, 'Spending in ' + mlabel(sel)), h('div', { class: 'k' }, 'AED, by transaction date')),
        h('div', { class: 'big' }, amt(total, 'AED')),
        monthPrev(months, sel, D),
        cats.length ? hbars(cats.map((c) => ({ label: c.cat, v: c.v })), 'AED', total, (cat) => { S.tab = 'spending'; S.month = sel; S.from = ''; S.to = ''; S.cat = 'All'; S.pc = cat; S.pq = ''; S.card = 'All'; S.q = ''; S.limit = 40; render(); toTxns(); }) : h('p', { class: 'sub' }, 'No spending in this month.'),
        trend.length > 1 ? h('div', null, h('div', { class: 'k mt' }, 'Month by month'), columns(trend, 'AED', sel, (k) => { S.month = k; render(); })) : null,
        h('div', { class: 'note' }, 'Statement cycles differ per card, so the newest month can be partly filled until every card has a later statement.')));
    }
    const commit = D.plans.length ? card(h('div', { class: 'row between' }, h('h2', null, 'Fixed monthly installments'), btn('Plans', () => { S.tab = 'plans'; render(); }, 'link')),
      h('div', { class: 'big' }, amt(D.commitment, 'AED')), h('div', { class: 'sub' }, D.plans.length + ' plans across ' + new Set(D.plans.map((p) => p.cardKey)).size + ' cards. The last one ends ' + mlabel(D.plans.map((p) => p.endMonth).sort().pop()) + '.')) : null;
    return h('div', { class: 'stack' }, hero, next, spend, commit);
  }
  function isNonSpendFilter() { return false; }
  function monthsFor(ccy) { const set = new Set(); for (const k in (S._D ? S._D.byMonth : {})) { const [c, m] = k.split('|'); if (c === ccy) set.add(m); } return Array.from(set).sort(); }
  function monthPrev(months, sel, D) {
    const i = months.indexOf(sel); if (i < 1) return null;
    const cur = D.byMonth['AED|' + sel] || 0, prev = D.byMonth['AED|' + months[i - 1]] || 0, diff = r2(cur - prev);
    return h('div', { class: 'sub' }, (diff >= 0 ? 'Up ' : 'Down ') + money(Math.abs(diff), 'AED') + ' on ' + mlabel(months[i - 1]));
  }
  function catTotals(rows) {
    const m = {}; rows.forEach((r) => { m[r.category] = (m[r.category] || 0) + (r.dir === 'D' ? r.amount : -r.amount); });
    return Object.keys(m).map((cat) => ({ cat, v: r2(m[cat]) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  }

  function vDues(D) {
    if (!S.statements.length) return emptyState();
    const cards = D.dues.map((d) => card(
      h('div', { class: 'row between' }, h('div', { class: 'li-main' }, cardDot(d.cardKey), h('div', null, h('h3', null, d.name), h('div', { class: 'sub' }, 'Statement ' + dfmt(d.stmtDate, true)))), pill(d.status)),
      h('div', { class: 'grid3' }, stat('Total due', amt(d.totalDue, d.ccy)), stat('Minimum', amt(d.minDue, d.ccy)), stat('Due date', dfmt(d.due, true), d.totalDue > 0 ? dueWhen(d) : null)),
      d.limit ? h('div', null, h('div', { class: 'meter', role: 'img', 'aria-label': Math.round(d.utilization * 100) + '% of limit used' }, h('span', { style: 'width:' + Math.round(d.utilization * 100) + '%' })), h('div', { class: 'sub' }, Math.round(d.utilization * 100) + '% of ' + money(d.limit, d.ccy) + ' limit used')) : null,
      d.totalDue > 0 ? h('div', { class: 'row' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!S.manualPaid[d.stmtId], onchange: (e) => { S.manualPaid[d.stmtId] = e.target.checked; save('paid', { map: S.manualPaid }); render(); } }), 'I paid this outside the statements I uploaded')) : null));
    return h('div', { class: 'stack' }, h('div', { class: 'grid2' }, cards));
  }

  function filterRows(D, ccy, cardKeys) {
    return D.rows.filter((r) => r.ccy === ccy && r.spend && (!cardKeys || cardKeys.includes(r.cardKey)));
  }
  function spendingView(D, ccy, cardKeys) {
    let rows = filterRows(D, ccy, cardKeys);
    const months = Array.from(new Set(rows.map((r) => r.month))).sort();
    const cats = Array.from(new Set(rows.map((r) => r.category))).sort();
    const cardsIn = Array.from(new Set(rows.map((r) => r.cardKey)));
    const f = rows.filter((r) => (!S.month || r.month === S.month) && (!S.from || r.date >= S.from) && (!S.to || r.date <= S.to) && (S.cat === 'All' || r.category === S.cat) && (S.card === 'All' || r.cardKey === S.card) && (!S.q || (r.merchant + ' ' + r.desc + ' ' + whoName(r)).toUpperCase().includes(S.q.toUpperCase())));
    const total = r2(f.reduce((a, r) => a + (r.dir === 'D' ? r.amount : -r.amount), 0));
    const ct = catTotals(rows.filter((r) => (!S.month || r.month === S.month) && (!S.from || r.date >= S.from) && (!S.to || r.date <= S.to) && (S.card === 'All' || r.cardKey === S.card) && (!S.q || (r.merchant + ' ' + r.desc + ' ' + whoName(r)).toUpperCase().includes(S.q.toUpperCase())))); // all categories in the chosen period, so the chart stays usable while one is selected
    const pc = S.pc && cats.includes(S.pc) ? S.pc : '', pq = S.pq || '';
    const pickCat = (cat) => { S.pc = pc === cat ? '' : cat; S.pq = ''; S.limit = 40; render(); if (S.pc) toTxns(); };
    const gk = (r) => (A.isBank(r.cardKey) && (r.type === 'transfer' || r.type === 'income') && whoName(r)) || r.merchant;
    const fpc = f.filter((r) => !pc || r.category === pc), totalPc = r2(fpc.reduce((a, r) => a + (r.dir === 'D' ? r.amount : -r.amount), 0)), fp = fpc.filter((r) => !pq || gk(r) === pq); // taps only narrow the lists below, not the totals above
    const merch = {}; fpc.forEach((r) => { merch[gk(r)] = (merch[gk(r)] || 0) + (r.dir === 'D' ? r.amount : -r.amount); });
    const mAll0 = Object.keys(merch).map((m) => ({ label: m, v: r2(merch[m]) })), pairs = [];
    mAll0.filter((x) => x.v < 0).forEach((n) => { const p = mAll0.find((x) => x.v > 0 && Math.abs(x.v + n.v) < 0.01); if (p) { pairs.push(p.label + ' ' + money(p.v, ccy) + ' cancelled by ' + n.label); p.v = 0; n.v = 0; } }); // a charge turned into an installment plan, or refunded in full
    const mAll = mAll0.filter((x) => x.v !== 0), posAll = mAll.filter((x) => x.v > 0).sort((a, b) => b.v - a.v), negAll = mAll.filter((x) => x.v < 0).sort((a, b) => a.v - b.v);
    const top = posAll.slice(0, 15), topSum = r2(top.reduce((a, x) => a + x.v, 0)), restSum = r2(posAll.slice(15).reduce((a, x) => a + x.v, 0)), negSum = r2(negAll.reduce((a, x) => a + x.v, 0));
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Month' }, [h('button', { class: 'chip' + (!S.month ? ' on' : ''), onclick: () => { S.month = null; S.from = ''; S.to = ''; render(); } }, 'All')].concat(months.map((m) => h('button', { class: 'chip' + (S.month === m ? ' on' : ''), onclick: () => { S.month = m; S.from = ''; S.to = ''; render(); } }, mlabel(m, true) + ' ' + m.slice(2, 4)))));
    const hasRange = !!(S.from || S.to);
    const setRange = (k, v) => { S[k] = v; S.month = null; S.limit = 40; render(); };
    const range = h('div', { class: 'filters range' },
      h('label', { class: 'fld' }, h('span', { class: 'k' }, 'From'), h('input', { type: 'date', value: S.from, max: S.to || undefined, 'aria-label': 'From date', onchange: (e) => setRange('from', e.target.value) })),
      h('label', { class: 'fld' }, h('span', { class: 'k' }, 'To'), h('input', { type: 'date', value: S.to, min: S.from || undefined, 'aria-label': 'To date', onchange: (e) => setRange('to', e.target.value) })),
      hasRange ? btn('Clear dates', () => { S.from = ''; S.to = ''; render(); }, 'link') : null);
    const SORTS_ = ['Newest first', 'Oldest first', 'Largest first', 'Smallest first'];
    const sel = (opts, val, fn, label) => h('select', { 'aria-label': label, onchange: (e) => fn(e.target.value) }, opts.map((o) => h('option', { value: o, selected: o === val }, o)));
    const filters = h('div', { class: 'filters' },
      sel(SORTS_, S.sort || SORTS_[0], (v) => { S.sort = v; S.limit = 40; render(); }, 'Sort'),
      sel(['All'].concat(cats), S.cat, (v) => { S.cat = v; S.limit = 40; render(); }, 'Category'),
      cardKeys && cardKeys.length === 1 ? null : h('select', { 'aria-label': 'Card', onchange: (e) => { S.card = e.target.value; S.limit = 40; render(); } }, [h('option', { value: 'All' }, 'All cards')].concat(cardsIn.map((k) => h('option', { value: k, selected: S.card === k }, P.CARDS[k].name)))),
      h('input', { type: 'search', placeholder: 'Search merchants', value: S.q, 'aria-label': 'Search', oninput: (e) => { S.q = e.target.value; S.limit = 40; clearTimeout(S._t); S._t = setTimeout(() => { render(); const i = document.querySelector('input[type=search]'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 250); } }));
    let flow = null; // ENBD account money in and out for the chosen month or dates (all of it, including card payments)
    if (!cardKeys) {
      const seenIds = {}, bt = [];
      S.statements.filter((x) => x.cardKey === 'enbd_account').forEach((x) => x.txns.forEach((t) => { if (!seenIds[t.id]) { seenIds[t.id] = 1; bt.push(t); } }));
      const inP = bt.filter((t) => (!S.month || t.date.slice(0, 7) === S.month) && (!S.from || t.date >= S.from) && (!S.to || t.date <= S.to));
      const qq = (S.q || '').toUpperCase();
      const flowIn = inP.filter((t) => (S.cat === 'All' || A.categorize({ ...t, cardKey: 'enbd_account' }, S.overrides) === S.cat) && (!qq || (t.desc + ' ' + (t.merchant || '') + ' ' + whoName(t)).toUpperCase().includes(qq)));
      if (inP.length && (S.card === 'All' || S.card === 'enbd_account')) {
        const mi = r2(flowIn.filter((t) => t.dir === 'C').reduce((a, t) => a + t.amount, 0)), mo = r2(flowIn.filter((t) => t.dir === 'D').reduce((a, t) => a + t.amount, 0)), cp = r2(flowIn.filter((t) => t.dir === 'D' && t.type === 'card_payment').reduce((a, t) => a + t.amount, 0));
        const pick = (k) => { S.flowDir = S.flowDir === k ? null : k; render(); };
        const sbtn = (k, label, val, sub) => h('button', { class: 'stat statbtn' + (S.flowDir === k ? ' on' : ''), type: 'button', 'aria-pressed': String(S.flowDir === k), onclick: () => pick(k) }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, val), sub ? h('div', { class: 'sub' }, sub) : null);
        const sg = (t) => (t.dir === 'D' ? t.amount : -t.amount), srt = { 'Newest first': (x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0), 'Oldest first': (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0), 'Largest first': (x, y) => Math.abs(y.amount) - Math.abs(x.amount), 'Smallest first': (x, y) => Math.abs(x.amount) - Math.abs(y.amount) }[S.sort || 'Newest first'];
        const shown = S.flowDir ? flowIn.filter((t) => t.dir === (S.flowDir === 'in' ? 'C' : 'D')).sort(srt) : [];
        flow = card(h('h2', null, 'Account money in and out'), h('div', { class: 'grid3' }, sbtn('in', 'Money in', amt(mi, 'AED'), 'tap to list'), sbtn('out', 'Money out', amt(-mo, 'AED'), cp ? 'incl. ' + money(cp, 'AED') + ' card payments · tap to list' : 'tap to list'), stat('Net', amt(r2(mi - mo), 'AED'))), h('div', { class: 'sub' }, 'ENBD account only. Follows the month or dates, category, search and sort above.'),
          shown.length ? h('div', { class: 'tbl' }, shown.map((t) => h('div', { class: 'tr', role: 'row' },
            h('div', { class: 'td date' }, dfmt(t.date, true)),
            h('div', { class: 'td what' }, h('div', { class: 'strong' }, t.type === 'income' ? SECRET : t.desc), h('div', { class: 'sub' }, t.type === 'card_payment' ? 'Card payment' : t.type === 'income' ? 'credit' : t.type), t.type === 'income' ? null : whoLine({ ...t, cardKey: 'enbd_account' })),
            h('div', { class: 'td num' }, t.type === 'income' ? h('span', { class: 'amt plus' }, '******') : amt(t.dir === 'D' ? -t.amount : t.amount, 'AED', t.dir === 'C' ? 'plus' : ''))))) : null);
      }
    }
    const SORTS = ['Newest first', 'Oldest first', 'Largest first', 'Smallest first'], sv = (r) => (r.dir === 'D' ? r.amount : -r.amount);
    const cmp = { 'Newest first': (x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0), 'Oldest first': (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0), 'Largest first': (x, y) => sv(y) - sv(x), 'Smallest first': (x, y) => sv(x) - sv(y) }[S.sort || SORTS[0]];
    const sorted = fp.slice().sort(cmp);
    const table = h('div', { class: 'tbl', role: 'table' }, sorted.slice(0, S.limit).map((r) => h('div', { class: 'tr', role: 'row' },
      h('div', { class: 'td date' }, dfmt(r.date, true)),
      h('div', { class: 'td what' }, h('div', { class: 'strong' }, r.merchant || r.desc), h('div', { class: 'sub' }, P.CARDS[r.cardKey].name + (r.type === 'installment' ? ' · installment' : '')), whoLine(r)),
      h('div', { class: 'td cat' }, h('select', { 'aria-label': 'Category for ' + r.merchant, onchange: (e) => { S.overrides[(r.merchant || '').toUpperCase()] = e.target.value; save('rules', { map: S.overrides }); render(); } }, A.CATEGORIES.map((c) => h('option', { value: c, selected: c === r.category }, c)))),
      h('div', { class: 'td num' }, amt(r.dir === 'D' ? r.amount : -r.amount, ccy)))));
    return h('div', { class: 'stack' },
      card(chips, range, filters, h('div', { class: 'row between mt' }, h('div', null, h('div', { class: 'k' }, (hasRange ? (S.from ? dfmt(S.from, true) : 'Start') + ' to ' + (S.to ? dfmt(S.to, true) : 'today') : S.month ? mlabel(S.month) : 'All months') + (S.cat !== 'All' ? ' · ' + S.cat : '')), h('div', { class: 'big' }, amt(total, ccy))), h('div', { class: 'k' }, f.length + ' transactions', !cardKeys ? h('div', { class: 'mt' }, btn(S.month ? 'Download ' + mlabel(S.month, true) + ' report' : 'Download full report', () => downloadReport(D, S.month))) : null))),
      flow,
      hasRange && ct.length ? card(h('div', { class: 'k' }, 'Most spent on'), h('div', { class: 'big' }, ct[0].cat), h('div', { class: 'sub' }, money(ct[0].v, ccy) + ' of ' + money(total, ccy) + ' (' + Math.round((ct[0].v / Math.max(total, 1)) * 100) + '%)' + (top.length ? ' · biggest merchant ' + top[0].label + ', ' + money(top[0].v, ccy) : ''))) : null,
      ct.length ? card(h('div', { class: 'row between' }, h('h2', null, 'By category'), pc ? btn('Show all categories', () => { S.pc = ''; S.pq = ''; render(); }, 'link') : h('span', { class: 'sub' }, 'Tap a category to see its transactions')), hbars(ct.map((c) => ({ label: c.cat, v: c.v })), ccy, ct.reduce((a, c) => a + c.v, 0), pickCat, pc)) : null,
      top.length ? card(h('h2', null, pc ? 'Top in ' + pc : 'Top merchants and people'), hbars(top, ccy, 0, (label) => { S.pq = pq === label ? '' : label; S.limit = 40; render(); if (S.pq) toTxns(); }, pq), h('div', { class: 'sub' }, 'Tap a name to list its transactions.'),
        h('div', { class: 'sub mt' }, 'How this adds up: top ' + top.length + ' ' + money(topSum, ccy) + (restSum ? ' + ' + posAll.slice(15).length + ' smaller ' + money(restSum, ccy) : '') + (negSum ? ' − refunds, reversals and credits ' + money(-negSum, ccy) : '') + ' = ' + money(totalPc, ccy) + '.'),
        pairs.length ? h('div', { class: 'sub' }, 'Charge and credit of the same amount cancel out, so they are left out: ' + pairs.join(' · ') + '.') : null,
        negAll.length ? h('div', { class: 'sub' }, 'Credits taken off: ' + negAll.slice(0, 4).map((x) => x.label + ' ' + money(-x.v, ccy)).join(' · ') + (negAll.length > 4 ? ' · and ' + (negAll.length - 4) + ' more' : '')) : null) : null,
      card(h('div', { class: 'row between' }, h('h2', { id: 'txns' }, (pq || pc ? [pq, pc].filter(Boolean).join(' · ') + ' transactions' : 'Transactions') + ' (' + fp.length + ')'), pq || pc ? btn('Clear taps', () => { S.pc = ''; S.pq = ''; render(); }, 'link') : null), fp.length ? table : h('p', { class: 'sub' }, 'Nothing matches these filters.'),
        fp.length > S.limit ? btn('Show more', () => { S.limit += 60; render(); }, 'link') : null,
        h('div', { class: 'note' }, 'Changing a category applies to every transaction from that merchant and is remembered.')));
  }
  // Name for a bank transfer: your own label first (kept per masked account, else per row), then what the statement printed.
  const nameKey = (t) => (t.acct ? 'a:' + t.acct : 't:' + t.id);
  const whoName = (t) => S.names[nameKey(t)] || t.party || '';
  function whoLine(t) {
    if (!A.isBank(t.cardKey) || (t.type !== 'transfer' && t.type !== 'income')) return null;
    const n = whoName(t);
    return h('div', { class: 'sub' }, (t.dir === 'D' ? 'To ' : 'From ') + (n || 'unknown') + ' ', btn(n ? 'Rename' : 'Add name', () => {
      const v = window.prompt('Name for this ' + (t.acct ? 'account (applies to every transfer to it)' : 'transfer'), S.names[nameKey(t)] || t.party || '');
      if (v === null) return;
      if (v.trim()) S.names[nameKey(t)] = v.trim(); else delete S.names[nameKey(t)];
      save('names', { map: S.names }); render();
    }, 'link'));
  }
  function downloadReport(D, month) {
    const html = window.PwaReport.document({ D, statements: S.statements, names: S.names, overrides: S.overrides }, month);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = 'spending-report-' + (month || 'all') + '.html';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function toTxns() { setTimeout(() => { const e = document.getElementById('txns'); if (e) e.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60); }
  function vSpending(D) { if (!S.statements.length) return emptyState(); S._ccy = 'AED'; return spendingView(D, 'AED', null); }

  // Cash-on-EMI plans: repayments are not spending. Plan numbers are stored with the category rules, so they sync but are never in the code.
  function loanCard() {
    const refs = Object.keys(S.overrides).filter((k) => k.startsWith('#LOAN:')).map((k) => k.slice(6));
    const add = () => { const v = (window.prompt('Plan reference number of a cash-on-EMI loan (the number after "reference no." on the statement)', '') || '').trim(); if (!/^\d{4,}$/.test(v)) return; S.overrides['#LOAN:' + v] = 'loan'; save('rules', { map: S.overrides }); render(); };
    return card(h('h2', null, 'Cash-on-EMI loans'), h('div', { class: 'sub' }, 'A cash-on-EMI (COCEMI) puts cash in your account, so paying it back is not new spending. Those are found automatically; add a plan number here for older ones whose booking is not in your statements. Fees and interest still count.'),
      refs.map((r) => h('div', { class: 'row between' }, h('span', null, 'Plan ' + r), btn('Remove', () => { delete S.overrides['#LOAN:' + r]; save('rules', { map: S.overrides }); render(); }, 'link'))), btn('Add plan number', add, 'link'));
  }
  function vPlans(D) {
    if (!D.plans.length) return h('div', { class: 'stack' }, card(h('h2', null, 'No installment plans found'), h('p', { class: 'sub' }, 'Plans appear once a statement with an EMI or EPP line is uploaded.')), loanCard());
    const remaining = r2(D.plans.reduce((a, p) => a + p.paymentsLeft, 0));
    const top = card(h('div', { class: 'grid3' }, stat('Each month', amt(D.commitment, 'AED'), 'EMIs plus the DIB EMI fee'), stat('Still to pay', amt(remaining, 'AED'), 'sum of the payments left'), stat('Last payment', mlabel(D.plans.map((p) => p.endMonth).sort().pop()))));
    const list = D.plans.map((p) => card(
      h('div', { class: 'row between' }, h('div', { class: 'li-main' }, cardDot(p.cardKey), h('div', null, h('h3', null, p.card + ' · ' + p.label), h('div', { class: 'sub' }, p.original ? 'Original ' + money(p.original, p.ccy) : ''))), h('div', { class: 'strong' }, 'Payment ' + p.k + ' of ' + p.n)),
      h('div', { class: 'meter' }, h('span', { style: 'width:' + Math.round((p.k / p.n) * 100) + '%' })),
      h('div', { class: 'grid3' }, stat('Monthly', amt(p.emi + p.fee, p.ccy), p.fee ? 'includes ' + money(p.fee, p.ccy) + ' fee' : null), stat('Payments left', p.left + ' × ' + money(p.emi, p.ccy), 'ends ' + mlabel(p.endMonth)), stat('Principal left', amt(p.remaining, p.ccy), p.cardKey === 'dib' ? 'worked out from your limit' : null))));
    return h('div', { class: 'stack' }, top, h('div', { class: 'grid2' }, list), loanCard());
  }

  // Builds a text report of a failed reconciliation; long digit runs are masked.
  function issueReport(s) {
    const mask = (t) => String(t).replace(/\d{9,}/g, (m) => m.slice(0, 2) + '*'.repeat(m.length - 6) + m.slice(-4)).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
    const d = s.debug || { lines: [], unread: [] };
    const out = ['STATEMENT ISSUE REPORT', 'Card: ' + s.cardName + ' (' + s.cardKey + ')', 'Period: ' + s.period.from + ' to ' + s.period.to, 'Generated: ' + genDate(s), '',
      'CHECKS'].concat(s.checks.map((c) => (c.ok ? 'OK   ' : 'FAIL ') + c.name + ' | statement says ' + c.expected + ' | rows add to ' + c.got),
      ['', 'SUMMARY', JSON.stringify(s.summary), '', 'ROWS READ (' + s.txns.length + ')'], s.txns.map((t) => [t.date, t.dir, t.amount, t.desc].join(' | ')),
      ['', 'LINES WITH A DATE AND AMOUNT THAT WERE NOT MATCHED TO A ROW (' + d.unread.length + ')'], d.unread, ['', 'FULL EXTRACTED TEXT (' + d.lines.length + ' lines)'], d.lines);
    return mask(out.flat().join('\n'));
  }
  const maskTxt = (t) => String(t).replace(/\d{9,}/g, (m) => m.slice(0, 2) + '*'.repeat(m.length - 6) + m.slice(-4)).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
  function keepFail(name, err, lines) { // a few unreadable PDFs from the last scan, for the failure report
    const F = S.failTexts = S.failTexts || [];
    if (F.length < 12 && F.filter((x) => x.err === err).length < 3) F.push({ name, err, lines });
  }
  function downloadFails() {
    const t = (S.failTexts || []).map((x) => ['===== FILE: ' + x.name, 'Error: ' + x.err, 'Lines: ' + x.lines.length].concat(x.lines).join('\n')).join('\n\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([maskTxt(t)], { type: 'text/plain' }));
    a.download = 'scan-failures.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function downloadFailure(u) { // read failed: save the error and the extracted text (digit runs masked)
    const mask = maskTxt;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([mask(['STATEMENT READ FAILURE', 'File: ' + u.name, 'Error: ' + u.err, '', 'FULL EXTRACTED TEXT (' + u.lines.length + ' lines)'].concat(u.lines).join('\n'))], { type: 'text/plain' }));
    a.download = 'read-failure.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function downloadIssue(s) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([issueReport(s)], { type: 'text/plain' }));
    a.download = 'issue-' + s.id + '.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  /* ---------- coverage: which statements are present, per card and month ---------- */
  const COVER_ORDER = ['enbd_noon', 'enbd_lulu', 'ei', 'dib', 'amex', 'sbi', 'enbd_account', 'sib_nre', 'sib_nro'];
  function coverKey(s) { // card statements by statement date; the account by the month most of its period falls in
    if (A.isBank(s.cardKey) && s.period.from && s.period.to) return new Date((Date.parse(s.period.from) + Date.parse(s.period.to)) / 2).toISOString().slice(0, 7);
    return (genDate(s) || '').slice(0, 7);
  }
  /* ---------- debugging: Gmail search for one card and month, and the last scan's log ---------- */
  const SENDERS = { enbd_noon: 'emiratesnbd OR enbd', enbd_lulu: 'emiratesnbd OR enbd', enbd_account: 'emiratesnbd OR enbd', ei: 'emiratesislamic', dib: 'dib.ae OR dubaiislamic', amex: 'americanexpress OR aexp', sbi: 'sbicard', sib_nre: 'alerts@sib.bank.in OR alerts@sib.co.in', sib_nro: 'alerts@sib.bank.in OR alerts@sib.co.in' };
  const gd = (d) => d.getUTCFullYear() + '/' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate();
  async function probeMonth(card, m) {
    const y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1;
    const q = 'from:(' + SENDERS[card] + ') after:' + gd(new Date(Date.UTC(y, mo, 1))) + ' before:' + gd(new Date(Date.UTC(y, mo + 1, 6)));
    S.probe = { title: P.CARDS[card].name + ', ' + mlabel(m), q, state: 'work' }; render();
    try { S.probe.rows = await Gm.probe(await Auth.token(), q); S.probe.state = 'done'; }
    catch (e) { S.probe.state = 'error'; S.probe.msg = (e && e.message) || 'Search failed'; }
    render();
  }
  async function importProbe(r, f) { // read one PDF found by the search; the Upload tab then shows the result or asks for a password
    try {
      const buf = await Gm.getPdf(await Auth.token(), r.id, f);
      S.tab = 'upload'; render(); window.scrollTo(0, 0);
      await processFile({ name: f.name }, buf);
    } catch (e) { S.probe.state = 'error'; S.probe.msg = (e && e.message) || 'Could not read the PDF'; render(); }
  }
  async function importDibLink(r) { // DIB: the statement sits behind the emailed link, opened by the local helper
    try {
      if (!(await dibHelperUp())) throw new Error('The DIB helper is not running. In Terminal, run: node local/dib-service.js');
      const pw = (candidates(S.profile).find((x) => x.id === 'dib') || {}).pw;
      if (!pw) throw new Error('Add your mobile number in the profile first (Upload tab).');
      const res = await fetch(DIB_HELPER + '/dib', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: r.dibLink, password: pw }) });
      if (!res.ok) { let m = 'The helper could not open the link'; try { m = (await res.json()).error; } catch (x) { /* keep default */ } throw new Error(m); }
      const buf = await res.arrayBuffer();
      S.tab = 'upload'; render(); window.scrollTo(0, 0);
      await processFile({ name: 'DIB statement ' + dt(r.date) + '.pdf' }, buf);
    } catch (e) { S.probe.state = 'error'; S.probe.msg = (e && e.message) || 'Could not open the DIB link'; render(); }
  }
  const dt = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  function probeCard() {
    const p = S.probe; if (!p) return null;
    let body;
    if (p.state === 'work') body = h('p', { class: 'sub' }, 'Searching Gmail…');
    else if (p.state === 'error') body = h('div', { class: 'banner', role: 'alert' }, p.msg);
    else if (!p.rows.length) body = h('p', null, 'Gmail has no email from this sender in that window. The statement was not sent, was deleted, or came from another address or mailbox.');
    else body = h('div', { class: 'tbl' }, p.rows.map((r) => h('div', { class: 'tr' }, h('div', { class: 'td date' }, dt(r.date)),
      h('div', { class: 'td what' }, h('div', { class: 'strong' }, r.subject || '(no subject)'), h('div', { class: 'sub' }, r.from), h('div', { class: 'sub' }, r.files.length ? 'Files: ' + r.files.join(', ') : 'No attachment: probably a link, so add the PDF by hand'),
      /dib\.ae/i.test(r.from) && !r.dibLink ? h('div', { class: 'sub bad' }, 'No DIB statement link found in this email. Links in it point to: ' + (r.hosts && r.hosts.length ? r.hosts.join(', ') : 'nothing')) : null,
      r.dibLink ? btn('Read the DIB statement from its link', () => importDibLink(r)) : null,
      r.pdfs.map((f) => btn('Read ' + f.name + (r.dibLink ? ' (attachment, usually not the statement)' : '') + ' now', () => importProbe(r, f), 'link'))))));
    return card(h('div', { class: 'row between' }, h('h2', null, 'Gmail search: ' + p.title), btn('Close', () => { S.probe = null; render(); }, 'link')),
      h('div', { class: 'sub' }, 'Window: ' + p.q), body);
  }
  function logText(L) {
    return ['FETCH LOG', 'Scan: ' + new Date(L.at).toISOString() + ', looked back ' + L.days + ' days', ''].concat(L.rows.map((r) => [new Date(r.date).toISOString().slice(0, 10), r.from, r.subject, r.file, r.result].join(' | '))).join('\n');
  }
  function logCard() {
    const L = S.syncLog; if (!L) return null;
    const bad = (r) => !/^(saved|replaced|already read)/.test(r.result);
    const all = S.logAll, rows = L.rows.filter((r) => all || bad(r));
    return card(h('div', { class: 'row between' }, h('h2', null, 'Last fetch log'), h('div', { class: 'row' },
      (S.failTexts && S.failTexts.length ? btn('Download failed PDFs text', downloadFails, 'link') : null), btn(all ? 'Show only problems' : 'Show everything', () => { S.logAll = !all; render(); }, 'link'),
      btn('Download', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([logText(L)], { type: 'text/plain' })); a.download = 'fetch-log.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }, 'link'))),
      h('div', { class: 'sub' }, 'Scan on ' + new Date(L.at).toLocaleString() + ', ' + L.days + ' days back, ' + L.rows.length + ' files or emails, ' + L.rows.filter(bad).length + ' problems. Contains senders and subjects.'),
      rows.length ? h('div', { class: 'tbl' }, rows.slice(0, 120).map((r) => h('div', { class: 'tr' }, h('div', { class: 'td date' }, dt(r.date)),
        h('div', { class: 'td what' }, h('div', { class: 'strong' }, r.file), h('div', { class: 'sub' }, r.from + ' · ' + r.subject), h('div', { class: bad(r) ? 'sub bad' : 'sub' }, r.result))))) : h('p', { class: 'sub' }, 'No problems.'));
  }
  const cvBtn = (c, m, t) => h('button', { class: 'cvb', type: 'button', 'aria-label': 'Search Gmail: ' + P.CARDS[c].name + ' ' + m, onclick: () => probeMonth(c, m) }, t);
  function coverageCard() {
    const n = S.covN || 12, keys = {};
    S.statements.forEach((s) => { const k = coverKey(s); if (k) (keys[s.cardKey] = keys[s.cardKey] || {})[k] = (keys[s.cardKey][k] || []).concat([s]); });
    const all = [].concat.apply([], Object.keys(keys).map((c) => Object.keys(keys[c]))).sort();
    const end = (all.length && all[all.length - 1] > todayIso().slice(0, 7) ? all[all.length - 1] : todayIso().slice(0, 7));
    const months = [];
    for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(+end.slice(0, 4), +end.slice(5, 7) - 1 - i, 1)); months.push(d.toISOString().slice(0, 7)); }
    let missing = 0;
    const rows = COVER_ORDER.map((c) => {
      const have = Object.keys(keys[c] || {}).sort(), first = have[0];
      const cells = months.map((m) => {
        const f = (keys[c] || {})[m];
        if (f) { const bad = f.some((x) => !x.ok); return h('td', { class: 'cv ' + (bad ? 'chk' : 'ok'), title: f.length + ' statement' + (f.length > 1 ? 's' : '') + (bad ? ' · needs review' : '') }, cvBtn(c, m, bad ? '!' : '✓')); }
        if (m >= todayIso().slice(0, 7) && !f) return h('td', { class: 'cv none', title: 'Not due yet' }, cvBtn(c, m, '…'));
        if (first && m > first) { missing++; return h('td', { class: 'cv miss', title: 'Tap to search Gmail for this month' }, cvBtn(c, m, '✗')); }
        return h('td', { class: 'cv none', title: first ? 'Before the first statement found' : 'No statement found for this card' }, cvBtn(c, m, first ? '·' : '–'));
      });
      return h('tr', null, h('th', { scope: 'row', class: 'cvl' }, P.CARDS[c].name), cells);
    });
    const head = h('tr', null, h('th', null, ''), months.map((m) => h('th', { class: 'cvh' }, mlabel(m, true), h('br'), m.slice(2, 4))));
    return card(h('div', { class: 'row between' }, h('h2', null, 'Statement coverage'),
      h('select', { 'aria-label': 'Months shown', onchange: (e) => { S.covN = +e.target.value; render(); } }, [12, 24, 36, 48].map((v) => h('option', { value: v, selected: v === n }, 'Last ' + v + ' months')))),
      h('div', { class: 'cvwrap' }, h('table', { class: 'cvt' }, h('thead', null, head), h('tbody', null, rows))),
      h('div', { class: 'sub' }, '✓ found · ! found, needs review · ✗ missing after the first one found · – none yet. ' + (missing ? missing + ' missing. Press Rescan, or add the PDFs by hand.' : 'No gaps.')),
      h('div', { class: 'note' }, 'Cards are placed by statement date; the account by the month most of its period falls in.'));
  }
  const genDate = (s) => (s.summary && s.summary.stmtDate) || s.period.to; // statement generation date
  function vCards(D) {
    if (!S.statements.length) return emptyState();
    const coverage = coverageCard();
    const keys = Array.from(new Set(S.statements.map((s) => s.cardKey)));
    const blocks = keys.map((k) => {
      const sts = S.statements.filter((s) => s.cardKey === k).sort((a, b) => (a.period.to < b.period.to ? 1 : -1));
      return card(h('div', { class: 'li-main' }, cardDot(k), h('h3', null, P.CARDS[k].name), h('span', { class: 'sub' }, P.CARDS[k].ccy)),
        sts.map((s) => h('details', { class: 'stm' }, h('summary', null, h('span', null, (s.period.from ? dfmt(s.period.from) + ' – ' : 'to ') + dfmt(s.period.to, true), h('span', { class: 'sub' }, ' · Generated ' + dfmt(genDate(s), true))), h('span', { class: 'pill ' + (s.ok ? 'good' : 'bad') }, s.ok ? '✓ Reconciled' : '! Check')),
          h('div', { class: 'checks' }, s.checks.map((c) => h('div', { class: 'ck ' + (c.ok ? 'ok' : 'no') }, h('span', null, (c.ok ? '✓ ' : '✗ ') + c.name), h('span', { class: 'sub' }, c.expected + ' vs ' + c.got))), h('div', { class: 'sub' }, s.txns.length + ' rows read'),
            !s.ok ? (s.debug ? btn('Download issue report', () => downloadIssue(s)) : h('div', { class: 'sub' }, 'Rescan from Gmail or re-upload this PDF to enable the issue report.')) : null,
            btn('Remove this statement', () => { S.statements = S.statements.filter((x) => x.id !== s.id); remove('st_' + s.id); render(); }, 'link danger')))));
    });
    let bank = null;
    if (D.bank) {
      const b = D.bank, rows = b.txns.slice().reverse(), inn = r2(b.txns.filter((t) => t.dir === 'C').reduce((a, t) => a + t.amount, 0)), out = r2(b.txns.filter((t) => t.dir === 'D').reduce((a, t) => a + t.amount, 0));
      const linked = new Set(D.links.map((l) => l.bankId));
      bank = card(h('div', { class: 'li-main' }, cardDot('enbd_account'), h('h3', null, 'ENBD account cash flow'), h('span', { class: 'sub' }, dfmt(b.period.from) + ' – ' + dfmt(b.period.to, true))),
        h('div', { class: 'grid3' }, stat('Money in', amt(inn, 'AED')), stat('Money out', amt(out, 'AED')), stat('Closing balance', amt(b.summary.closing, 'AED'))),
        h('div', { class: 'tbl' }, rows.map((t) => {
          const note = t.type === 'card_payment' ? 'Card payment' + (linked.has(t.id) ? ' \u00B7 matched to a card statement' : '') : (t.type === 'transfer' && linked.has(t.id) ? 'Matched to a card payment' : t.type);
          return h('div', { class: 'tr' },
            h('div', { class: 'td date' }, dfmt(t.date, true)),
            h('div', { class: 'td what' }, h('div', { class: 'strong' }, t.desc), h('div', { class: 'sub' }, note), whoLine(t)),
            h('div', { class: 'td num' }, amt(t.dir === 'D' ? -t.amount : t.amount, 'AED', t.dir === 'C' ? 'plus' : '')));
        })));
    }
    return h('div', { class: 'stack' }, coverage, probeCard(), bank, h('div', { class: 'grid2' }, blocks));
  }

  function dibHelperCard() {
    return card(h('h2', null, 'DIB statements (local helper)'),
      h('p', { class: 'sub' }, 'DIB emails only carry a link to a password page. A small helper on your Mac opens it for the app. In a terminal, from the project folder, run: node local/dib-service.js. Leave it running, then press a Rescan button.'),
      h('div', { class: 'row' }, btn('Check helper', async () => { S.dibMsg = 'Checking'; render(); S.dibMsg = (await dibHelperUp()) ? 'Helper is running.' : 'Helper not reachable on this device.'; render(); }), S.dibMsg ? h('span', { class: 'sub' }, S.dibMsg) : null));
  }
  function vReport(D) {
    if (!S.statements.length) return emptyState();
    const n = S.repN || 6;
    const rpt = window.PwaReport.build({ D, statements: S.statements, names: S.names, overrides: S.overrides }, n);
    return h('div', { class: 'stack' }, card(h('div', { class: 'noprint' }, h('h2', null, 'Spending report'),
      h('p', { class: 'sub' }, 'A clean report of the last months with every transaction and its category, to share with an AI or an adviser. Press Save as PDF, then in the print window choose Save as PDF as the destination. It contains your transactions, names you added and card last digits only: check it before sharing.'),
      h('div', { class: 'row' }, h('label', { class: 'fld' }, h('span', { class: 'k' }, 'Months'), h('select', { 'aria-label': 'Months in the report', onchange: (e) => { S.repN = +e.target.value; render(); } }, [3, 6, 9, 12].map((m) => h('option', { value: m, selected: m === n }, m)))), btn('Save as PDF', () => window.print())))), h('div', { class: 'rptwrap' }, rpt));
  }
  function vLog() { return h('div', { class: 'stack' }, driveCard(), dibHelperCard(), logCard() || card(h('h2', null, 'Last fetch log'), h('p', { class: 'sub' }, 'No scan yet. Press a Rescan button first.'))); }

  function accountsCard(D) {
    const acc = D.india.accounts;
    if (!acc.length) return null;
    return card(h('h2', null, 'South Indian Bank'), h('div', { class: 'sub' }, 'Rupees. Aspora lands in the NRE; family support and the card bill go out from it.'),
      h('div', { class: 'grid2' }, acc.map((a) => h('div', { class: 'stack' }, h('div', { class: 'li-main' }, cardDot(a.key), h('h3', null, a.name), h('span', { class: 'sub' }, dfmt(a.period.from) + ' – ' + dfmt(a.period.to, true))),
        h('div', { class: 'grid3' }, stat('Balance', amt(a.closing, 'INR')), stat('Money in', amt(a.in, 'INR')), stat('Money out', amt(a.out, 'INR')))))));
  }
  function remitCard(D) {
    const rows = D.rows.filter((r) => r.ccy === 'INR' && A.isBank(r.cardKey));
    if (!rows.length) return null;
    const months = Array.from(new Set(rows.map((r) => r.month))).sort().reverse();
    const isIn = (r) => r.dir === 'C' && r.remit;
    const sumOf = (f) => r2(rows.filter(f).reduce((a, r) => a + r.amount, 0));
    const line = months.map((m) => {
      const inn = sumOf((r) => r.month === m && isIn(r)), fam = sumOf((r) => r.month === m && r.dir === 'D' && r.category === 'Family support'), oth = sumOf((r) => r.month === m && r.dir === 'D' && r.spend && r.category !== 'Family support'), own = sumOf((r) => r.month === m && r.dir === 'D' && r.own);
      return h('div', { class: 'tr' }, h('div', { class: 'td date' }, mlabel(m)), h('div', { class: 'td what' }, h('div', { class: 'strong' }, 'In ', amt(inn, 'INR', 'plus')), h('div', { class: 'sub' }, 'Family ' + money(fam, 'INR') + ' · other out ' + money(oth, 'INR') + (own ? ' · moved to own accounts ' + money(own, 'INR') : ''))), h('div', { class: 'td num' }, amt(r2(inn - fam - oth), 'INR')));
    });
    const who = {};
    rows.filter((r) => r.dir === 'D' && r.category === 'Family support').forEach((r) => { const k = whoName(r) || r.merchant; who[k] = (who[k] || 0) + r.amount; });
    const people = Object.keys(who).map((k) => ({ label: k, v: r2(who[k]) })).sort((a, b) => b.v - a.v);
    const pairs = D.india.pairs.filter((x) => x.credit.party === 'Aspora' || x.count), mv = D.india;
    return card(h('h2', null, 'Money from Aspora and family support'), h('div', { class: 'sub' }, 'The right column is what is left after family support and other spending. A transfer counts as family support when it carries the Family remark, or when you change its category to Family support in the list below.'),
      h('div', { class: 'tbl' }, line),
      mv.movedTotal > 0 ? h('div', { class: 'sub mt' }, 'Moved between your own accounts, not counted as spending: ' + money(mv.movedTotal, 'INR') + ' (' + money(mv.movedTracked, 'INR') + ' matched to a credit in your other SIB account, ' + money(r2(mv.movedTotal - mv.movedTracked), 'INR') + ' to an account the app does not track). Spending is counted when the money leaves the account it went to.') : null,
      people.length ? h('div', { class: 'sub mt' }, 'Family support so far: ' + people.map((x) => x.label + ' ' + money(x.v, 'INR')).join(' · ')) : null,
      pairs.length ? h('div', { class: 'sub mt' }, 'Aspora, matched to card purchases by date: ' + pairs.map((x) => dfmt(x.credit.date) + ' ' + money(x.credit.amount, 'INR') + (x.aed ? ' for AED ' + nf.format(x.aed) + ' (₹' + x.inrPerAed + ' per AED)' : ' (no card purchase found)')).join(' · ')) : null);
  }
  function vIndia(D) {
    const sbi = D.latest.sbi, acc = D.india.accounts;
    if (!sbi && !acc.length) return card(h('h2', null, 'India (INR)'), h('p', { class: 'sub' }, 'Upload an SBI card statement or a South Indian Bank NRE or NRO statement to see it here. Rupees are kept separate from your AED cards.'));
    const keys = ['sbi', 'sib_nre', 'sib_nro'];
    if (!sbi) return h('div', { class: 'stack' }, accountsCard(D), remitCard(D), spendingView(D, 'INR', keys));
    const d = D.dues.find((x) => x.cardKey === 'sbi');
    const rate = parseFloat(S.settings.inrRate);
    const spendRows = filterRows(D, 'INR', ['sbi']); // card spend only, so the due and rate figures stay about the card
    const tot = r2(spendRows.reduce((a, r) => a + (r.dir === 'D' ? r.amount : -r.amount), 0));
    const rewards = D.rows.filter((r) => r.cardKey === 'sbi' && r.type === 'cashback').reduce((a, r) => a + r.amount, 0);
    const top = card(h('div', { class: 'row between' }, h('div', { class: 'li-main' }, cardDot('sbi'), h('div', null, h('h3', null, 'SBI card'), h('div', { class: 'sub' }, 'Rupees. Paid from India, so it never shows on your ENBD account.'))), pill(d.status)),
      h('div', { class: 'grid3' }, stat('Total due', amt(d.totalDue, 'INR'), 'due ' + dfmt(d.due, true)), stat('Minimum', amt(d.minDue, 'INR')), stat('Limit used', Math.round(d.utilization * 100) + '%', money(sbi.summary.limit - sbi.summary.available, 'INR') + ' of ' + money(sbi.summary.limit, 'INR'))),
      h('div', { class: 'meter' }, h('span', { style: 'width:' + Math.round(d.utilization * 100) + '%' })),
      h('div', { class: 'row' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!S.manualPaid[d.stmtId], onchange: (e) => { S.manualPaid[d.stmtId] = e.target.checked; save('paid', { map: S.manualPaid }); render(); } }), 'I paid this statement')),
      h('div', { class: 'row fx' }, h('label', null, 'AED per ₹1 ', h('input', { type: 'number', step: '0.0001', min: '0', placeholder: 'e.g. 0.0425', value: S.settings.inrRate || '', onchange: (e) => { S.settings.inrRate = e.target.value; save('settings', S.settings); render(); } })), rate > 0 ? h('div', { class: 'sub' }, 'Spend in this view is about ', amt(tot * rate, 'AED'), ' and the total due about ', amt(d.totalDue * rate, 'AED'), ' at your rate. Rates are typed in; the page cannot look them up.', rate > 0.2 ? h('div', { class: 'sub bad' }, 'That rate looks too high: one rupee is worth about AED 0.04, so ₹100 is about AED 4.') : null) : h('div', { class: 'sub' }, 'Optional. Enter a rate to see AED equivalents.')),
      rewards > 0 ? h('div', { class: 'sub' }, 'Fuel surcharge waivers this statement: ', amt(rewards, 'INR')) : null);
    return h('div', { class: 'stack' }, accountsCard(D), top, remitCard(D), spendingView(D, 'INR', ['sbi', 'sib_nre', 'sib_nro']));
  }

  function vUpload() {
    const p = S.profile || {};
    const dz = h('label', { class: 'drop', id: 'drop' }, h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, onchange: (e) => { handleFiles(e.target.files); e.target.value = ''; } }),
      h('strong', null, 'Drop statement PDFs here'), h('span', { class: 'sub' }, 'or choose files. Several at once is fine.'));
    ['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); if (ev === 'drop' && e.dataTransfer) handleFiles(e.dataTransfer.files); }));
    const results = S.uploads.map((u) => {
      const st = u.stmt;
      const pw = u.needPw ? h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const v = e.target.elements.pw.value; if (v) processFile(null, u.buf, v, u); } }, h('input', { name: 'pw', type: 'password', placeholder: 'Password', autocomplete: 'off' }), h('button', { class: 'btn primary', type: 'submit' }, 'Unlock')) : null;
      return card(h('div', { class: 'row between' }, h('div', null, h('div', { class: 'strong' }, u.name), st ? h('div', { class: 'sub' }, st.cardName + ' · ' + (st.period.from ? dfmt(st.period.from) + ' – ' : '') + dfmt(st.period.to, true) + ' · Generated ' + dfmt(genDate(st), true) + ' · ' + st.txns.length + ' rows') : h('div', { class: 'sub' }, u.state === 'work' ? 'Unlocking and reading' : u.msg)),
        h('span', { class: 'pill ' + (u.state === 'ok' ? 'good' : u.state === 'warn' ? 'warn' : u.state === 'error' ? 'bad' : 'mute') }, u.state === 'ok' ? '✓ Reconciled' : u.state === 'warn' ? '! Needs review' : u.state === 'error' ? '! Not read' : '…')),
        st && !st.ok ? h('div', { class: 'checks' }, st.checks.filter((c) => !c.ok).map((c) => h('div', { class: 'ck no' }, '✗ ' + c.name + ': statement says ' + c.expected + ', rows add to ' + c.got)), btn('Download issue report', () => downloadIssue(st))) : null,
        u.state === 'error' && u.lines ? h('div', { class: 'checks' }, btn('Download read-failure report', () => downloadFailure(u))) : null, pw);
    });
    const field = (label, name, ph, val, hint) => h('label', { class: 'fld' }, h('span', null, label), h('input', { name, placeholder: ph, value: val || '', autocomplete: 'off' }), hint ? h('span', { class: 'sub' }, hint) : null);
    const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); const f = e.target.elements; saveProfile({ first: f.first.value.trim(), dob: f.dob.value.trim(), mobile: f.mobile.value.trim(), sbi: f.sbi.value.trim() }).then(() => render()); render(); } },
      h('div', { class: 'grid2' }, field('First name', 'first', 'As on your cards', p.first, 'First 4 letters are used'), field('Date of birth', 'dob', 'DD-MM-YYYY', p.dob), field('Mobile, last 4 digits', 'mobile', '0000', p.mobile, 'For DIB'), field('SBI card, last 4 digits', 'sbi', '0000', p.sbi, 'For SBI. Add more separated by commas')),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, S.profile ? 'Update details' : 'Save details'), candidates(S.profile).length ? h('span', { class: 'sub' }, candidates(S.profile).length + ' password rules ready') : null),
      h('div', { class: 'note' }, 'These build each bank’s statement password so you never type it. They are saved on this device only. PDFs are read in this app and never sent anywhere.'));
    return h('div', { class: 'stack' }, card(dz), results, securityCard(), card(h('h2', null, 'Statement passwords'), !S.profile ? h('p', { class: 'lead' }, 'Add these once so locked statements open on their own.') : null, form));
  }

  /* ---------- access: Google sign-in, PIN, Gmail ---------- */
  const Auth = window.PwaAuth, Gm = window.PwaGmail, enc = new TextEncoder();
  async function hashPin(pin, salt) {
    const k = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
    return Array.from(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(salt), iterations: 150000, hash: 'SHA-256' }, k, 256))).join(',');
  }
  async function setPin(pin) {
    const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)));
    S.pin = { salt, hash: await hashPin(pin, salt), fails: 0, until: 0 };
    await save('pin', S.pin);
  }
  async function checkPin(pin) {
    const p = S.pin;
    if (Date.now() < p.until) return 'wait';
    if ((await hashPin(pin, p.salt)) === p.hash) { p.fails = 0; await save('pin', p); return 'ok'; }
    p.fails++; if (p.fails % 5 === 0) p.until = Date.now() + 60000;
    await save('pin', p); return 'no';
  }
  async function signIn() {
    S.gate = 'Opening Google'; render();
    try {
      await Auth.signIn();
      S.session = { email: Auth.email, at: Date.now() }; await save('session', S.session);
      S.gate = ''; S.locked = false; render(); afterUnlock();
    } catch (e) { S.gate = e.message || 'Sign-in failed.'; render(); }
  }
  function signOut() {
    Auth.forget(); S.session = null; S.pin = null; S.locked = false; S.sync = null; S.gate = '';
    remove('session'); remove('pin'); render();
  }
  async function resetPinViaGoogle() {
    try { await Auth.signIn(); S.pin = null; await remove('pin'); S.locked = false; S.gate = ''; render(); afterUnlock(); }
    catch (e) { S.gate = e.message || 'Sign-in failed.'; render(); }
  }
  Sy.onMeta = (m) => { chain = chain.then(() => DB.set('syncmeta', JSON.parse(JSON.stringify(m)))).catch(() => {}); };
  const SYNC_IO = {
    maps: () => ({ rules: S.overrides, paid: S.manualPaid, names: S.names, seen: S.seen }),
    setMap: (id, o) => { const f = { rules: 'overrides', paid: 'manualPaid', names: 'names', seen: 'seen' }[id]; S[f] = o; chain = chain.then(() => DB.set(id, { map: o })).catch(() => {}); },
    statements: () => S.statements,
    putStatement: (st) => { const i = S.statements.findIndex((x) => x.id === st.id); if (i >= 0) S.statements[i] = st; else S.statements.push(st); chain = chain.then(() => DB.set('st_' + st.id, st)).catch(() => {}); },
    delStatement: (id) => { S.statements = S.statements.filter((x) => x.id !== id); chain = chain.then(() => DB.del('st_' + id)).catch(() => {}); },
  };
  async function syncDrive(auto, force) {
    if (S.drive && S.drive.state === 'busy') return;
    if (!Auth.configured()) return;
    S.drive = { state: 'busy' }; if (!auto) render();
    try {
      const tok = await (auto ? Auth.silent() : Auth.token());
      const r = await Sy.run(tok, SYNC_IO, force);
      S.drive = { state: 'done', at: Date.now(), r };
      render();
    } catch (e) { S.drive = auto ? { state: 'idle', note: (e && e.message) || '' } : { state: 'error', msg: (e && e.message) || 'Sync failed.' }; if (!auto) render(); }
  }
  function driveCard() {
    const d = S.drive || {}, last = Sy.meta().last;
    const msg = d.state === 'busy' ? 'Syncing' : d.state === 'error' ? d.msg : d.state === 'done' ? (d.r.skipped ? 'Already up to date.' : 'Synced. ' + (d.r.changed ? d.r.changed + ' item(s) received from another device. ' : '') + (d.r.pushed ? 'Your changes were saved to Drive.' : '')) : (last ? '' : 'Not synced yet.');
    return card(h('h2', null, 'Sync between devices'),
      h('p', { class: 'sub' }, 'Statements, names you added, category changes and paid marks are kept in a private file in your own Google Drive (an app-only folder, not shown in your Drive). Sign in on each device and they stay the same. Your personal details for unlocking PDFs are not synced: enter them on each device.'),
      h('div', { class: 'row' }, btn('Sync now', () => syncDrive(false, true)), h('span', { class: 'sub' }, [msg, last ? 'Last synced ' + new Date(last).toLocaleString() : ''].filter(Boolean).join(' · '))));
  }
  function addStatement(st) {
    S.statements.filter((x) => x.cardKey === st.cardKey && x.id !== st.id && x.summary && st.summary && x.summary.stmtDate === st.summary.stmtDate)
      .forEach((x) => { S.statements = S.statements.filter((y) => y.id !== x.id); remove('st_' + x.id); }); // same statement saved under an old wrong id
    const i = S.statements.findIndex((x) => x.id === st.id);
    if (i >= 0) S.statements[i] = st; else S.statements.push(st);
    return save('st_' + st.id, st);
  }
  function afterUnlock() {
    const last = S.settings.lastSync || 0;
    if (Auth.configured()) syncDrive(true).then(() => { if (Date.now() - last > 20 * 3600 * 1000) syncGmail(true); });
  }
  const DIB_HELPER = 'http://127.0.0.1:8787';
  async function dibHelperUp() { // the optional local helper that opens DIB statement links
    try { const c = new AbortController(); const t = setTimeout(() => c.abort(), 1500); const r = await fetch(DIB_HELPER + '/health', { signal: c.signal }); clearTimeout(t); return r.ok; } catch (e) { return false; }
  }
  async function syncGmail(auto, full) { // full = months to rescan, or falsy
    if (S.sync && S.sync.state === 'work') return;
    S.sync = { state: 'work', msg: 'Connecting to Gmail' }; render();
    const c = { added: 0, same: 0, locked: 0, skipped: 0, found: 0, why: [] };
    S.failTexts = [];
    try {
      const tok = await (auto ? Auth.silent() : Auth.token());
      syncMsg('Looking for statements');
      const last = S.settings.lastSync, days = full ? Math.min(1460, Math.round(full * 30.5)) : last ? Math.min(365, Math.ceil((Date.now() - last) / 864e5) + 10) : 120;
      const dibOk = await dibHelperUp();
      const r = await Gm.fetchPdfs(tok, { days, seen: full ? {} : S.seen, onDibLink: dibOk ? async (f) => {
        syncMsg('Opening DIB statement link');
        try {
          const pw = (candidates(S.profile).find((x) => x.id === 'dib') || {}).pw;
          if (!pw) return 'skipped: add your mobile number in the profile';
          const res = await fetch(DIB_HELPER + '/dib', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: f.url, password: pw }) });
          if (!res.ok) { let m = 'failed'; try { m = (await res.json()).error; } catch (x) { /* keep default */ } c.skipped++; c.why.push('DIB link: ' + m); return 'NOT READ: ' + m; }
          const st = P.parseStatement(await openPdf(await res.arrayBuffer())); const had = S.statements.some((x) => x.id === st.id);
          await addStatement(st); S.seen[f.key] = 1; if (had) c.same++; else c.added++;
          return (had ? 'replaced ' : 'saved ') + st.id + (st.ok ? '' : ' (needs review)');
        } catch (e) { c.skipped++; c.why.push('DIB link: ' + ((e && e.message) || 'failed')); return 'NOT READ: ' + ((e && e.message) || 'failed'); }
      } : null, onFile: async (f) => {
        syncMsg('Reading ' + f.name);
        let pages = null;
        try { pages = await openPdf(f.buf); const st = P.parseStatement(pages); const had = S.statements.some((x) => x.id === st.id); await addStatement(st); S.seen[f.key] = 1; if (had) c.same++; else c.added++; return (had ? 'replaced ' : 'saved ') + st.id + (st.ok ? '' : ' (needs review)'); }
        catch (e) {
          if (e && e.name === 'PasswordException') { c.locked++; S.uploads.unshift({ name: f.name, state: 'error', needPw: true, buf: f.buf, msg: 'The saved password rules did not open this file. Enter its password below.' }); return 'LOCKED: password not accepted'; }
          else { if (pages) keepFail(f.name, (e && e.message) || 'unreadable', pages.flat()); S.seen[f.key] = 1; c.skipped++; c.why.push(f.name + ': ' + ((e && e.message) || 'unreadable')); return 'NOT READ: ' + ((e && e.message) || 'unreadable'); }
        }
      } });
      c.found = r.files; c.emails = r.messages;
      S.syncLog = { schema_version: 1, at: Date.now(), days, rows: r.log.slice(0, 800) }; await save('synclog', S.syncLog);
      S.settings.lastSync = Date.now();
      await save('settings', S.settings); await save('seen', { map: S.seen });
      S.sync = { state: 'done', c };
      schedDrive();
    } catch (e) { S.sync = auto ? null : { state: 'error', msg: e.message || 'Could not fetch from Gmail.' }; }
    render();
  }
  function gateView() {
    const ok = Auth.configured();
    return h('div', { class: 'gate' }, h('div', { class: 'card gatec' },
      h('div', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('span', null, 'Statements')),
      h('h1', null, 'Sign in'),
      h('p', { class: 'sub' }, ok ? 'Private to one Google account.' : 'Add your Google client ID to config.js, then reload.'),
      S.gate ? h('div', { class: 'banner', role: 'alert' }, S.gate) : null,
      h('button', { class: 'btn primary', type: 'button', disabled: ok ? null : 'disabled', onclick: signIn }, 'Sign in with Google')));
  }
  function pinView() {
    let t = null;
    const mark = h('div', { class: 'brand', 'aria-label': 'Statements' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('span', null, 'Statements'));
    const start = () => { t = setTimeout(resetPinViaGoogle, 2500); }, stop = () => { clearTimeout(t); };
    ['pointerdown'].forEach((ev) => mark.addEventListener(ev, start)); ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => mark.addEventListener(ev, stop));
    const wait = Date.now() < S.pin.until;
    const form = h('form', { class: 'stack tight', onsubmit: async (e) => {
      e.preventDefault(); const v = e.target.elements.pin.value;
      const r = await checkPin(v);
      if (r === 'ok') { S.locked = false; S.gate = ''; render(); afterUnlock(); }
      else { S.gate = r === 'wait' ? 'Too many tries. Wait a minute.' : 'Wrong PIN.'; render(); }
    } },
      h('input', { class: 'pinin', name: 'pin', type: 'password', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'PIN', maxlength: '6' }),
      h('button', { class: 'btn primary', type: 'submit' }, 'Unlock'));
    const view = h('div', { class: 'gate' }, h('div', { class: 'card gatec' }, mark, h('h1', null, 'Enter PIN'), S.gate ? h('div', { class: 'banner', role: 'alert' }, S.gate) : null, form));
    setTimeout(() => { const i = document.querySelector('input[name=pin]'); if (i && !wait) i.focus(); }, 0);
    return view;
  }
  function syncCard() {
    const y = S.sync; if (!y) return null;
    if (y.state === 'work') return h('div', { class: 'banner info', role: 'status', id: 'syncmsg' }, y.msg + '…');
    if (y.state === 'error') return h('div', { class: 'banner', role: 'alert' }, y.msg);
    const c = y.c, bits = [];
    bits.push(c.added ? 'Added ' + c.added + ' statement' + (c.added > 1 ? 's' : '') : 'No new statements');
    if (c.same) bits.push(c.same + ' already saved (replaced, not added twice)');
    if (c.locked) bits.push(c.locked + ' need a password (see Upload)');
    if (c.skipped) bits.push(c.skipped + ' other PDF' + (c.skipped > 1 ? 's' : '') + ' skipped');
    bits.push(c.emails + ' email' + (c.emails === 1 ? '' : 's') + ' matched');
    return h('div', { class: 'banner info', role: 'status' }, bits.join(' · '), c.why && c.why.length ? h('ul', { class: 'sub' }, c.why.slice(0, 10).map((w) => h('li', null, w))) : null);
  }
  function securityCard() {
    const form = h('form', { class: 'row', onsubmit: async (e) => { e.preventDefault(); const v = e.target.elements.pin.value; if (/^\d{4,6}$/.test(v)) { await setPin(v); e.target.reset(); render(); } } },
      h('input', { name: 'pin', type: 'password', inputmode: 'numeric', placeholder: '4 to 6 digits', autocomplete: 'off', maxlength: '6', 'aria-label': 'New PIN' }),
      h('button', { class: 'btn', type: 'submit' }, S.pin ? 'Change PIN' : 'Set PIN'),
      S.pin ? btn('Remove PIN', () => { S.pin = null; remove('pin'); render(); }, 'link danger') : null);
    return card(h('h2', null, 'Access'),
      h('p', { class: 'sub' }, 'Signed in as ' + (S.session ? S.session.email : '')),
      S.sync && S.sync.state === 'done' || S.settings.lastSync ? h('p', { class: 'sub' }, 'Last fetched from Gmail: ' + new Date(S.settings.lastSync || Date.now()).toLocaleString()) : null,
      form,
      h('div', { class: 'row' }, [12, 24, 36, 48].map((m) => btn('Rescan ' + m + ' mo', () => syncGmail(false, m))), btn('Sign out', signOut, 'link danger')));
  }

  /* ---------- shell ---------- */
  const TABS = [['overview', 'Overview'], ['dues', 'Dues'], ['spending', 'Spending'], ['plans', 'Installments'], ['cards', 'Cards'], ['india', 'India (INR)'], ['upload', 'Upload'], ['log', 'Scan log'], ['report', 'Report']];
  /* ---------- theme: auto (system), light or dark ---------- */
  const THEMES = ['auto', 'light', 'dark'];
  function applyTheme(t) {
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
  }
  function getTheme() { try { return THEMES.includes(localStorage.getItem('theme')) ? localStorage.getItem('theme') : 'auto'; } catch (e) { return 'auto'; } }
  function cycleTheme() { const n = THEMES[(THEMES.indexOf(getTheme()) + 1) % 3]; try { localStorage.setItem('theme', n); } catch (e) { /* ignore */ } applyTheme(n); render(); }
  applyTheme(getTheme());
  function render() {
    const root = document.getElementById('app');
    const keepScroll = window.scrollY;
    if (!S.loaded) { root.replaceChildren(h('div', { class: 'wrap' }, h('p', { class: 'sub pad' }, 'Loading your statements'))); return; }
    if (!S.session) { root.replaceChildren(gateView()); return; }
    if (S.locked) { root.replaceChildren(pinView()); return; }
    const D = A.build(S.statements, { today: todayIso(), overrides: S.overrides, manualPaid: S.manualPaid });
    S._D = D;
    document.body.classList.toggle('hide', S.hide);
    const views = { overview: vOverview, dues: vDues, spending: vSpending, plans: vPlans, cards: vCards, india: vIndia, upload: vUpload, log: vLog, report: vReport };
    const head = h('header', { class: 'top' }, h('div', { class: 'wrap row between' }, h('div', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('span', null, 'Statements')),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', 'aria-pressed': String(S.hide), onclick: () => { S.hide = !S.hide; try { localStorage.setItem('hide', S.hide ? '1' : '0'); } catch (e) { /* ignore */ } render(); } }, S.hide ? 'Show amounts' : 'Hide amounts'), btn('Theme: ' + getTheme()[0].toUpperCase() + getTheme().slice(1), cycleTheme, 'ghost'), btn(S.sync && S.sync.state === 'work' ? 'Fetching…' : 'Fetch from Gmail', () => syncGmail(false), 'primary'))),
      h('nav', { class: 'wrap tabs', role: 'tablist' }, TABS.map((t) => h('button', { class: 'tab' + (S.tab === t[0] ? ' on' : ''), role: 'tab', 'aria-selected': String(S.tab === t[0]), onclick: () => { S.tab = t[0]; S.month = null; S.cat = 'All'; S.pc = ''; S.pq = ''; S.card = 'All'; S.q = ''; S.limit = 40; render(); window.scrollTo(0, 0); } }, t[1]))));
    const body = h('main', { class: 'wrap' }, S.storeNote ? h('div', { class: 'banner' }, S.storeNote) : null, syncCard(), views[S.tab](D));
    const kept = keepInputs(root);
    root.replaceChildren(head, body, tip);
    restoreInputs(root, kept);
    window.scrollTo(0, keepScroll);
  }
  // render() rebuilds the page; keep typed text and focus in text fields across it.
  const textIn = (root) => Array.from(root.querySelectorAll('input')).filter((e) => /^(text|search|password|tel|email|number|)$/.test(e.type));
  const inKey = (e) => [e.name, e.placeholder, e.getAttribute('aria-label')].join('|');
  function keepInputs(root) {
    return { act: document.activeElement, list: textIn(root).map((e) => ({ k: inKey(e), v: e.value, a: e === document.activeElement, s: e.selectionStart, e: e.selectionEnd })) };
  }
  function restoreInputs(root, kept) {
    const now = textIn(root);
    kept.list.forEach((o, i) => {
      const e = now[i];
      if (!e || inKey(e) !== o.k) return;
      if (e.value !== o.v) e.value = o.v;
      if (o.a) { e.focus(); try { e.setSelectionRange(o.s, o.e); } catch (x) { /* number inputs */ } }
    });
  }
  function syncMsg(msg) { // progress text only: no full re-render, so typing is not interrupted
    S.sync.msg = msg;
    const el = document.getElementById('syncmsg');
    if (el) el.textContent = msg + '…'; else render();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    window.PwaAuth.preload();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.session && !S.locked && Date.now() - (Sy.meta().last || 0) > 60000) syncDrive(true); }); // pull the other device's changes when you come back
    render();
    initStore();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  });
})();
