// Overzicht van verwerkte/verstuurde documenten. Bearer-auth op INTAKE_SECRET.
import { sentDocuments } from '../../../lib/db.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

export async function GET(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || (token !== process.env.INTAKE_SECRET && token !== process.env.CRON_SECRET)) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
  }
  const documents = await sentDocuments();
  return new Response(JSON.stringify({ documents }), { headers: { 'content-type': 'application/json' } });
}
