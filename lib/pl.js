// Winst- en verliesrekening op kasstelsel (bankdatum), bedragen exclusief btw.
// Btw per boeking: echte btw van de gekoppelde bon; 'geen bon nodig' of een rubriek zonder btw = 0;
// anders een 21%-schatting (21/121), zoals de btw-weergave ook doet.
import { CATEGORIES, CATEGORY_BY_KEY } from './categories.js';

const r2 = (n) => Math.round(n * 100) / 100;
const zero = () => [0, 0, 0, 0];
export const IN_SUFFIX = ':in'; // opbrengst-kant van een 'both'-rubriek

export function netOf(row) {
  const amt = Number(row.amount);
  const cat = CATEGORY_BY_KEY[row.category];
  let vat;
  let estimated = false;
  if (cat?.noDeduct) vat = 0; // btw niet aftrekbaar (horeca): hele bedrag is kosten
  else if (row.matched_doc_id && row.doc_vat != null) vat = Math.abs(Number(row.doc_vat));
  else if (row.receipt_status === 'none_needed' || cat?.noVat) vat = 0;
  else { vat = (Math.abs(amt) * 21) / 121; estimated = true; }
  vat = r2(vat);
  const net = r2(Math.abs(amt) - vat);
  return { net: amt < 0 ? -net : net, vat, estimated }; // net heeft het teken van het bankbedrag
}

// rows: transacties van één jaar (tx_date 'YYYY-MM-DD'). Geeft per rubriek 4 kwartalen + totaal.
export function buildPL(rows) {
  const acc = new Map(CATEGORIES.map((c) => [c.key, zero()]));
  for (const c of CATEGORIES) if (c.both) acc.set(c.key + IN_SUFFIX, zero());
  const uncategorized = { count: 0, q: zero() };
  let estimatedRows = 0;

  for (const row of rows) {
    const q = Math.ceil(Number(String(row.tx_date).slice(5, 7)) / 3) - 1;
    const { net, estimated } = netOf(row);
    if (estimated && row.category && CATEGORY_BY_KEY[row.category]?.type !== 'excluded') estimatedRows++;
    const accKey = CATEGORY_BY_KEY[row.category]?.both && Number(row.amount) > 0 ? row.category + IN_SUFFIX : row.category;
    if (!row.category || !acc.has(accKey)) {
      uncategorized.count++;
      uncategorized.q[q] = r2(uncategorized.q[q] + net);
    } else {
      acc.get(accKey)[q] = r2(acc.get(accKey)[q] + net);
    }
  }

  const sum = (a) => r2(a.reduce((s, v) => s + v, 0));
  const line = (c) => {
    const signed = acc.get(c.key); // bankteken: opbrengst +, kosten -
    const q = c.type === 'cost' ? signed.map((v) => r2(-v)) : signed.slice(); // kosten als positief getal tonen
    return { key: c.key, label: c.label, type: c.type, q, total: sum(q) };
  };
  const lines = CATEGORIES.map(line);
  // 'both'-rubrieken: ontvangen deel als aparte opbrengstregel.
  for (const c of CATEGORIES.filter((x) => x.both)) {
    const q = acc.get(c.key + IN_SUFFIX).slice();
    lines.push({ key: c.key + IN_SUFFIX, label: `${c.label} (ontvangen)`, type: 'revenue', q, total: sum(q) });
  }
  const of = (t) => lines.filter((l) => l.type === t);
  const col = (ls, i) => r2(ls.reduce((s, l) => s + l.q[i], 0));
  const totals = (ls) => { const q = [0, 1, 2, 3].map((i) => col(ls, i)); return { q, total: sum(q) }; };

  const revenue = totals(of('revenue'));
  const cost = totals(of('cost'));
  const result = { q: revenue.q.map((v, i) => r2(v - cost.q[i])), total: r2(revenue.total - cost.total) };

  return {
    revenue: { lines: of('revenue').filter((l) => l.total !== 0 || true), ...revenue },
    cost: { lines: of('cost'), ...cost },
    result,
    excluded: { lines: of('excluded').filter((l) => l.total !== 0), ...totals(of('excluded')) },
    uncategorized: { count: uncategorized.count, q: uncategorized.q, total: sum(uncategorized.q) },
    estimatedRows,
  };
}
