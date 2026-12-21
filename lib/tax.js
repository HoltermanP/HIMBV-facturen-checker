// Prognose vennootschapsbelasting (vpb) en btw per kwartaal, op basis van de bankboekingen.
// Indicatief: geen fiscale correcties (niet-aftrekbare kosten, verliesverrekening, innovatiebox, enz.).
import { CATEGORY_BY_KEY } from './categories.js';
import { netOf } from './pl.js';

const r2 = (n) => Math.round(n * 100) / 100;
const DAY = 86400000;
const utc = (y, m, d) => Date.UTC(y, m, d);
const isoToMs = (iso) => utc(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));

export const VPB_LOW = 0.19;
export const VPB_HIGH = 0.258;
export const VPB_THRESHOLD = 200000;

export function vpbOn(profit) {
  if (profit <= 0) return 0;
  return r2(Math.min(profit, VPB_THRESHOLD) * VPB_LOW + Math.max(0, profit - VPB_THRESHOLD) * VPB_HIGH);
}

// cutoff = laatste datum waarvoor boekingen bekend zijn ('YYYY-MM-DD').
// expected: openstaande verwachte boekingen (zie lib/expected.js), al gefilterd op rekening en datum > cutoff.
// Methode: opbrengsten = gerealiseerd + verwachte opbrengsten (niet doorgetrokken, want die zijn lumpy en
// worden expliciet ingevoerd); kosten = gerealiseerd doorgetrokken naar 12 maanden + verwachte kosten.
export function vpbForecast({ year, cutoff, resultYtd, revenueYtd, costYtd, rows, expected = [] }) {
  const start = utc(year, 0, 1);
  const end = utc(year + 1, 0, 1);
  const days = (end - start) / DAY;
  const elapsed = Math.min(days, Math.max(1, Math.floor((isoToMs(cutoff) - start) / DAY) + 1));
  const factor = days / elapsed;
  const expPl = r2(expected.reduce((a, e) => a + e.pl, 0));
  const profitYear = r2(revenueYtd + expected.filter((e) => e.pl > 0).reduce((a, e) => a + e.pl, 0)
    - (costYtd * factor - expected.filter((e) => e.pl < 0).reduce((a, e) => a + e.pl, 0)));

  const isPay = (r) => r.category === 'vpb' && Number(r.amount) < 0;
  const toBD = (r) => /belastingdienst/i.test(r.counterparty || '');
  const mentionsYear = (r) => new RegExp(`\\b${year}\\b|voorschot`, 'i').test(r.description || '');
  const vpbRows = rows.filter(isPay);
  const voorschot = vpbRows.filter((r) => toBD(r) && mentionsYear(r));
  const overig = vpbRows.filter((r) => toBD(r) && !mentionsYear(r));
  const reserv = vpbRows.filter((r) => !toBD(r));
  const sum = (a) => r2(a.reduce((s, r) => s + Math.abs(Number(r.amount)), 0));
  const view = (a) => a.map((r) => ({ id: Number(r.id), tx_date: r.tx_date, amount: Number(r.amount), description: r.description }));

  const vpbYtd = vpbOn(resultYtd);
  const vpbYear = vpbOn(profitYear);
  const paid = sum(voorschot);
  const expVoorschot = expected.filter((e) => e.category === 'vpb' && e.direction === 'out');
  const expVoorschotAmt = r2(expVoorschot.reduce((a, e) => a + e.gross, 0));
  return {
    cutoff, daysElapsed: elapsed, daysInYear: days, factor: r2(factor * 1000) / 1000,
    resultYtd: r2(resultYtd), profitYear, vpbYtd, vpbYear,
    low: r2(Math.min(Math.max(profitYear, 0), VPB_THRESHOLD)), high: r2(Math.max(0, profitYear - VPB_THRESHOLD)),
    revenueYtd: r2(revenueYtd), costYtd: r2(costYtd), costYear: r2(costYtd * factor), expectedPl: expPl,
    voorschotPaid: paid, voorschot: view(voorschot),
    voorschotExpected: expVoorschotAmt, voorschotTotal: r2(paid + expVoorschotAmt),
    overigPaid: sum(overig), overig: view(overig),
    reservedPaid: sum(reserv), reserved: view(reserv),
    difference: r2(vpbYear - paid - expVoorschotAmt), // > 0: nog bij te betalen; < 0: terug te ontvangen
  };
}

