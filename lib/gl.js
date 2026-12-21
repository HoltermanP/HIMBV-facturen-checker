// Grootboek: rekeningschema, journaalposten afgeleid uit bank, facturen en handboekingen, en rapportages.
// Alle bedragen in euro's; saldo = debet − credit. Per administratie wordt één set boekingen opgebouwd.
import { CATEGORY_BY_KEY } from './categories.js';
import { netOf } from './pl.js';
import { vpbOn } from './tax.js';

const r2 = (n) => Math.round(n * 100) / 100;
const iso = (d) => String(d).slice(0, 10);
const eps = 0.005;

export const ACCOUNTS = [
  { code: '0100', name: 'Bedrijfsmiddelen', type: 'asset' },
  { code: '0190', name: 'Cumulatieve afschrijving bedrijfsmiddelen', type: 'asset' },
  { code: '1090', name: 'Overboekingen onderweg (eigen rekeningen)', type: 'asset' },
  { code: '1100', name: 'Debiteuren', type: 'asset' },
  { code: '1400', name: 'Rekening-courant groepsmaatschappij', type: 'asset' },
  { code: '2000', name: 'Crediteuren', type: 'liability' },
  { code: '2100', name: 'Omzetbelasting (af te dragen)', type: 'liability' },
  { code: '2110', name: 'Voorbelasting (te vorderen)', type: 'asset' },
  { code: '2120', name: 'Rekening-courant Belastingdienst (btw)', type: 'liability' },
  { code: '2300', name: 'Vennootschapsbelasting (te betalen / voorschotten)', type: 'liability' },
  { code: '2400', name: 'Rekening-courant DGA', type: 'liability' },
  { code: '2500', name: 'Leningen en financiering', type: 'liability' },
  { code: '3000', name: 'Aandelenkapitaal', type: 'equity' },
  { code: '3100', name: 'Overige reserves', type: 'equity' },
  { code: '4000', name: 'Inkoop / uitbesteed werk', type: 'expense' },
  { code: '4100', name: 'Personeelskosten', type: 'expense' },
  { code: '4200', name: 'Huisvesting', type: 'expense' },
  { code: '4300', name: 'Auto- en reiskosten', type: 'expense' },
  { code: '4400', name: 'Kantoor- en ICT-kosten', type: 'expense' },
  { code: '4500', name: 'Verzekeringen', type: 'expense' },
  { code: '4600', name: 'Advies- en administratiekosten', type: 'expense' },
  { code: '4700', name: 'Marketing en representatie', type: 'expense' },
  { code: '4710', name: 'Hotel- en horecakosten', type: 'expense' },
  { code: '4800', name: 'Bankkosten en rente', type: 'expense' },
  { code: '4850', name: 'Afschrijvingen', type: 'expense' },
  { code: '4900', name: 'Overige kosten', type: 'expense' },
  { code: '4910', name: 'Betalingsverschillen', type: 'expense' },
  { code: '4950', name: 'Managementvergoeding (betaald)', type: 'expense' },
  { code: '4990', name: 'Vennootschapsbelasting', type: 'expense' },
  { code: '8000', name: 'Omzet', type: 'revenue' },
  { code: '8100', name: 'Overige opbrengsten', type: 'revenue' },
  { code: '8200', name: 'Managementvergoeding (ontvangen)', type: 'revenue' },
  { code: '8300', name: 'Rente-opbrengsten', type: 'revenue' },
  { code: '9999', name: 'Nog te rubriceren', type: 'asset' },
];
export const ACCOUNT_BY_CODE = Object.fromEntries(ACCOUNTS.map((a) => [a.code, a]));

const CAT_ACCOUNT = {
  omzet: '8000', overige_opbrengsten: '8100', rente_opbrengst: '8300',
  inkoop: '4000', personeel: '4100', huisvesting: '4200', auto_reis: '4300', kantoor_ict: '4400',
  verzekeringen: '4500', advies_admin: '4600', marketing: '4700', horeca_hotel: '4710', bank_rente: '4800', overige_kosten: '4900',
  btw: '2120', vpb: '2300', prive: '2400', financiering: '2500', investering: '0100',
  intern: '1400', intern_spaar: '1090',
};
export function catAccount(cat, amount) {
  if (cat === 'managementvergoeding') return amount > 0 ? '8200' : '4950';
  return CAT_ACCOUNT[cat] || null;
}

