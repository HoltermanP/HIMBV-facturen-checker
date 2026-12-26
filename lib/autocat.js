// Automatisch indelen van nieuwe boekingen in W&V-rubrieken.
// 1) geleerde regels (category_rules, via applyCategoryRules)
// 2) gelijkenis met eerder ingedeelde boekingen van dezelfde tegenpartij (en richting)
// 3) AI-voorstel voor de rest (gemarkeerd als 'ai', zodat je het kunt controleren)
import { CATEGORIES, CATEGORY_BY_KEY } from './categories.js';
import { applyCategoryRules, uncategorizedForAuto, categorizedHistory, applyAutoCategories, getTransaction, openOrAiSameCounterparty, applyApproved, setCategory } from './db.js';

const MONTHS = /\b(jan(uari)?|feb(ruari)?|mrt|maart|apr(il)?|mei|jun[ie]?|jul[iy]?|aug(ustus)?|sep(t(ember)?)?|okt(ober)?|nov(ember)?|dec(ember)?)\b/g;

function tokens(s) {
  return new Set(
    String(s || '').toLowerCase().replace(/manag\w*\s*fee/g, 'managementfee').replace(MONTHS, ' ').replace(/[^a-z\s]/g, ' ')
      .split(/\s+/).filter((w) => w.length >= 3),
  );
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let i = 0;
  for (const w of a) if (b.has(w)) i++;
  return i / (a.size + b.size - i);
}
const keyOf = (r) => `${String(r.counterparty || '').trim().toLowerCase()}|${Number(r.amount) < 0 ? 'out' : 'in'}`;

// Duidelijke trefwoorden in de omschrijving (belastingen).
export function categoryFromKeywords(row) {
  const t = `${row.description || ''} ${row.counterparty || ''}`.toLowerCase();
  // Holding: loonheffing, btw-teruggaaf, managementfee, DGA-salaris en km-vergoeding staan in de omschrijving.
  if (/loonaan|loonheffing/.test(t)) return 'personeel';
  if (/teruggaaf.*\bob\b|\bob\.\s*[1-4]e\s*kwart/.test(t)) return 'btw';
  if (/managem\w*\s*fee/.test(t)) return 'managementvergoeding';
  if (/\bdga\s+sa\w+/.test(t)) return 'personeel';
  if (/\bkm\b|kilometerv|reiskosten/.test(t)) return 'auto_reis';
  if (/\bvpb\b|vennootschapsbelasting/.test(t) && !/spaar|sparen/.test(String(row.counterparty || '').toLowerCase())) return 'vpb';
  if (/\bspaarrekening\b|zakelijk flexibel sparen|\bsparen\b/.test(String(row.counterparty || '').toLowerCase())) return 'intern_spaar';
  if (/\bbtw\b|omzetbelasting|\bob[- ]aangifte/.test(t)) return 'btw';
  if ((row.amount == null || Number(row.amount) < 0) && /\bhotel\b|restaurant|bistro|brasserie|caf[eé]\b|brauhaus|cirfood|snackbar|patathuis|pizzeria|horeca|\bhutt\b/.test(String(row.counterparty || '').toLowerCase())) return 'horeca_hotel';
  return null;
}

// Kiest op basis van historie: eerst de meest gelijkende omschrijving, anders een eenduidige tegenpartij.
export function categoryFromHistory(row, history) {
  if (!row.counterparty) return null;
  const same = history.filter((h) => h.key === keyOf(row));
  if (!same.length) return null;
  const mine = tokens(row.description);
  let best = null;
  let bestSim = 0;
  for (const h of same) {
    const sim = jaccard(mine, h.tok);
    if (sim > bestSim) { bestSim = sim; best = h; }
  }
  if (best && bestSim >= 0.5) return best.category;
  const cats = new Set(same.map((h) => h.category));
  if (cats.size === 1 && same.length >= 2) return same[0].category; // eenduidig en bevestigd
  return null; // gemengd of maar één voorbeeld: liever de AI/gebruiker laten kiezen
}

