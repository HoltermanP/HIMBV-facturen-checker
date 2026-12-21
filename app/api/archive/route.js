// Archief-uitwisseling met het lokale sync-script (schrijft naar de iCloud-map).
//   GET  /api/archive          -> { items: [{ id, name, size }] } nog niet gearchiveerd
//   GET  /api/archive?id=N     -> het bestand zelf (binair)
//   POST /api/archive {id}     -> markeert als gearchiveerd (na het wegschrijven)
// Bearer-auth op INTAKE_SECRET of CRON_SECRET.
import { pendingArchive, getArchiveFile, markArchived } from '../../../lib/db.js';
import { archiveName } from '../../../lib/archive.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

function authorized(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return false;
  return token === process.env.INTAKE_SECRET || token === process.env.CRON_SECRET;
}

export async function GET(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);

  const id = new URL(req.url).searchParams.get('id');
  if (id) {
    const f = await getArchiveFile(Number(id));
    if (!f) return json({ error: 'niet gevonden' }, 404);
    const buf = Buffer.from(f.b64, 'base64');
    // Stream i.p.v. één blok: Vercel beperkt gewone responses tot 4,5 MB.
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < buf.length; i += 256 * 1024) c.enqueue(buf.subarray(i, i + 256 * 1024));
        c.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': f.file_type || 'application/octet-stream' } });
  }

  const rows = await pendingArchive();
  const items = rows.map((r) => ({ id: Number(r.id), name: archiveName(r), size: Number(r.size) }));
  return json({ items });
}

export async function POST(req) {
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'verwacht JSON { id, name }' }, 400); }
  const id = Number(body.id);
  if (!Number.isInteger(id) || typeof body.name !== 'string' || !body.name) {
    return json({ error: 'geef id en name' }, 400);
  }
  await markArchived(id, body.name);
  return json({ status: 'ok' });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