export const bankCode = (account) => `B:${account}`;
export function accountInfo(code, banks = []) {
  if (ACCOUNT_BY_CODE[code]) return ACCOUNT_BY_CODE[code];
  if (code.startsWith('B:')) {
    const b = banks.find((x) => bankCode(x.account) === code);
    return { code, name: `${b?.kind === 'spaar' ? 'Spaarrekening' : 'Bank'} – ${b?.label || code.slice(2)}`, type: 'asset' };
  }
  return { code, name: code, type: 'asset' };
}

const rateOf = (net, vat) => {
  if (net <= 0 || vat <= 0) return 0;
  const f = vat / net;
  return Math.abs(f - 0.09) < Math.abs(f - 0.21) ? (f < 0.045 ? 0 : 9) : 21;
};
const L = (a, d, c, vat) => ({ a, d: r2(d || 0), c: r2(c || 0), ...(vat ? { vat } : {}) });
const isPlOrAsset = (cat) => cat && (cat.type !== 'excluded' || cat.key === 'investering'); // investering: met btw-splitsing naar 0100

// Boekt één bedrag naar een rubrieksrekening met btw; side bepaalt of rubriek aan debet- of creditzijde staat.
// money: 'in' (bank debet) | 'out' (bank credit); counter = bank- of tegenrekening die het bruto bedrag draagt.
function vatSplit(acct, net, vat, rev, counterSide) {
  // rev: rubriek is opbrengst (btw-rekening 2100) of kosten/activa (2110); counterSide 'd' = tegenrekening debet
  const lines = [];
  const vatAcct = ACCOUNT_BY_CODE[acct]?.type === 'revenue' ? '2100' : '2110';
  const cat = counterSide === 'd' ? 'c' : 'd'; // rubriek staat aan de tegenovergestelde zijde
  const tag = { rate: rateOf(net, vat), base: net };
  lines.push(cat === 'c' ? L(acct, 0, net) : L(acct, net, 0));
  if (vat > eps) lines.push(cat === 'c' ? L(vatAcct, 0, vat, tag) : L(vatAcct, vat, 0, tag));
  else if (net > eps && vatAcct === '2100') lines.push({ a: '2100', d: 0, c: 0, vat: tag, zero: true }); // 0%-omzet voor de aangifte
  return lines;
}

// ---- Boekingen uit één bankrekening-regel ------------------------------------------------
function postTx(tx, out) {
  const a = Number(tx.amount);
  const abs = r2(Math.abs(a));
  const bank = bankCode(tx.account);
  const bankSide = a > 0 ? 'd' : 'c';
  const cat = CATEGORY_BY_KEY[tx.category];
  const date = iso(tx.tx_date);
  const meta = { vendor: tx.doc_vendor || tx.counterparty || '', file: tx.doc_file || '', inv: tx.doc_inv || '', doc: tx.matched_doc_id ? Number(tx.matched_doc_id) : null };
  const base = { date, desc: `${tx.counterparty || ''} ${tx.description || ''}`.trim().slice(0, 120), src: 'bank', ref: `bank:${tx.id}`, meta };

  // Gekoppeld aan een eigen verkoopfactuur: debiteuren afboeken.
  if (tx.sales_invoice_id) {
    out.push({ ...base, lines: a > 0 ? [L(bank, abs, 0), L('1100', 0, abs)] : [L(bank, 0, abs), L('1100', abs, 0)] });
    return;
  }
  if (!cat) { // nog niet ingedeeld
    out.push({ ...base, lines: a > 0 ? [L(bank, abs, 0), L('9999', 0, abs)] : [L(bank, 0, abs), L('9999', abs, 0)] });
    return;
  }
  const acct = catAccount(tx.category, a);
  if (!acct) {
    out.push({ ...base, lines: a > 0 ? [L(bank, abs, 0), L('9999', 0, abs)] : [L(bank, 0, abs), L('9999', abs, 0)] });
    return;
  }

  // Niet-resultaat rubrieken: bank tegenover de balansrekening.
  if (!isPlOrAsset(cat)) {
    out.push({ ...base, lines: a > 0 ? [L(bank, abs, 0), L(acct, 0, abs)] : [L(bank, 0, abs), L(acct, abs, 0)] });
    return;
  }

  // Gekoppelde factuur: kosten/omzet op factuurdatum via crediteuren/debiteuren, bank betaalt af.
  if (tx.matched_doc_id && tx.doc_amount != null) {
    const gross = r2(Math.abs(Number(tx.doc_amount)));
    const { vat: v0 } = netOf({ amount: a > 0 ? gross : -gross, category: tx.category, receipt_status: tx.receipt_status, matched_doc_id: tx.matched_doc_id, doc_vat: tx.doc_vat });
    const net = r2(gross - v0);
    const control = a > 0 ? '1100' : '2000';
    const invDate = tx.doc_date ? iso(tx.doc_date) : date;
    const rest = vatSplit(acct, net, v0, a > 0, a > 0 ? 'd' : 'c');
    out.push({ date: invDate, desc: `Factuur ${tx.counterparty || ''} ${tx.description || ''}`.trim().slice(0, 120), src: 'invoice', ref: `inv:${tx.id}`, meta,
      lines: [a > 0 ? L(control, gross, 0) : L(control, 0, gross), ...rest] });
    out.push({ ...base, lines: a > 0 ? [L(bank, abs, 0), L(control, 0, abs)] : [L(bank, 0, abs), L(control, abs, 0)] });
    const resid = r2(gross - abs); // gefactureerd min betaald
    if (Math.abs(resid) > eps) {
      out.push({ ...base, src: 'diff', ref: `diff:${tx.id}`, desc: `Betalingsverschil ${base.desc}`.slice(0, 120),
        lines: a > 0
          ? (resid > 0 ? [L('4910', resid, 0), L('1100', 0, resid)] : [L('1100', -resid, 0), L('4910', 0, -resid)])
          : (resid > 0 ? [L('2000', resid, 0), L('4910', 0, resid)] : [L('4910', -resid, 0), L('2000', 0, -resid)]) });
    }
    return;
  }

  // Kasboeking: bank tegenover rubriek, met btw.
  const { net: n0, vat: v } = netOf(tx);
  const net = r2(Math.abs(n0));
  const rest = vatSplit(acct, net, v, a > 0, bankSide);
  out.push({ ...base, lines: [a > 0 ? L(bank, abs, 0) : L(bank, 0, abs), ...rest] });
}

