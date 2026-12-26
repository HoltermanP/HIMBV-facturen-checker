// Alleen-lezen controle: welke mails van een afzender staan in de mailbox, en zijn hun bijlagen verwerkt?
//   GET /api/inbox-check?from=ldj&since=2026-01-01&folder=INBOX   (Bearer CRON_SECRET of INTAKE_SECRET)
import { searchFrom, fetchByUids } from '../../../lib/mail.js';
import { processAttachment, isProcessable } from '../../../lib/process.js';
import { sentDocuments } from '../../../lib/db.js';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || (token !== process.env.CRON_SECRET && token !== process.env.INTAKE_SECRET)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const sp = new URL(req.url).searchParams;
  const from = sp.get('from');
  if (!from) return Response.json({ error: 'geef from' }, { status: 400 });
  const msgs = await searchFrom(sp.get('folder') || process.env.INBOX_FOLDER || 'INBOX', from, sp.get('since'));
  const docs = await sentDocuments(2000);
  const known = new Set(docs.map((d) => (d.attachment_name || '').toLowerCase()));
  const result = msgs.map((m) => ({
    ...m,
    attachments: m.attachments.map((a) => ({ ...a, processed: known.has((a.name || '').toLowerCase()) })),
  }));
  return Response.json({ count: result.length, messages: result });
}

// POST { uids: [..], folder?, only? }: oudere mails alsnog inlezen. Alleen pdf-bijlagen (of namen die op `only` lijken),
// alleen registreren: er gaat niets naar Basecone en de mailbox wordt niet gewijzigd.
export async function POST(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || (token !== process.env.CRON_SECRET && token !== process.env.INTAKE_SECRET)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  let b;
  try { b = await req.json(); } catch { return Response.json({ error: 'verwacht JSON' }, { status: 400 }); }
  const uids = (Array.isArray(b.uids) ? b.uids : []).map(Number).filter(Number.isInteger).slice(0, 5);
  if (!uids.length) return Response.json({ error: 'geef uids (max 5 per keer)' }, { status: 400 });
  const only = b.only ? new RegExp(String(b.only), 'i') : /\.pdf$/i;
  const msgs = await fetchByUids(b.folder || process.env.INBOX_FOLDER || 'INBOX', uids);
  const results = [];
  for (const msg of msgs) {
    for (const att of msg.attachments) {
      if (!only.test(att.name || '') || !isProcessable(att.contentType, att.size, att.name)) continue;
      try {
        const r = await processAttachment({
          base64: att.base64, contentType: att.contentType, filename: att.name, note: msg.subject || null,
          messageId: `${msg.internetMessageId || msg.uid}#${att.id}`, fromAddress: msg.from, source: 'email-inbox', skipSend: true,
        });
        results.push({ uid: msg.uid, ...r, filename: att.name });
      } catch (err) {
        results.push({ uid: msg.uid, filename: att.name, status: 'error', error: String(err.message || err) });
      }
    }
  }
  return Response.json({ status: 'ok', results });
}
