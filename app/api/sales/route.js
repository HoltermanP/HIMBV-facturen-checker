// Verkoop: klanten, facturen, versturen en koppelen met de bank. Bearer-auth (INTAKE_SECRET of CRON_SECRET).
import { listCustomers, addCustomer, listInvoices, getInvoice, createInvoice, matchSalesInvoices, totals } from '../../../lib/sales.js';
import { sendInvoiceMail } from '../../../lib/mail.js';
import { sql, entities } from '../../../lib/db.js';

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
const eur = (n) => Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const sp = new URL(req.url).searchParams;
  if (sp.get('invoice')) {
    const inv = await getInvoice(Number(sp.get('invoice')));
    return inv ? json({ invoice: inv }) : json({ error: 'niet gevonden' }, 404);
  }
  const ents = await entities();
  const entity = Number(sp.get('entity')) || Number(ents.find((e) => e.kind === 'werkmaatschappij')?.id || ents[0]?.id);
  await matchSalesInvoices();
  const [customers, invoices] = await Promise.all([listCustomers(entity), listInvoices(entity)]);
  const today = new Date().toISOString().slice(0, 10);
  const rows = invoices.map((i) => ({
    ...i,
    open: i.status !== 'concept' && !i.paid_tx,
    overdue: i.status !== 'concept' && !i.paid_tx && i.due_date < today,
    daysOverdue: i.due_date < today ? Math.floor((Date.parse(today) - Date.parse(i.due_date)) / 86400000) : 0,
  }));
  return json({ entity, entities: ents, customers, invoices: rows,
    debiteuren: Math.round(rows.filter((i) => i.open).reduce((s, i) => s + i.totals.gross, 0) * 100) / 100 });
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'verwacht JSON' }, 400); }

  if (b.action === 'customer_add') {
    if (!Number(b.entity_id) || !b.name) return json({ error: 'geef administratie en naam' }, 400);
    return json({ status: 'ok', id: Number(await addCustomer({ ...b, entity_id: Number(b.entity_id), payment_days: Number(b.payment_days) || 30 })) });
  }
  if (b.action === 'invoice_create') {
    const lines = (b.lines || []).filter((l) => l.description && Number(l.unit_price));
    if (!Number(b.entity_id) || !Number(b.customer_id) || !/^\d{4}-\d{2}-\d{2}$/.test(b.invoice_date || '') || !lines.length) return json({ error: 'geef administratie, klant, datum en minstens één regel' }, 400);
    const cust = (await sql`select payment_days from customers where id = ${Number(b.customer_id)}`)[0];
    const r = await createInvoice({ entity_id: Number(b.entity_id), customer_id: Number(b.customer_id), invoice_date: b.invoice_date, notes: b.notes,
      payment_days: Number(b.payment_days) || cust?.payment_days || 30, lines });
    return json({ status: 'ok', ...r });
  }
  if (b.action === 'invoice_finalize' || b.action === 'invoice_send') {
    const inv = await getInvoice(Number(b.id));
    if (!inv) return json({ error: 'niet gevonden' }, 404);
    let mailed = false;
    if (b.action === 'invoice_send') {
      if (!inv.customer_email) return json({ error: 'Deze klant heeft geen e-mailadres' }, 400);
      const t = inv.totals;
      const rowsHtml = inv.lines.map((l) => `<tr><td>${esc(l.description)}</td><td align="right">${Number(l.qty)}</td><td align="right">€ ${eur(l.unit_price)}</td><td align="right">${Number(l.vat_rate)}%</td></tr>`).join('');
      const html = `<p>Beste ${esc(inv.customer_name)},</p><p>Hierbij factuur <b>${esc(inv.number)}</b> van ${esc(inv.entity.name)} (factuurdatum ${esc(inv.invoice_date)}).</p>
        <table cellpadding="6" style="border-collapse:collapse" border="1"><tr><th align="left">Omschrijving</th><th>Aantal</th><th>Prijs</th><th>Btw</th></tr>${rowsHtml}</table>
        <p>Totaal excl. btw: € ${eur(t.net)}<br>Btw: € ${eur(t.vat)}<br><b>Totaal te betalen: € ${eur(t.gross)}</b></p>
        <p>Graag betalen vóór ${esc(inv.due_date)}${inv.iban ? ` op ${esc(inv.iban)}` : ''} onder vermelding van ${esc(inv.number)}.</p><p>Met vriendelijke groet,<br>${esc(inv.entity.name)}</p>`;
      await sendInvoiceMail({ to: inv.customer_email, subject: `Factuur ${inv.number} – ${inv.entity.name}`, html });
      mailed = true;
    }
    await sql`update sales_invoices set status = 'verstuurd', sent_at = case when ${mailed} then now() else sent_at end where id = ${Number(b.id)}`;
    await matchSalesInvoices();
    return json({ status: 'ok', mailed });
  }
  if (b.action === 'invoice_delete') {
    const r = await sql`delete from sales_invoices where id = ${Number(b.id)} and status = 'concept' returning id`;
    return r.length ? json({ status: 'ok' }) : json({ error: 'Alleen conceptfacturen kunnen worden verwijderd' }, 409);
  }
  if (b.action === 'match') return json({ status: 'ok', matched: await matchSalesInvoices() });
  return json({ error: 'onbekende action' }, 400);
}
