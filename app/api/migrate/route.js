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
  await sql`alter table documents add column if not exists multi boolean not null default false`;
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
  await sql`create table if not exists entities (
    id int generated always as identity primary key, name text not null, kind text not null,
    kvk text, btw_nummer text, created_at timestamptz not null default now())`;
  await sql`alter table bank_accounts add column if not exists entity_id int references entities (id)`;
  await sql`alter table bank_accounts add column if not exists kind text not null default 'betaal'`;
  await sql`alter table expected_items add column if not exists entity_id int references entities (id)`;
  // Standaard twee administraties aanmaken (alleen als er nog geen zijn).
  const n = await sql`select count(*)::int as n from entities`;
  if (n[0].n === 0) {
    await sql`insert into entities (name, kind) values ('Werkmaatschappij', 'werkmaatschappij'), ('Holding', 'holding')`;
  }
  await sql`alter table documents add column if not exists entity_id      int references entities (id)`;
  await sql`alter table documents add column if not exists category       text`;
  await sql`alter table documents add column if not exists doc_kind       text default 'inkoop'`;
  await sql`alter table documents add column if not exists invoice_number text`;
  await sql`alter table documents add column if not exists due_date       date`;
  await sql`alter table transactions add column if not exists sales_invoice_id bigint`;
  await sql`alter table entities add column if not exists aliases text`;
  await sql`create table if not exists vendor_rules (key text primary key, entity_id int, category text not null)`;
  await sql`alter table documents add column if not exists paid_by text`;
  await sql`alter table vendor_rules add column if not exists paid_by text`;
  await sql`alter table documents add column if not exists file_hash text`;
  await sql`alter table bank_accounts add column if not exists opening_balance numeric(14,2)`;
  await sql`alter table bank_accounts add column if not exists opening_date date`;
  await sql`update documents set file_hash = encode(sha256(file_data), 'hex') where file_hash is null and file_data is not null`;
  await sql`create table if not exists manual_entries (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  entry_date date not null, description text not null,
  kind text not null default 'manual',
  created_at timestamptz not null default now()
)`;
  await sql`create table if not exists manual_lines (
  entry_id bigint not null references manual_entries (id) on delete cascade,
  account text not null, debit numeric(12,2) not null default 0, credit numeric(12,2) not null default 0
)`;
  await sql`create table if not exists customers (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  name text not null, address text, postcode_city text, kvk text, btw_nummer text, email text,
  payment_days int not null default 30
)`;
  await sql`create table if not exists sales_invoices (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  number text not null, customer_id bigint references customers (id),
  invoice_date date not null, due_date date not null,
  status text not null default 'concept',
  notes text, created_at timestamptz not null default now(), sent_at timestamptz,
  unique (entity_id, number)
)`;
  await sql`create table if not exists sales_invoice_lines (
  id bigint generated always as identity primary key,
  invoice_id bigint not null references sales_invoices (id) on delete cascade,
  description text not null, qty numeric(10,2) not null default 1,
  unit_price numeric(12,2) not null, vat_rate numeric(4,1) not null default 21
)`;
  await sql`create table if not exists closings (
  entity_id int not null references entities (id), period text not null,
  closed_at timestamptz not null default now(), note text, primary key (entity_id, period)
)`;
  // ?assign_expected=1: bestaande verwachte boekingen zonder administratie aan de werkmaatschappij koppelen.
  if (new URL(req.url).searchParams.get('assign_expected') === '1') {
    await sql`update expected_items set entity_id = (select id from entities where kind = 'werkmaatschappij' limit 1) where entity_id is null`;
  }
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
