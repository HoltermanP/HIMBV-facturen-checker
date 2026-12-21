// Draait de (idempotente, alleen toevoegende) schema-uitbreidingen. Bearer-auth op CRON_SECRET.
// Handig als je lokaal geen DATABASE_URL hebt: POST /api/migrate.
import { neon } from '@neondatabase/serverless';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!process.env.CRON_SECRET || token !== process.env.CRON_SECRET) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const sql = neon(process.env.DATABASE_URL);
  await sql`alter table transactions add column if not exists account text`;
  await sql`alter table transactions add column if not exists category text`;
  await sql`alter table transactions add column if not exists category_source text`;
  await sql`create index if not exists transactions_account_idx on transactions (account)`;
  await sql`create table if not exists category_rules (key text primary key, category text not null)`;
  await sql`create table if not exists bank_accounts (account text primary key, label text)`;
  await sql`create table if not exists expected_items (
    id bigint generated always as identity primary key,
    exp_date date not null, label text not null, amount numeric(12,2) not null,
    direction text not null, category text not null, vat_mode text not null default 'excl',
    vat_rate numeric(4,1) not null default 21, account text,
    created_at timestamptz not null default now())`;
  // ?cleanup=rules: indelingen die door de eerdere (te grove) tegenpartij-regel zijn gezet terugdraaien
  // voor tegenpartijen met grote of gemengde (af én bij) boekingen; handmatige keuzes blijven staan.
  let cleared = null;
  if (new URL(req.url).searchParams.get('cleanup') === 'rules') {
    const rows = await sql`
      update transactions set category = null, category_source = null
      where category_source = 'rule' and lower(trim(counterparty)) in (
        select lower(trim(counterparty)) from transactions
        where category_source = 'rule' and counterparty is not null
        group by 1
        having max(abs(amount)) >= 2000 or (min(amount) < 0 and max(amount) > 0))
      returning id`;
    cleared = rows.length;
    await sql`delete from category_rules where key not like '%|%'`;
  }
  return Response.json({ status: 'ok', cleared });
}
