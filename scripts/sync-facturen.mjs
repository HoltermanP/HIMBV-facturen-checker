// Lokaal sync-script (draait op de Mac, bv. elke 10 min via launchd):
//   1. triggert de inbox-scan op de app (/api/poll-mail)
//   2. haalt nog niet gearchiveerde facturen op en schrijft ze naar ARCHIVE_DIR (iCloud)
// Gebruik:  node --env-file=.env.local scripts/sync-facturen.mjs
// Env: APP_URL, CRON_SECRET, ARCHIVE_DIR
import { mkdir, writeFile, rename, access } from 'node:fs/promises';
import path from 'node:path';

const { APP_URL, CRON_SECRET, ARCHIVE_DIR } = process.env;
const INTAKE_SECRET = CRON_SECRET; // één geheim volstaat; /api/archive accepteert CRON_SECRET
for (const [k, v] of Object.entries({ APP_URL, CRON_SECRET, ARCHIVE_DIR })) {
  if (!v) { console.error(`Ontbrekende env-variabele: ${k}`); process.exit(1); }
}
const base = APP_URL.replace(/\/$/, '');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const exists = (p) => access(p).then(() => true, () => false);

// 1) Inbox laten scannen (fout hier houdt het archiveren niet tegen).
try {
  const res = await fetch(`${base}/api/poll-mail`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  const j = await res.json().catch(() => ({}));
  const i = j.inbox || {};
  log(`poll-mail ${res.status}`, i.enabled === false ? '(inbox-scan uit)' : `verwerkt=${i.processed ?? 0} overgeslagen=${i.skipped ?? 0} fouten=${i.errors ?? 0}${i.baseline ? ' (startpunt gezet)' : ''}${i.error ? ' FOUT: ' + i.error : ''}`);
} catch (e) {
  log('poll-mail onbereikbaar:', e.message);
}

// 2) Archief wegschrijven.
await mkdir(ARCHIVE_DIR, { recursive: true });
const auth = { authorization: `Bearer ${INTAKE_SECRET}` };
const list = await fetch(`${base}/api/archive`, { headers: auth });
if (!list.ok) { log('archief-lijst mislukt:', list.status); process.exit(1); }
const { items } = await list.json();

let written = 0, failed = 0;
for (const it of items) {
  try {
    const target = path.join(ARCHIVE_DIR, it.name);
    if (!(await exists(target))) {
      const f = await fetch(`${base}/api/archive?id=${it.id}`, { headers: auth });
      if (!f.ok) throw new Error(`download ${f.status}`);
      const buf = Buffer.from(await f.arrayBuffer());
      if (buf.length !== it.size) throw new Error(`grootte ${buf.length} != ${it.size}`);
      const tmp = path.join(ARCHIVE_DIR, `.${it.name}.part`);
      await writeFile(tmp, buf);
      await rename(tmp, target); // pas zichtbaar als het compleet is
    }
    const ack = await fetch(`${base}/api/archive`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ id: it.id, name: it.name }),
    });
    if (!ack.ok) throw new Error(`bevestigen ${ack.status}`);
    written++;
    log('opgeslagen:', it.name);
  } catch (e) {
    failed++;
    log(`mislukt id=${it.id} (${it.name}):`, e.message);
  }
}
log(`klaar: ${written} opgeslagen, ${failed} mislukt, ${items.length - written - failed} overgeslagen`);
process.exit(failed ? 1 : 0);
