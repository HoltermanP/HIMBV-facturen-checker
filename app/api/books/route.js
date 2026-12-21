// Boekhouding: balans, W&V, btw-aangifte, grootboek, journaalposten en afsluiting.
//   GET /api/books?entity=&year=&asOf=&account=      entity '' = geconsolideerd
//   POST /api/books { action: 'manual_add' | 'manual_delete' | 'close' | 'reopen' | 'opening_bank' ... }
import { loadBooks } from '../../../lib/books.js';
import { balanceSheet, profitLoss, vatReturn, trialBalance, ledgerFor, assetRegister, accountInfo, ACCOUNTS, flatten, saldoMap } from '../../../lib/gl.js';
import { sql } from '../../../lib/db.js';
import { classifyCost } from '../../../lib/costtypes.js';
import { closingOverview } from '../../../lib/closing.js';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

function authorized(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return !!token && (token === process.env.INTAKE_SECRET || token === process.env.CRON_SECRET);
}
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const sp = new URL(req.url).searchParams;
  const entity = sp.get('entity') || '';
  const today = new Date().toISOString().slice(0, 10);
  const year = Number(sp.get('year')) || Number(today.slice(0, 4));
  const asOf = sp.get('asOf') || (year < Number(today.slice(0, 4)) ? `${year}-12-31` : today);

  const books = await loadBooks(entity || null, { asOf });
  const consolidated = !entity && books.dataEntityIds.length > 1;
  const entries = books.entries.filter((e) => e.date <= asOf);

  const bs = balanceSheet(entries, books.banks, asOf);
  // Geconsolideerd: managementvergoeding tussen de BV's weglaten in de presentatie (saldo blijft in het resultaat).
  const pl = profitLoss(entries, `${year}-01-01`, `${year}-12-31` < asOf ? `${year}-12-31` : asOf);
  let intercompany = 0;
  if (consolidated) {
    const skip = new Set(['4950', '8200']);
    const rev = pl.revenue.filter((a) => skip.has(a.code)).reduce((s, a) => s + a.amount, 0);
    const exp = pl.expenses.filter((a) => skip.has(a.code)).reduce((s, a) => s + a.amount, 0);
    intercompany = Math.round((rev - exp) * 100) / 100;
    pl.revenue = pl.revenue.filter((a) => !skip.has(a.code));
    pl.expenses = pl.expenses.filter((a) => !skip.has(a.code));
  }
  const accountCode = sp.get('account');
  const out = {
    entity, consolidated, year, asOf, entities: books.entities,
    accounts: [...ACCOUNTS, ...books.banks.map((b) => accountInfo(`B:${b.account}`, books.banks))],
    balance: bs, pl: { ...pl, intercompany },
    vat: consolidated ? null : vatReturn(entries, year),
    trial: trialBalance(entries, books.banks, asOf),
    manual: books.entries.filter((e) => e.manualId).map((e) => ({ id: e.manualId, entity: e.entity, date: e.date, desc: e.desc, kind: e.kind, lines: e.lines })),
    assets: assetRegister(books.entries, asOf).map(({ schedule, ...a }) => a),
    ledger: accountCode ? ledgerFor(entries, accountCode, `${year}-01-01`, asOf) : null,
  };
  if (sp.get('view') === 'costs') {
    const from = `${year}-01-01`, to = `${year}-12-31` < asOf ? `${year}-12-31` : asOf;
    out.costs = flatten(entries)
      .filter((l) => /^4\d{3}$/.test(l.a) && l.a !== '4990' && l.date >= from && l.date <= to && Math.abs(l.d - l.c) > 0.004)
      .map((l) => ({ date: l.date, desc: l.desc, src: l.src, doc: l.meta?.doc || null, account: l.a, amount: Math.round((l.d - l.c) * 100) / 100, ...classifyCost(l.meta, l.desc, l.a) }));
  }
  if (entity) out.closing = await closingOverview(Number(entity), year, books, entries, asOf);
  return json(out);
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'verwacht JSON' }, 400); }

  if (b.action === 'manual_add') {
    const lines = (b.lines || []).filter((l) => l.account && (Number(l.debit) || Number(l.credit)));
    const deb = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
    const cre = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
    if (!Number(b.entity_id) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !b.description || lines.length < 2) return json({ error: 'geef administratie, datum, omschrijving en minstens twee regels' }, 400);
    if (Math.abs(deb - cre) > 0.005) return json({ error: `Debet (${deb.toFixed(2)}) en credit (${cre.toFixed(2)}) zijn niet gelijk` }, 400);
    const closed = await sql`select 1 from closings where entity_id = ${Number(b.entity_id)} and (period = ${b.date.slice(0, 4)}
      or period = ${b.date.slice(0, 4) + '-Q' + Math.ceil(Number(b.date.slice(5, 7)) / 3)})`;
    if (closed.length) return json({ error: 'Deze periode is afgesloten; heropen de periode eerst.' }, 409);
    const kind = ['manual', 'opening', 'vpb'].includes(b.kind) ? b.kind : 'manual';
    const r = await sql`insert into manual_entries (entity_id, entry_date, description, kind) values (${Number(b.entity_id)}, ${b.date}, ${String(b.description).slice(0, 120)}, ${kind}) returning id`;
    const id = r[0].id;
    await sql`insert into manual_lines (entry_id, account, debit, credit)
      select ${id}, u.a, u.d, u.c from unnest(${lines.map((l) => String(l.account))}::text[], ${lines.map((l) => Number(l.debit || 0))}::numeric[], ${lines.map((l) => Number(l.credit || 0))}::numeric[]) as u(a, d, c)`;
    return json({ status: 'ok', id });
  }
  if (b.action === 'manual_delete') {
    await sql`delete from manual_entries where id = ${Number(b.id)}`;
    return json({ status: 'ok' });
  }
  if (b.action === 'close' || b.action === 'reopen') {
    const e = Number(b.entity_id);
    if (!e || !/^\d{4}(-Q[1-4])?$/.test(b.period || '')) return json({ error: 'geef entity_id en period' }, 400);
    if (b.action === 'close') await sql`insert into closings (entity_id, period, note) values (${e}, ${b.period}, ${b.note || null}) on conflict (entity_id, period) do update set closed_at = now(), note = excluded.note`;
    else await sql`delete from closings where entity_id = ${e} and period = ${b.period}`;
    return json({ status: 'ok' });
  }
  return json({ error: 'onbekende action' }, 400);
}
