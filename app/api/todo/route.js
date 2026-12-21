// Takenlijst voor de boekhouding. GET = lijst; GET ?mail=1 = ook als overzichtsmail versturen.
import { buildTodo, todoHtml } from '../../../lib/todo.js';
import { sendPlainMail } from '../../../lib/mail.js';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

export async function GET(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || (token !== process.env.INTAKE_SECRET && token !== process.env.CRON_SECRET)) return json({ error: 'unauthorized' }, 401);
  const todo = await buildTodo();
  if (new URL(req.url).searchParams.get('mail') === '1') {
    await sendPlainMail({ to: process.env.DIGEST_TO || process.env.MAILBOX_USER, subject: `Boekhouding: ${todo.count} actiepunten`, html: todoHtml(todo, process.env.APP_URL || '') });
    todo.mailed = true;
  }
  return json(todo);
}
