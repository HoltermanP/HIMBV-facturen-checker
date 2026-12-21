// Overzicht van verwerkte/verstuurde documenten. Bearer-auth op INTAKE_SECRET.
import { sentDocuments, getArchiveFile } from '../../../lib/db.js';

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
