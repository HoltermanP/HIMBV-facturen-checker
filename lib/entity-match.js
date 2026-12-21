// Koppelt de afnemer op een factuur aan een administratie (naam of alias; de langste treffer wint,
// zodat "Holterman Interim Management Investeringen" niet als "Holterman Interim Management" telt).
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(b v|bv)\b/g, '').replace(/\s+/g, ' ').trim();

export function detectEntity(customer, entities) {
  const c = norm(customer);
  if (!c) return null;
  let best = null;
  let bestLen = 0;
  for (const e of entities) {
    const names = [e.name, ...String(e.aliases || '').split(',')].map(norm).filter((n) => n.length >= 4);
    for (const n of names) {
      if ((c.includes(n) || n.includes(c)) && n.length > bestLen) { best = e.id; bestLen = n.length; }
    }
  }
  return best ? Number(best) : null;
}
