// Inkoopfacturen: overzicht en toewijzing aan administratie + rubriek. Bearer-auth (INTAKE_SECRET of CRON_SECRET).
import { inkoopDocuments, assignDocument, setPaidBy, syncVendorRules, entities, getArchiveFile, updateDocFields, vendorRule, entitiesForMatch, classifyByRules } from '../../../lib/db.js';
import { extractFields } from '../../../lib/ocr.js';
import { detectEntity } from '../../../lib/entity-match.js';
import { runMatching } from '../../../lib/match.js';
import { CATEGORIES, CATEGORY_BY_KEY } from '../../../lib/categories.js';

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

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const year = Number(new URL(req.url).searchParams.get('year')) || new Date().getFullYear();
  await syncVendorRules();
  const [docs, ents] = await Promise.all([inkoopDocuments(year), entities()]);
  const rows = docs.map((d) => {
    const matched = !!d.matched_tx_id;
    const status = d.doc_kind === 'overig' ? 'niet-boeken' : matched ? 'bank' : d.category && d.entity_id ? 'crediteur' : 'te-boeken';
    return { ...d, id: Number(d.id), matched, status, effective_entity: matched ? d.tx_entity : d.entity_id, effective_category: matched ? d.tx_category : d.category };
  });
  return json({ year, entities: ents, categories: CATEGORIES.filter((c) => c.type !== 'excluded' || c.key === 'investering'), documents: rows });
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'verwacht JSON' }, 400); }
  const id = Number(b.id);
  if (!Number.isInteger(id)) return json({ error: 'geef id' }, 400);
  // Opnieuw lezen: OCR nogmaals op het bewaarde bestand (bij binnenkomst mislukt). Er gaat niets naar Basecone.
  if (b.action === 'reread') {
    const file = await getArchiveFile(id);
    if (!file) return json({ error: 'geen bestand bij dit document' }, 404);
    const f = await extractFields(`data:${file.file_type || 'application/pdf'};base64,${file.b64}`, b.name || null, b.name || 'document.pdf');
    if (f.amount == null && !f.vendor && !f.doc_date) return json({ error: 'het document kon weer niet gelezen worden; probeer het later opnieuw' }, 502);
    let entity_id = null, category = null;
    try {
      entity_id = detectEntity(f.customer, await entitiesForMatch());
      const rule = await vendorRule(f.vendor);
      if (rule) { category = rule.category; entity_id = entity_id || rule.entity_id || null; }
    } catch { /* toewijzing is optioneel */ }
    await updateDocFields(id, f, entity_id, category);
    try { await runMatching(); await classifyByRules(); } catch { /* koppelen mag het lezen niet laten falen */ }
    return json({ status: 'ok', fields: f });
  }
  if (b.paid_by !== undefined && b.category === undefined) return json({ status: 'ok', updated: await setPaidBy(id, b.paid_by) });
  if (b.category && !CATEGORY_BY_KEY[b.category]) return json({ error: 'onbekende rubriek' }, 400);
  const more = await assignDocument(id, { entity_id: b.entity_id ? Number(b.entity_id) : null, category: b.category || null, doc_kind: b.doc_kind, remember: b.remember !== false });
  return json({ status: 'ok', more });
}
