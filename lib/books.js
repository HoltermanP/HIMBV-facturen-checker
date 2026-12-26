// Laden van boekhouddata uit de database en opbouwen van het grootboek per administratie.
import { sql } from './db.js';
import { buildEntries } from './gl.js';

export async function loadEntities() {
  return await sql`select id, name, kind, kvk, btw_nummer, aliases from entities order by id`;
}

export async function loadBanks(entityId) {
  return await sql`select account, label, kind, entity_id, opening_balance, to_char(opening_date, 'YYYY-MM-DD') as opening_date from bank_accounts where entity_id = ${entityId} order by account`;
}

export async function loadInput(entityId) {
  const [banks, transactions, docs, invs, manual] = await Promise.all([
    loadBanks(entityId),
    sql`
      select t.id, to_char(t.tx_date, 'YYYY-MM-DD') as tx_date, t.amount, t.counterparty, t.description, t.account, t.category,
             t.receipt_status, t.matched_doc_id, t.sales_invoice_id,
             (case when d.multi then round(d.vat * abs(t.amount) / nullif(abs(d.amount), 0), 2) else d.vat end) as doc_vat, d.vendor as doc_vendor, d.attachment_name as doc_file, d.invoice_number as doc_inv,
             (case when d.multi then null else d.amount end) as doc_amount, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date
      from transactions t
      join bank_accounts b on b.account = t.account
      left join documents d on d.id = t.matched_doc_id
      where b.entity_id = ${entityId} and t.amount <> 0
      order by t.tx_date, t.id`,
    sql`
      select id, to_char(doc_date, 'YYYY-MM-DD') as doc_date, created_at, amount, vat, vendor, category, invoice_number, attachment_name, paid_by
      from documents
      where matched_tx_id is null and entity_id = ${entityId} and category is not null and coalesce(doc_kind, 'inkoop') = 'inkoop' and amount is not null`,
    sql`
      select i.id, i.number, i.status, to_char(i.invoice_date, 'YYYY-MM-DD') as invoice_date, c.name as customer_name,
             coalesce(json_agg(json_build_object('description', l.description, 'qty', l.qty, 'unit_price', l.unit_price, 'vat_rate', l.vat_rate)
                              order by l.id) filter (where l.id is not null), '[]') as lines
      from sales_invoices i left join customers c on c.id = i.customer_id left join sales_invoice_lines l on l.invoice_id = i.id
      where i.entity_id = ${entityId} group by i.id, c.name`,
    sql`
      select m.id, to_char(m.entry_date, 'YYYY-MM-DD') as entry_date, m.description, m.kind,
             coalesce(json_agg(json_build_object('account', l.account, 'debit', l.debit, 'credit', l.credit)) filter (where l.entry_id is not null), '[]') as lines
      from manual_entries m left join manual_lines l on l.entry_id = m.id
      where m.entity_id = ${entityId} group by m.id order by m.entry_date, m.id`,
  ]);
  return { banks, transactions, docs, salesInvoices: invs, manual };
}

// entityId = null -> alle administraties (samengevoegd). Geeft entries met entity-id erin.
export async function loadBooks(entityId, opts = {}) {
  const entities = await loadEntities();
  const ids = entityId ? [Number(entityId)] : entities.map((e) => Number(e.id));
  const banks = [];
  const entries = [];
  for (const id of ids) {
    const input = await loadInput(id);
    banks.push(...input.banks);
    for (const e of buildEntries(input, opts)) entries.push({ ...e, entity: id });
  }
  entries.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const withData = [...new Set(entries.map((e) => e.entity))];
  return { entities, banks, entries, entityIds: ids, dataEntityIds: withData };
}
