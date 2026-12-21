// Verwachte boekingen (nog niet in het bankafschrift): facturen die nog binnenkomen, voorschotten die
// nog worden afgeboekt. Ze tellen mee in de vpb- en btw-prognose zolang hun datum NA de laatste
// bekende bankboeking ligt; daarna staat de echte boeking in het afschrift en vervalt de verwachting.
import { CATEGORY_BY_KEY } from './categories.js';

const r2 = (n) => Math.round(n * 100) / 100;

// vat_mode: 'excl' (bedrag is excl. btw) | 'incl' (bedrag is incl. btw) | 'none' (geen btw)
export function computeExpected(i) {
  const amount = Number(i.amount);
  const rate = Number(i.vat_rate || 0) / 100;
  let net, vat;
  if (i.vat_mode === 'none' || !rate) { net = amount; vat = 0; }
  else if (i.vat_mode === 'incl') { vat = r2((amount * rate) / (1 + rate)); net = r2(amount - vat); }
  else { net = amount; vat = r2(amount * rate); }
  const sign = i.direction === 'in' ? 1 : -1;
  const cat = CATEGORY_BY_KEY[i.category];
  return {
    id: Number(i.id),
    exp_date: String(i.exp_date).slice(0, 10),
    label: i.label,
    direction: i.direction,
    category: i.category,
    account: i.account || null,
    entity_id: i.entity_id ? Number(i.entity_id) : null,
    vat_mode: i.vat_mode, vat_rate: Number(i.vat_rate || 0),
    amount,
    net: r2(net), vat: r2(vat), gross: r2(net + vat),
    // effect op het resultaat (rubrieken buiten het resultaat tellen niet mee)
    pl: cat && cat.type !== 'excluded' ? r2(sign * net) : 0,
  };
}