// ---- Alle boekingen van één administratie ------------------------------------------------
// input: { banks, transactions, docs (ongematchte inkoopfacturen), salesInvoices, manual }
export function buildEntries(input, opts = {}) {
  const { asOf = new Date().toISOString().slice(0, 10), provisional = true } = opts;
  const entries = [];
  for (const tx of input.transactions) postTx(tx, entries);

  // Ongekoppelde facturen: open crediteur (inkoop) of open debiteur (verkoop, rubriek = opbrengst).
  // Dubbel geüploade facturen (zelfde bedrag en datum als een al gekoppelde of eerdere factuur) tellen niet mee.
  const dupKey = (amount, date) => `${Math.abs(Number(amount)).toFixed(2)}|${iso(date)}`;
  const seen = new Set(input.transactions.filter((t) => t.matched_doc_id && t.doc_amount != null).map((t) => dupKey(t.doc_amount, t.doc_date || t.tx_date)));
  for (const d of input.docs || []) {
    const cat = CATEGORY_BY_KEY[d.category];
    const acct = cat ? catAccount(d.category, cat.type === 'revenue' ? 1 : -1) : null;
    if (!acct || d.amount == null) continue;
    const key = dupKey(d.amount, d.doc_date || d.created_at);
    if (seen.has(key)) continue;
    seen.add(key);
    const gross = r2(Math.abs(Number(d.amount)));
    const sales = cat.type === 'revenue';
    const { vat } = netOf({ amount: sales ? gross : -gross, category: d.category, receipt_status: 'open', matched_doc_id: d.id, doc_vat: d.vat });
    const net = r2(gross - vat);
    entries.push({ date: iso(d.doc_date || d.created_at), desc: `Factuur ${d.vendor || ''} ${d.invoice_number || ''}`.trim(), src: 'invoice', ref: `doc:${d.id}`, meta: { vendor: d.vendor || '', file: d.attachment_name || '', inv: d.invoice_number || '', doc: Number(d.id) },
      lines: sales ? [L('1100', gross, 0), ...vatSplit(acct, net, vat, true, 'd')] : [L(d.paid_by === 'prive' ? '2400' : '2000', 0, gross), ...vatSplit(acct, net, vat, false, 'c')] });
  }

  // Eigen verkoopfacturen (alles behalve concept).
  for (const inv of input.salesInvoices || []) {
    if (inv.status === 'concept') continue;
    const byRate = new Map();
    for (const l of inv.lines) {
      const net = r2(Number(l.qty) * Number(l.unit_price));
      byRate.set(Number(l.vat_rate), r2((byRate.get(Number(l.vat_rate)) || 0) + net));
    }
    let gross = 0;
    const rest = [];
    for (const [rate, net] of byRate) {
      const vat = r2(net * rate / 100);
      gross = r2(gross + net + vat);
      if (net >= 0) { rest.push(L('8000', 0, net)); if (vat > eps) rest.push(L('2100', 0, vat, { rate, base: net })); else rest.push({ a: '2100', d: 0, c: 0, vat: { rate, base: net }, zero: true }); }
      else { rest.push(L('8000', -net, 0)); if (vat < -eps) rest.push(L('2100', -vat, 0, { rate, base: net })); }
    }
    entries.push({ date: iso(inv.invoice_date), desc: `Verkoopfactuur ${inv.number} ${inv.customer_name || ''}`.trim(), src: 'sales', ref: `sales:${inv.id}`,
      lines: [L('1100', gross > 0 ? gross : 0, gross < 0 ? -gross : 0), ...rest] });
  }

  // Beginsaldo per bankrekening uit het oudste afschrift (tegenover de reserves), tenzij de beginbalans
  // voor die rekening al met de hand is ingevoerd.
  const manualOpenBanks = new Set((input.manual || []).filter((m) => m.kind === 'opening').flatMap((m) => m.lines.map((l) => l.account)));
  for (const b of input.banks || []) {
    const bal = Number(b.opening_balance);
    if (!b.opening_date || !Number.isFinite(bal) || Math.abs(bal) < eps || manualOpenBanks.has(bankCode(b.account))) continue;
    entries.push({ date: iso(b.opening_date), desc: `Beginsaldo ${b.label || b.account} (uit afschrift)`, src: 'opening', ref: `openbank:${b.account}`,
      lines: bal > 0 ? [L(bankCode(b.account), bal, 0), L('3100', 0, bal)] : [L(bankCode(b.account), 0, -bal), L('3100', -bal, 0)] });
  }

  // Handmatige boekingen (incl. beginbalans).
  for (const m of input.manual || []) {
    entries.push({ date: iso(m.entry_date), desc: m.description, src: m.kind === 'opening' ? 'opening' : 'manual', ref: `man:${m.id}`, manualId: Number(m.id), kind: m.kind,
      lines: m.lines.map((l) => L(l.account, Number(l.debit), Number(l.credit))) });
  }

  entries.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  return addDerived(entries, input, { asOf, provisional });
}

