// Verkoop: klanten, uitgaande facturen, totalen en koppeling met bijschrijvingen.
import { sql } from './db.js';

const r2 = (n) => Math.round(n * 100) / 100;

export function totals(lines) {
  const byRate = {};
  let net = 0, vat = 0;
  for (const l of lines) {
    const n = r2(Number(l.qty) * Number(l.unit_price));
    const v = r2((n * Number(l.vat_rate)) / 100);
    net = r2(net + n); vat = r2(vat + v);
    const k = String(Number(l.vat_rate));
    byRate[k] = { net: r2((byRate[k]?.net || 0) + n), vat: r2((byRate[k]?.vat || 0) + v) };
  }
  return { net, vat, gross: r2(net + vat), byRate };
}

export async function listCustomers(entityId) {
  return await sql`select id, entity_id, name, address, postcode_city, kvk, btw_nummer, email, payment_days from customers where entity_id = ${entityId} order by name`;
}

export async function addCustomer(c) {
  const r = await sql`insert into customers (entity_id, name, address, postcode_city, kvk, btw_nummer, email, payment_days)
    values (${c.entity_id}, ${c.name}, ${c.address || null}, ${c.postcode_city || null}, ${c.kvk || null}, ${c.btw_nummer || null}, ${c.email || null}, ${c.payment_days || 30}) returning id`;
  return r[0].id;
}

export async function nextNumber(entityId, year) {
  const r = await sql`select number from sales_invoices where entity_id = ${entityId} and number like ${year + '-%'}`;
  const max = r.reduce((m, x) => Math.max(m, Number(String(x.number).split('-')[1]) || 0), 0);
  return `${year}-${String(max + 1).padStart(3, '0')}`;
}

export async function createInvoice(i) {
  const number = await nextNumber(i.entity_id, i.invoice_date.slice(0, 4));
  const due = new Date(Date.parse(i.invoice_date) + (i.payment_days || 30) * 86400000).toISOString().slice(0, 10);
  const r = await sql`insert into sales_invoices (entity_id, number, customer_id, invoice_date, due_date, notes)
    values (${i.entity_id}, ${number}, ${i.customer_id}, ${i.invoice_date}, ${due}, ${i.notes || null}) returning id`;
  const id = r[0].id;
  await sql`insert into sales_invoice_lines (invoice_id, description, qty, unit_price, vat_rate)
    select ${id}, u.d, u.q, u.p, u.v from unnest(${i.lines.map((l) => l.description)}::text[], ${i.lines.map((l) => Number(l.qty))}::numeric[],
      ${i.lines.map((l) => Number(l.unit_price))}::numeric[], ${i.lines.map((l) => Number(l.vat_rate))}::numeric[]) as u(d, q, p, v)`;
  return { id: Number(id), number };
}

async function withLines(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const lines = await sql`select invoice_id, description, qty, unit_price, vat_rate from sales_invoice_lines where invoice_id = any(${ids}::bigint[]) order by id`;
  return rows.map((r) => {
    const ls = lines.filter((l) => Number(l.invoice_id) === Number(r.id));
    return { ...r, id: Number(r.id), lines: ls, totals: totals(ls) };
  });
}

export async function listInvoices(entityId) {
  const rows = await sql`
    select i.id, i.entity_id, i.number, i.status, to_char(i.invoice_date, 'YYYY-MM-DD') as invoice_date, to_char(i.due_date, 'YYYY-MM-DD') as due_date,
           i.notes, i.sent_at, i.customer_id, c.name as customer_name, c.email as customer_email,
           (select t.id from transactions t where t.sales_invoice_id = i.id limit 1) as paid_tx,
           (select to_char(t.tx_date, 'YYYY-MM-DD') from transactions t where t.sales_invoice_id = i.id limit 1) as paid_date
    from sales_invoices i left join customers c on c.id = i.customer_id
    where i.entity_id = ${entityId} order by i.invoice_date desc, i.id desc`;
  return await withLines(rows);
}

export async function getInvoice(id) {
  const rows = await sql`
    select i.id, i.entity_id, i.number, i.status, to_char(i.invoice_date, 'YYYY-MM-DD') as invoice_date, to_char(i.due_date, 'YYYY-MM-DD') as due_date, i.notes,
           c.name as customer_name, c.address as customer_address, c.postcode_city as customer_city, c.btw_nummer as customer_btw, c.email as customer_email
    from sales_invoices i left join customers c on c.id = i.customer_id where i.id = ${id}`;
  const inv = (await withLines(rows))[0];
  if (!inv) return null;
  const e = await sql`select name, kvk, btw_nummer from entities where id = ${inv.entity_id}`;
  const b = await sql`select account, label from bank_accounts where entity_id = ${inv.entity_id} and kind = 'betaal' order by account limit 1`;
  return { ...inv, entity: e[0], iban: b[0]?.account || null };
}

// Koppel openstaande facturen aan bijschrijvingen: bedrag gelijk aan het factuurtotaal, en factuurnummer in de
// omschrijving of klantnaam in de tegenpartij (of het bedrag is binnen de rekening uniek).
export async function matchSalesInvoices() {
  const invoices = await listInvoicesOpen();
  if (!invoices.length) return 0;
  const txs = await sql`
    select t.id, t.amount, t.counterparty, t.description, b.entity_id
    from transactions t join bank_accounts b on b.account = t.account
    where t.amount > 0 and t.sales_invoice_id is null and (t.category is null or t.category in ('omzet', 'overige_opbrengsten'))`;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const used = new Set();
  let matched = 0;
  for (const inv of invoices) {
    const gross = inv.totals.gross;
    const cand = txs.filter((t) => !used.has(Number(t.id)) && Number(t.entity_id) === Number(inv.entity_id) && Math.abs(Number(t.amount) - gross) < 0.01);
    if (!cand.length) continue;
    const num = norm(inv.number);
    const cust = norm(inv.customer_name).slice(0, 8);
    const hit = cand.find((t) => norm(t.description).includes(num)) || cand.find((t) => cust.length >= 4 && norm(t.counterparty).includes(cust)) || (cand.length === 1 ? cand[0] : null);
    if (!hit) continue;
    used.add(Number(hit.id));
    await sql`update transactions set sales_invoice_id = ${inv.id}, category = coalesce(category, 'omzet'), category_source = coalesce(category_source, 'rule') where id = ${hit.id}`;
    matched++;
  }
  return matched;
}

async function listInvoicesOpen() {
  const rows = await sql`
    select i.id, i.entity_id, i.number, c.name as customer_name from sales_invoices i left join customers c on c.id = i.customer_id
    where i.status <> 'concept' and not exists (select 1 from transactions t where t.sales_invoice_id = i.id)`;
  return await withLines(rows);
}
