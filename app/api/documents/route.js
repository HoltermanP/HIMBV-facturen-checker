// Overzicht van verwerkte/verstuurde documenten. Bearer-auth op INTAKE_SECRET.
import { createHash } from 'node:crypto';
import { sentDocuments, getArchiveFile, docsWithoutFile, attachFile, findDocByHash } from '../../../lib/db.js';
import { normalizeContentType } from '../../../lib/process.js';
import { extractFields } from '../../../lib/ocr.js';

export const maxDuration = 60;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

export async function GET(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || (token !== process.env.INTAKE_SECRET && token !== process.env.CRON_SECRET)) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
  }
  // ?id=123 -> het bestand zelf (pdf/afbeelding), om in de browser te bekijken.
  const id = Number(new URL(req.url).searchParams.get('id'));
  if (id) {
    const f = await getArchiveFile(id);
    if (!f) return new Response(JSON.stringify({ error: 'geen bestand' }), { status: 404, headers: { 'content-type': 'application/json' } });
    return new Response(Buffer.from(f.b64, 'base64'), { headers: { 'content-type': f.file_type || 'application/pdf', 'content-disposition': 'inline', 'cache-control': 'private, no-store' } });
  }
  const documents = await sentDocuments();
  return new Response(JSON.stringify({ documents }), { headers: { 'content-type': 'application/json' } });
}

// POST (multipart, veld "file", optioneel "id"): bestand(en) alsnog aan bestaande documenten zonder bestand hangen.
// Koppeling: opgegeven id, anders exact dezelfde bestandsnaam, anders via OCR op bedrag + factuurdatum (alleen als dat eenduidig is).
// Er wordt niets nieuw geboekt en niets naar Basecone gestuurd.
export async function POST(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
  if (!token || (token !== process.env.INTAKE_SECRET && token !== process.env.CRON_SECRET)) return j({ error: 'unauthorized' }, 401);
  let form;
  try { form = await req.formData(); } catch { return j({ error: 'verwacht multipart/form-data' }, 400); }
  const files = form.getAll('file').filter((f) => typeof f === 'object' && 'arrayBuffer' in f);
  if (!files.length) return j({ error: 'geen bestanden in veld "file"' }, 400);
  const forcedId = Number(form.get('id')) || null;
  const open = await docsWithoutFile();
  const used = new Set();
  const norm = (s) => String(s || '').trim().toLowerCase();
  const results = [];
  for (const file of files) {
    const filename = file.name || 'upload';
    try {
      const buf = Buffer.from(await file.arrayBuffer());
      const base64 = buf.toString('base64');
      const ct = normalizeContentType(file.type, filename);
      const hash = createHash('sha256').update(buf).digest('hex');
      let target = forcedId ? open.find((d) => Number(d.id) === forcedId) : null;
      let how = 'id';
      if (!target && !forcedId) {
        const byName = open.filter((d) => !used.has(d.id) && norm(d.attachment_name) === norm(filename));
        if (byName.length >= 1) { target = byName[0]; how = 'bestandsnaam'; }
      }
      if (!target && !forcedId) {
        if (await findDocByHash(hash)) { results.push({ filename, status: 'skipped', reason: 'dit bestand hangt al aan een document' }); continue; }
        const f = await extractFields(`data:${ct};base64,${base64}`, filename, filename);
        const cand = open.filter((d) => !used.has(d.id) && f.amount != null && d.amount != null && Math.abs(Number(d.amount)) === Math.abs(Number(f.amount)) && d.doc_date && d.doc_date === f.doc_date);
        if (cand.length === 1) { target = cand[0]; how = 'bedrag en datum'; }
        else { results.push({ filename, status: 'nomatch', reason: cand.length ? 'meerdere documenten met dit bedrag en deze datum' : `geen document zonder bestand gevonden (${f.vendor || '?'}, ${f.amount ?? '?'}, ${f.doc_date || '?'})` }); continue; }
      }
      if (!target) { results.push({ filename, status: 'nomatch', reason: 'document heeft al een bestand of bestaat niet' }); continue; }
      const ok = await attachFile(Number(target.id), base64, ct, hash);
      used.add(target.id);
      results.push({ filename, status: ok ? 'attached' : 'skipped', id: Number(target.id), how, vendor: target.vendor });
    } catch (err) {
      results.push({ filename, status: 'error', error: String(err.message || err) });
    }
  }
  return j({ status: 'ok', attached: results.filter((r) => r.status === 'attached').length, results });
}
