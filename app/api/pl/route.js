// W&V per bankrekening. Bearer-auth op INTAKE_SECRET.
//   GET  /api/pl?account=&year=   account: '' = totaal, '__none__' = zonder rekening, anders de rekening
//   POST /api/pl { action:'category', id, category }   rubriek van een boeking (leert per tegenpartij)
//   POST /api/pl { action:'label', account, label }    naam van een rekening
import { bankAccounts, entities as listEntities, transactionYears, plTransactions, setCategory, setAccountLabel, expectedItems, addExpected, deleteExpected } from '../../../lib/db.js';
import { autoCategorize, approveSuggestion } from '../../../lib/autocat.js';
import { buildPL, netOf } from '../../../lib/pl.js';
import { vpbForecast, btwForecast } from '../../../lib/tax.js';
import { computeExpected } from '../../../lib/expected.js';
import { CATEGORIES, CATEGORY_BY_KEY } from '../../../lib/categories.js';

import { loadBooks } from '../../../lib/books.js';
import { vatReturn } from '../../../lib/gl.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

function authorized(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return false;
  return token === process.env.INTAKE_SECRET || token === process.env.CRON_SECRET;
}

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const sp = new URL(req.url).searchParams;
  const account = sp.get('account') || '';
  const entity = sp.get('entity') || '';

  const [accounts, years, entityList] = await Promise.all([bankAccounts(), transactionYears(), listEntities()]);
  const year = Number(sp.get('year')) || years[0] || new Date().getFullYear();
  let rows = await plTransactions(account, year, entity);
  // Geconsolideerd: intercompany-posten (managementvergoeding) vallen tegen elkaar weg.
  // Alleen als er daadwerkelijk boekingen van minstens twee administraties zijn.
  const withData = new Set(accounts.filter((a) => a.entity_id && a.n > 0).map((a) => a.entity_id));
  const consolidated = !entity && withData.size > 1;
  if (consolidated) rows = rows.filter((r) => !CATEGORY_BY_KEY[r.category]?.intercompany);

  const transactions = rows.map((r) => {
    const { net, vat, estimated } = netOf(r);
    return {
      id: Number(r.id), tx_date: r.tx_date, amount: Number(r.amount), counterparty: r.counterparty,
      description: r.description, account: r.account, category: r.category, category_source: r.category_source,
      net, vat, estimated, doc: r.matched_doc_id ? Number(r.matched_doc_id) : null,
    };
  });

  const pl = buildPL(rows);
  const cutoff = rows.reduce((m, r) => (r.tx_date > m ? r.tx_date : m), `${year}-01-01`);
  // Verwachte boekingen: tellen alleen mee voor de gekozen rekening en zolang ze na de laatste bankboeking liggen.
  const expectedAll = (await expectedItems(year)).map(computeExpected);
  const accOk = (e) => (!account || !e.account || e.account === account) && (!entity || !e.entity_id || String(e.entity_id) === entity);
  const expectedOpen = expectedAll.filter((e) => accOk(e) && e.exp_date > cutoff);
  // Btw per kwartaal op factuurdatum uit het grootboek, zodat het aansluit op de aangifte.
  // Bij een filter op één bankrekening is er geen volledig grootboek; dan op bankdatum.
  let actual = null;
  if (!account) {
    try {
      const books = await loadBooks(entity || null, { asOf: new Date().toISOString().slice(0, 10) });
      if (books.entries.length) actual = vatReturn(books.entries, year).map((r) => ({ output: r['1a'].vat + r['1b'].vat, input: r.voorbelasting }));
    } catch { /* terugvallen op bankdatum */ }
  }
  return json({
    expected: expectedAll.map((e) => ({ ...e, open: accOk(e) && e.exp_date > cutoff })),
    accounts, years, year, account, entity, entities: entityList, consolidated,
    categories: CATEGORIES,
    pl,
    tax: {
      vpb: vpbForecast({ year, cutoff, resultYtd: pl.result.total, revenueYtd: pl.revenue.total, costYtd: pl.cost.total, rows, expected: expectedOpen }),
      btw: btwForecast({ year, cutoff, rows, expected: expectedOpen, actual }),
    },
    transactions,
  });
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'verwacht JSON' }, 400); }

  if (body.action === 'category') {
    const id = Number(body.id);
    const category = body.category || null;
    if (!Number.isInteger(id) || (category && !CATEGORY_BY_KEY[category])) return json({ error: 'ongeldige id of rubriek' }, 400);
    const extra = body.approve === true ? await approveSuggestion(id) : await setCategory(id, category, body.propagate === true);
    return json({ status: 'ok', extra });
  }
  if (body.action === 'expected_add') {
    const b = body;
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(b.exp_date || '') && b.label && Number(b.amount) > 0
      && ['in', 'out'].includes(b.direction) && CATEGORY_BY_KEY[b.category] && ['excl', 'incl', 'none'].includes(b.vat_mode);
    if (!ok) return json({ error: 'ongeldige invoer' }, 400);
    const id = await addExpected({ exp_date: b.exp_date, label: String(b.label).slice(0, 80), amount: Number(b.amount),
      direction: b.direction, category: b.category, vat_mode: b.vat_mode, vat_rate: Number(b.vat_rate ?? 21), account: b.account || null, entity_id: b.entity_id ? Number(b.entity_id) : null });
    return json({ status: 'ok', id });
  }
  if (body.action === 'expected_delete') {
    await deleteExpected(Number(body.id));
    return json({ status: 'ok' });
  }
  if (body.action === 'autocat') {
    return json({ status: 'ok', ...(await autoCategorize()) });
  }
  if (body.action === 'label') {
    if (!body.account || typeof body.account !== 'string') return json({ error: 'geef account' }, 400);
    await setAccountLabel(body.account, String(body.label || '').slice(0, 60));
    return json({ status: 'ok' });
  }
  return json({ error: 'onbekende action' }, 400);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