// Kwartaal van een btw-betaling: uit de omschrijving, anders uit de datum (betaling volgt op het kwartaal).
export function paymentQuarter(r, year) {
  const d = r.description || '';
  let m;
  if ((m = d.match(/\bq([1-4])\b/i))) return { q: +m[1], year };
  if ((m = d.match(/([1-4])e\s*kwart/i))) return { q: +m[1], year: year - (r.tx_date.slice(0, 4) > String(year - 1) && +m[1] === 4 ? 1 : 0) };
  if ((m = d.match(/t\.?\s*\/?m\.?\s*(maart|juni|september|december)/i))) return { q: { maart: 1, juni: 2, september: 3, december: 4 }[m[1].toLowerCase()], year };
  const mo = +r.tx_date.slice(5, 7);
  const q = mo <= 3 ? 4 : mo <= 6 ? 1 : mo <= 9 ? 2 : 3;
  return { q, year: mo <= 3 ? +r.tx_date.slice(0, 4) - 1 : +r.tx_date.slice(0, 4) };
}

// actual: optioneel per kwartaal { output, input } uit het grootboek (factuurdatum, zoals de aangifte);
// zonder actual wordt op bankdatum gerekend.
export function btwForecast({ year, cutoff, rows, expected = [], actual = null }) {
  const out = [0, 0, 0, 0];
  const inp = [0, 0, 0, 0];
  let skipped = 0;
  for (const r of rows) {
    const cat = CATEGORY_BY_KEY[r.category];
    if (!cat) { skipped++; continue; }
    const q = Math.ceil(+r.tx_date.slice(5, 7) / 3) - 1;
    const { vat } = netOf(r);
    if (Number(r.amount) > 0) out[q] += vat; else inp[q] += vat;
  }

  if (actual) for (let q = 0; q < 4; q++) { out[q] = actual[q].output; inp[q] = actual[q].input; }

  const cut = isoToMs(cutoff);
  const quarters = [0, 1, 2, 3].map((q) => {
    const qs = utc(year, q * 3, 1);
    const qe = utc(year, q * 3 + 3, 1);
    const qDays = (qe - qs) / DAY;
    let status, o = out[q], i = inp[q];
    if (cut >= qe - DAY) status = 'actueel';
    else if (cut >= qs) {
      status = 'lopend';
      // Alleen de voorbelasting (kosten) wordt doorgetrokken; omzet-btw komt uit gerealiseerde + verwachte facturen.
      i *= qDays / (Math.floor((cut - qs) / DAY) + 1);
    } else status = 'prognose';
    return { q: q + 1, status, output: r2(o), input: r2(i) };
  });

  // Verwachte boekingen erbij (btw van de verwachte factuur/kosten).
  for (const e of expected) {
    const q = Math.ceil(+e.exp_date.slice(5, 7) / 3) - 1;
    if (e.direction === 'in') quarters[q].output = r2(quarters[q].output + e.vat);
    else quarters[q].input = r2(quarters[q].input + e.vat);
    quarters[q].expected = r2((quarters[q].expected || 0) + (e.direction === 'in' ? e.vat : -e.vat));
  }

  // Komende kwartalen: gemiddelde van de kwartalen met data (actueel of geëxtrapoleerd).
  const known = quarters.filter((x) => x.status !== 'prognose');
  if (known.length) {
    const avgO = known.reduce((s, x) => s + x.output, 0) / known.length;
    const avgI = known.reduce((s, x) => s + x.input, 0) / known.length;
    for (const x of quarters) if (x.status === 'prognose') { x.output = r2(avgO); x.input = r2(avgI); }
  }

  const pay = rows.filter((r) => r.category === 'btw' && Number(r.amount) !== 0).map((r) => ({ r, ...paymentQuarter(r, year) }));
  for (const x of quarters) {
    x.balance = r2(x.output - x.input); // > 0: af te dragen
    const mine = pay.filter((p) => p.year === year && p.q === x.q);
    x.paid = r2(mine.reduce((s, p) => s - Number(p.r.amount), 0)); // betaald (+) of terugontvangen (-)
    x.open = r2(x.balance - x.paid);
  }
  const prevQ4 = pay.filter((p) => p.year === year - 1 && p.q === 4);
  const total = (k) => r2(quarters.reduce((s, x) => s + x[k], 0));
  return {
    quarters,
    totals: { output: total('output'), input: total('input'), balance: total('balance'), paid: total('paid') },
    basis: actual ? 'factuur' : 'bank',
    prevYearQ4Paid: r2(prevQ4.reduce((s, p) => s - Number(p.r.amount), 0)),
    uncategorized: skipped,
  };
}
