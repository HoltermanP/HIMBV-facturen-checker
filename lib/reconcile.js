// Bepaalt per regel uit een afschrift of die al in de database staat.
// "Dezelfde transactie" = zelfde datum én zelfde bedrag; de tekst telt niet mee, want
// ABN AMRO levert dezelfde boeking per export in wisselende omschrijvingsformaten.
// Komt een datum+bedrag vaker voor, dan wordt op aantal gepaard (2 in het bestand en
// 1 in de database -> 1 vervangen, 1 nieuw).
//
// incoming: rijen uit parseBankCsv ({ tx_date, amount, counterparty, description, fingerprint })
// existing: rijen uit de database ({ id, tx_date 'YYYY-MM-DD', amount, counterparty, description, fingerprint })
export function planImport(incoming, existing) {
  const keyOf = (r) => `${r.tx_date}|${Number(r.amount).toFixed(2)}`;

  const pools = new Map();
  for (const e of [...existing].sort((a, b) => Number(a.id) - Number(b.id))) {
    const k = keyOf(e);
    if (!pools.has(k)) pools.set(k, []);
    pools.get(k).push(e);
  }

  const used = new Set();
  const paired = new Array(incoming.length).fill(null);

  // Ronde 1: exact dezelfde regel (zelfde fingerprint) hoort bij elkaar.
  incoming.forEach((row, i) => {
    const hit = (pools.get(keyOf(row)) || []).find((e) => !used.has(e.id) && e.fingerprint === row.fingerprint);
    if (hit) { used.add(hit.id); paired[i] = hit; }
  });

  // Ronde 2: de rest paren op datum+bedrag, oudste bestaande regel eerst.
  incoming.forEach((row, i) => {
    if (paired[i]) return;
    const hit = (pools.get(keyOf(row)) || []).find((e) => !used.has(e.id));
    if (hit) { used.add(hit.id); paired[i] = hit; }
  });

  const plan = { unchanged: 0, replace: [], insert: [], surplus: [] };
  const same = (a, b) => (a || '') === (b || '');
  incoming.forEach((row, i) => {
    const e = paired[i];
    if (!e) plan.insert.push(row);
    else if (e.fingerprint === row.fingerprint && same(e.counterparty, row.counterparty) && same(e.description, row.description)) plan.unchanged++;
    else plan.replace.push({ id: e.id, row });
  });

  // Staat een datum+bedrag vaker in de database dan in het afschrift, dan is de rest
  // vermoedelijk dubbel. Niet automatisch verwijderen: alleen melden.
  const keysInFile = new Set(incoming.map(keyOf));
  for (const k of keysInFile) {
    for (const e of pools.get(k) || []) if (!used.has(e.id)) plan.surplus.push(e);
  }

  return plan;
}
