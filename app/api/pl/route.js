// W&V per bankrekening. Bearer-auth op INTAKE_SECRET.
//   GET  /api/pl?account=&year=   account: '' = totaal, '__none__' = zonder rekening, anders de rekening
//   POST /api/pl { action:'category', id, category }   rubriek van een boeking (leert per tegenpartij)
//   POST /api/pl { action:'label', account, label }    naam van een rekening
import { bankAccounts, transactionYears, plTransactions, setCategory, setAccountLabel } from '../../../lib/db.js';
import { autoCategorize, approveSuggestion } from '../../../lib/autocat.js';
import { buildPL, netOf } from '../../../lib/pl.js';
import { vpbForecast, btwForecast } from '../../../lib/tax.js';
import { CATEGORIES, CATEGORY_BY_KEY } from '../../../lib/categories.js';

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

  const [accounts, years] = await Promise.all([bankAccounts(), transactionYears()]);
  const year = Number(sp.get('year')) || years[0] || new Date().getFullYear();
  const rows = await plTransactions(account, year);

  const transactions = rows.map((r) => {
    const { net, vat, estimated } = netOf(r);
    return {
      id: Number(r.id), tx_date: r.tx_date, amount: Number(r.amount), counterparty: r.counterparty,
      description: r.description, account: r.account, category: r.category, category_source: r.category_source,
      net, vat, estimated,
    };
  });

  const pl = buildPL(rows);
  const cutoff = rows.reduce((m, r) => (r.tx_date > m ? r.tx_date : m), `${year}-01-01`);
  return json({
    accounts, years, year, account,
    categories: CATEGORIES,
    pl,
    tax: {
      vpb: vpbForecast({ year, cutoff, resultYtd: pl.result.total, rows }),
      btw: btwForecast({ year, cutoff, rows }),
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