const lineSum = (entries, filter) => {
  const m = new Map();
  for (const e of entries) for (const l of e.lines) {
    if (!filter(e, l)) continue;
    const x = m.get(l.a) || { d: 0, c: 0 };
    x.d += l.d; x.c += l.c; m.set(l.a, x);
  }
  return m;
};

// Btw-afdracht per kwartaal (2100/2110 -> 2120) en voorlopige vennootschapsbelasting.
function addDerived(entries, input, { asOf, provisional }) {
  if (!entries.length) return entries;
  const first = +entries[0].date.slice(0, 4);
  const last = +asOf.slice(0, 4);
  const derived = [];

  for (let y = first; y <= last; y++) {
    for (let q = 1; q <= 4; q++) {
      const start = `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
      const endM = q * 3;
      const end = new Date(Date.UTC(y, endM, 0)).toISOString().slice(0, 10);
      if (end > asOf) continue; // kwartaal nog niet afgesloten
      const m = lineSum(entries, (e, l) => e.date >= start && e.date <= end && (l.a === '2100' || l.a === '2110') && e.src !== 'btwsettle');
      const out = r2((m.get('2100')?.c || 0) - (m.get('2100')?.d || 0));
      const inp = r2((m.get('2110')?.d || 0) - (m.get('2110')?.c || 0));
      const due = r2(out - inp);
      if (Math.abs(out) < eps && Math.abs(inp) < eps) continue;
      derived.push({ date: end, desc: `Btw-aangifte ${y} Q${q}`, src: 'btwsettle', ref: `btw:${y}Q${q}`, period: `${y}-Q${q}`,
        lines: [
          out >= 0 ? L('2100', out, 0) : L('2100', 0, -out),
          inp >= 0 ? L('2110', 0, inp) : L('2110', -inp, 0),
          due >= 0 ? L('2120', 0, due) : L('2120', -due, 0),
        ] });
    }
  }

  // Afschrijvingen: elk bedrijfsmiddel (boeking op 0100) lineair in 5 jaar, per maand, vanaf de aanschafmaand.
  const byMonth = new Map();
  for (const a of assetRegister(entries, asOf)) for (const [month, amt] of a.schedule) byMonth.set(month, r2((byMonth.get(month) || 0) + amt));
  for (const [month, amt] of [...byMonth].sort()) {
    const [yy, mm] = month.split('-').map(Number);
    const end = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
    derived.push({ date: end > asOf ? asOf : end, desc: `Afschrijving bedrijfsmiddelen ${month}`, src: 'afschrijving', ref: `afs:${month}`, lines: [L('4850', amt, 0), L('0190', 0, amt)] });
  }

  // Vennootschapsbelasting per boekjaar (voorlopig = berekend uit het resultaat tot nu).
  const manualVpb = new Set((input.manual || []).filter((m) => m.kind === 'vpb').map((m) => iso(m.entry_date).slice(0, 4)));
  const all = [...entries, ...derived];
  for (let y = first; y <= last; y++) {
    if (manualVpb.has(String(y))) continue;
    const yearEnd = `${y}-12-31`;
    if (yearEnd > asOf && !(provisional && y === last)) continue;
    const m = lineSum(all, (e, l) => e.date.startsWith(String(y)) && e.date <= asOf && ACCOUNT_BY_CODE[l.a] && ['revenue', 'expense'].includes(ACCOUNT_BY_CODE[l.a].type) && l.a !== '4990');
    let profit = 0;
    for (const [code, v] of m) profit += ACCOUNT_BY_CODE[code].type === 'revenue' ? v.c - v.d : v.c - v.d; // credit − debet
    const tax = vpbOn(r2(profit));
    if (tax > eps) derived.push({ date: yearEnd > asOf ? asOf : yearEnd, desc: `Vennootschapsbelasting ${y}${yearEnd > asOf ? ' (voorlopig)' : ''}`, src: 'vpb', ref: `vpb:${y}`,
      lines: [L('4990', tax, 0), L('2300', 0, tax)] });
  }
  return [...entries, ...derived].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}

// Activastaat: aanschaf, afschrijving tot nu en boekwaarde per bedrijfsmiddel. 60 maanden, geen restwaarde.
export const DEPRECIATION_MONTHS = 60;
export function assetRegister(entries, asOf) {
  const out = [];
  for (const e of entries) {
    if (e.src === 'opening' || e.src === 'afschrijving' || e.date > asOf) continue;
    for (const l of e.lines) {
      if (l.a !== '0100' || l.d <= eps) continue;
      const cost = r2(l.d);
      const per = r2(cost / DEPRECIATION_MONTHS);
      const schedule = [];
      let y = +e.date.slice(0, 4), m = +e.date.slice(5, 7), done = 0;
      for (let i = 0; i < DEPRECIATION_MONTHS; i++) {
        const month = `${y}-${String(m).padStart(2, '0')}`;
        if (`${month}-01` > asOf) break;
        const amt = i === DEPRECIATION_MONTHS - 1 ? r2(cost - done) : per;
        schedule.push([month, amt]); done = r2(done + amt);
        if (++m > 12) { m = 1; y++; }
      }
      out.push({ date: e.date, desc: e.desc, cost, perMonth: per, depreciated: done, bookValue: r2(cost - done), schedule });
    }
  }
  return out;
}

// ---- Rapportages ---------------------------------------------------------------------------
export function flatten(entries) {
  const out = [];
  for (const e of entries) for (const l of e.lines) out.push({ ...l, date: e.date, src: e.src, desc: e.desc, ref: e.ref, meta: e.meta });
  return out;
}

export function saldoMap(lines, from, to) {
  const m = new Map();
  for (const l of lines) {
    if ((from && l.date < from) || (to && l.date > to)) continue;
    const x = m.get(l.a) || { d: 0, c: 0 };
    x.d = r2(x.d + l.d); x.c = r2(x.c + l.c); m.set(l.a, x);
  }
  return m;
}

export function trialBalance(entries, banks, asOf) {
  const m = saldoMap(flatten(entries), null, asOf);
  return [...m.entries()].map(([code, v]) => ({ ...accountInfo(code, banks), debit: v.d, credit: v.c, saldo: r2(v.d - v.c) }))
    .sort((a, b) => (a.code < b.code ? -1 : 1));
}

export function balanceSheet(entries, banks, asOf) {
  const lines = flatten(entries).filter((l) => l.date <= asOf);
  const year = asOf.slice(0, 4);
  const m = saldoMap(lines, null, asOf);
  const assets = [], liabilities = [], equity = [];
  let prior = 0, current = 0;
  for (const [code, v] of m) {
    const info = accountInfo(code, banks);
    const saldo = r2(v.d - v.c);
    if (Math.abs(saldo) < eps) continue;
    if (info.type === 'asset') assets.push({ ...info, amount: saldo });
    else if (info.type === 'liability') liabilities.push({ ...info, amount: r2(-saldo) });
    else if (info.type === 'equity') equity.push({ ...info, amount: r2(-saldo) });
  }
  for (const l of lines) {
    const t = ACCOUNT_BY_CODE[l.a]?.type;
    if (t !== 'revenue' && t !== 'expense') continue;
    if (l.date.slice(0, 4) < year) prior = r2(prior + l.c - l.d); else current = r2(current + l.c - l.d);
  }
  const sum = (a) => r2(a.reduce((s, x) => s + x.amount, 0));
  const byCode = (a, b) => (a.code < b.code ? -1 : 1);
  assets.sort(byCode); liabilities.sort(byCode); equity.sort(byCode);
  const totalAssets = sum(assets);
  const totalEquity = r2(sum(equity) + prior + current);
  const totalLiab = sum(liabilities);
  return { asOf, assets, liabilities, equity, priorResult: prior, currentResult: current, totalAssets, totalEquity, totalLiabilities: totalLiab,
    totalPassiva: r2(totalEquity + totalLiab), check: r2(totalAssets - totalEquity - totalLiab) };
}

export function profitLoss(entries, from, to) {
  const m = saldoMap(flatten(entries), from, to);
  const revenue = [], expenses = [];
  for (const [code, v] of m) {
    const info = ACCOUNT_BY_CODE[code];
    if (!info) continue;
    if (info.type === 'revenue') revenue.push({ ...info, amount: r2(v.c - v.d) });
    else if (info.type === 'expense') expenses.push({ ...info, amount: r2(v.d - v.c) });
  }
  const sum = (a) => r2(a.reduce((s, x) => s + x.amount, 0));
  const byCode = (a, b) => (a.code < b.code ? -1 : 1);
  revenue.sort(byCode); expenses.sort(byCode);
  const exTax = expenses.filter((e) => e.code !== '4990');
  const result = r2(sum(revenue) - sum(expenses));
  return { from, to, revenue, expenses, totalRevenue: sum(revenue), totalExpenses: sum(expenses), resultBeforeTax: r2(sum(revenue) - sum(exTax)), result };
}

// Btw-aangifte per kwartaal (rubrieken 1a/1b/1e en 5b), op factuurdatum.
export function vatReturn(entries, year) {
  const out = [];
  for (let q = 1; q <= 4; q++) {
    const start = `${year}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(year, q * 3, 0)).toISOString().slice(0, 10);
    const r = { q, '1a': { base: 0, vat: 0 }, '1b': { base: 0, vat: 0 }, '1e': { base: 0, vat: 0 }, voorbelasting: 0 };
    for (const e of entries) {
      if (e.date < start || e.date > end || e.src === 'btwsettle') continue;
      for (const l of e.lines) {
        if (!l.vat && l.a !== '2110') continue;
        if (l.a === '2100') {
          const k = l.vat.rate === 21 ? '1a' : l.vat.rate === 9 ? '1b' : '1e';
          const sign = l.c - l.d >= 0 && !l.zero ? 1 : l.zero ? 1 : -1;
          r[k].base = r2(r[k].base + sign * Math.abs(l.vat.base));
          r[k].vat = r2(r[k].vat + (l.c - l.d));
        } else if (l.a === '2110') r.voorbelasting = r2(r.voorbelasting + l.d - l.c);
      }
    }
    r.totalDue = r2(r['1a'].vat + r['1b'].vat - r.voorbelasting);
    r.closed = end <= new Date().toISOString().slice(0, 10);
    out.push(r);
  }
  return out;
}

export function ledgerFor(entries, code, from, to) {
  let running = 0;
  const rows = [];
  for (const l of flatten(entries)) {
    if (l.a !== code) continue;
    if (to && l.date > to) continue;
    running = r2(running + l.d - l.c);
    if (!from || l.date >= from) rows.push({ date: l.date, desc: l.desc, src: l.src, doc: l.meta?.doc || null, debit: l.d, credit: l.c, saldo: running });
  }
  return rows;
}