async function aiSuggest(rows) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || !rows.length) return new Map();
  const list = CATEGORIES.map((c) => `${c.key} = ${c.label} (${c.type})`).join('\n');
  const system = [
    'Je deelt banktransacties van een Nederlandse BV (interim-management/adviesbureau) in W&V-rubrieken in.',
    'Kies per transactie precies één rubriek-sleutel uit deze lijst:',
    list,
    'Regels: positief bedrag = bijschrijving, negatief = afschrijving. Betalingen aan de Belastingdienst zijn "btw" (btw-aangifte, omzetbelasting), "vpb" (vennootschapsbelasting, vpb) of "personeel" (loonaangifte, loonheffing).',
    'Overboekingen tussen eigen BV\'s/holding of naar de eigenaar zijn "intern", "prive" of "financiering", géén kosten of omzet, tenzij het duidelijk een factuur/managementfee is.',
    'Bij echte twijfel: de rubriek die het meest waarschijnlijk is; verzin geen details.',
    'Antwoord uitsluitend met JSON: {"items":[{"id":number,"category":"sleutel"}]}',
  ].join('\n');
  const user = JSON.stringify(rows.map((r) => ({
    id: Number(r.id), bedrag: Number(r.amount), tegenpartij: r.counterparty, omschrijving: String(r.description || '').slice(0, 160),
  })));
  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini', temperature: 0, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    });
    if (!res.ok) return new Map();
    const raw = (await res.json()).choices?.[0]?.message?.content;
    const items = JSON.parse(raw || '{}').items || [];
    return new Map(items.filter((i) => CATEGORY_BY_KEY[i.category]).map((i) => [Number(i.id), i.category]));
  } catch {
    return new Map(); // zacht falen: boekingen blijven dan gewoon 'niet ingedeeld'
  }
}

// Geeft { rules, history, ai, left } terug (aantallen).
export async function autoCategorize({ useAi = true, limit = 300 } = {}) {
  await applyCategoryRules();
  const open = await uncategorizedForAuto(limit);
  if (!open.length) return { history: 0, ai: 0, left: 0 };

  const history = (await categorizedHistory()).map((h) => ({ key: keyOf(h), category: h.category, tok: tokens(h.description) }));

  const hIds = [], hCats = [], rest = [];
  for (const row of open) {
    const c = categoryFromKeywords(row) || categoryFromHistory(row, history);
    if (c) { hIds.push(Number(row.id)); hCats.push(c); } else rest.push(row);
  }
  const h = await applyAutoCategories(hIds, hCats, 'rule');

  let ai = 0;
  if (useAi && rest.length) {
    // In blokken van 80 (tegelijk), zodat een groot afschrift in één keer wordt ingedeeld
    // in plaats van alleen de nieuwste 80 boekingen.
    const chunks = [];
    for (let i = 0; i < rest.length && chunks.length < 4; i += 80) chunks.push(rest.slice(i, i + 80));
    for (const sug of await Promise.all(chunks.map(aiSuggest))) {
      ai += await applyAutoCategories([...sug.keys()], [...sug.values()], 'ai');
    }
  }
  return { history: h, ai, left: open.length - h - ai };
}

// Een (AI-)voorstel goedkeuren: de boeking wordt definitief ('manual') en gelijksoortige boekingen
// van dezelfde tegenpartij en richting volgen. Gelijksoortig = vergelijkbare omschrijving, of een
// ander AI-voorstel met dezelfde rubriek (dat is dan bevestigd). Handmatige indelingen blijven staan.
export async function approveSuggestion(id) {
  const t = await getTransaction(id);
  if (!t || !t.category) return 0;
  await setCategory(id, t.category, false); // markeert als 'manual'
  if (!t.counterparty) return 0;
  const mine = tokens(t.description);
  const others = await openOrAiSameCounterparty(t.counterparty, Number(t.amount) < 0, id);
  const ids = [], cats = [];
  for (const o of others) {
    const same = o.category === t.category;
    if (same || jaccard(mine, tokens(o.description)) >= 0.5) { ids.push(Number(o.id)); cats.push(t.category); }
  }
  return await applyApproved(ids, cats);
}
