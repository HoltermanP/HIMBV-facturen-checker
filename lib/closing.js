// Afsluiting per kwartaal/jaar: controles, reserveringsadvies (btw + vpb) en afgesloten perioden.
import { sql } from './db.js';
import { flatten, saldoMap } from './gl.js';

const r2 = (n) => Math.round(n * 100) / 100;

export async function closingOverview(entityId, year, books, entries, asOf) {
  const lines = flatten(entries);
  const m = saldoMap(lines, null, asOf);
  const liab = (code) => r2((m.get(code)?.c || 0) - (m.get(code)?.d || 0));
  const asset = (code) => r2((m.get(code)?.d || 0) - (m.get(code)?.c || 0));

  const [open, ai, docsOpen, unpaidSales, closings] = await Promise.all([
    sql`select count(*)::int as n from transactions t join bank_accounts b on b.account = t.account
        where b.entity_id = ${entityId} and t.amount <> 0 and t.category is null and extract(year from t.tx_date) = ${year}`,
    sql`select count(*)::int as n from transactions t join bank_accounts b on b.account = t.account
        where b.entity_id = ${entityId} and t.category_source = 'ai' and extract(year from t.tx_date) = ${year}`,
    sql`select count(*)::int as n from documents where matched_tx_id is null and coalesce(doc_kind, 'inkoop') = 'inkoop'
        and (entity_id = ${entityId} or entity_id is null) and category is null and amount is not null and extract(year from coalesce(doc_date, created_at)) = ${year}`,
    sql`select i.id, i.number, i.due_date from sales_invoices i
        where i.entity_id = ${entityId} and i.status <> 'concept' and not exists (select 1 from transactions t where t.sales_invoice_id = i.id)
          and i.due_date < ${asOf}`,
    sql`select period from closings where entity_id = ${entityId} order by period`,
  ]);

  // Reserveringen: af te dragen btw (afgesloten kwartalen + lopend kwartaal) en vpb tegenover het saldo op spaarrekeningen.
  const q = Math.ceil(Number(asOf.slice(5, 7)) / 3);
  const qStart = `${asOf.slice(0, 4)}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
  const cur = saldoMap(lines.filter((l) => l.src !== 'btwsettle'), qStart, asOf);
  const quarterToDate = r2(((cur.get('2100')?.c || 0) - (cur.get('2100')?.d || 0)) - ((cur.get('2110')?.d || 0) - (cur.get('2110')?.c || 0)));
  const btwOpen = liab('2120');
  const vpbReserve = liab('2300');
  const spaarBanks = books.banks.filter((b) => b.kind === 'spaar' && String(b.entity_id) === String(entityId));
  // Saldo spaarrekening(en) plus overboekingen die nog niet in een spaarafschrift staan (rekening 'onderweg').
  const spaarSaldo = r2(spaarBanks.reduce((s, b) => s + asset(`B:${b.account}`), 0) + asset('1090'));
  const needed = r2(Math.max(btwOpen, 0) + Math.max(quarterToDate, 0) + Math.max(vpbReserve, 0));

  const suspense = asset('9999');
  const checks = [
    { key: 'uncat', label: 'Alle bankboekingen ingedeeld', ok: open[0].n === 0, detail: open[0].n ? `${open[0].n} boekingen zonder rubriek` : null, link: '/wv' },
    { key: 'ai', label: 'AI-voorstellen gecontroleerd', ok: ai[0].n === 0, detail: ai[0].n ? `${ai[0].n} voorstellen te controleren` : null, link: '/wv' },
    { key: 'suspense', label: 'Rekening "Nog te rubriceren" is nul', ok: Math.abs(suspense) < 0.01, detail: Math.abs(suspense) >= 0.01 ? `saldo € ${suspense.toFixed(2)}` : null, link: '/wv' },
    { key: 'docs', label: 'Inkoopfacturen toegewezen en geboekt', ok: docsOpen[0].n === 0, detail: docsOpen[0].n ? `${docsOpen[0].n} facturen zonder rubriek/administratie` : null, link: '/inkoop' },
    { key: 'sales', label: 'Geen verlopen openstaande verkoopfacturen', ok: unpaidSales.length === 0, detail: unpaidSales.length ? `${unpaidSales.length} verlopen: ${unpaidSales.map((i) => i.number).join(', ')}` : null, link: '/verkoop' },
    { key: 'btw', label: 'Btw van afgesloten kwartalen betaald (rekening-courant Belastingdienst nul)', ok: Math.abs(btwOpen) < 1, detail: Math.abs(btwOpen) >= 1 ? `openstaand € ${btwOpen.toFixed(2)}` : null, link: null },
  ];

  return {
    period: String(year), closedPeriods: closings.map((c) => c.period), checks,
    reserve: { btwOpen, quarterToDate, vpbReserve, needed, spaarSaldo, gap: r2(spaarSaldo - needed), hasSpaar: spaarBanks.length > 0 },
  };
}
