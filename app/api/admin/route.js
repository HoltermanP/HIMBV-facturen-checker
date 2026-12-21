// Beheer van administraties (BV's) en bankrekeningen. Bearer-auth op INTAKE_SECRET of CRON_SECRET.
import { entities, addEntity, updateEntity, bankAccounts, upsertBankAccount, countUnassigned, assignNullTransactions } from '../../../lib/db.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const norm = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();

function authorized(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return !!token && (token === process.env.INTAKE_SECRET || token === process.env.CRON_SECRET);
}

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const [ents, accounts, unassigned] = await Promise.all([entities(), bankAccounts(), countUnassigned()]);
  return json({ entities: ents, accounts, unassigned });
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'verwacht JSON' }, 400); }

  if (b.action === 'entity_add') {
    if (!b.name || !['werkmaatschappij', 'holding'].includes(b.kind)) return json({ error: 'geef name en kind' }, 400);
    return json({ status: 'ok', id: await addEntity(String(b.name).slice(0, 80), b.kind) });
  }
  if (b.action === 'entity_update') {
    if (!Number.isInteger(Number(b.id)) || !b.name) return json({ error: 'geef id en name' }, 400);
    await updateEntity(Number(b.id), String(b.name).slice(0, 80), b.kvk, b.btw_nummer, b.aliases ? String(b.aliases).slice(0, 200) : null);
    return json({ status: 'ok' });
  }
  if (b.action === 'account_upsert') {
    const account = norm(b.account);
    if (!account || !['betaal', 'spaar'].includes(b.kind || 'betaal')) return json({ error: 'geef rekening en type' }, 400);
    await upsertBankAccount(account, String(b.label || '').slice(0, 60), b.kind || 'betaal', b.entity_id ? Number(b.entity_id) : null);
    return json({ status: 'ok', account });
  }
  if (b.action === 'assign_null') {
    const account = norm(b.account);
    if (!account) return json({ error: 'geef rekening' }, 400);
    return json({ status: 'ok', assigned: await assignNullTransactions(account) });
  }
  return json({ error: 'onbekende action' }, 400);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
