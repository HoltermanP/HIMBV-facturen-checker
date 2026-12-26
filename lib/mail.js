// Mail via standaard SMTP (versturen) en IMAP (ophalen) — werkt op gewone hosting.
// Versturen gebeurt vanuit MAILBOX_USER (@himbv.nl), zodat Basecone de afzender accepteert.
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';

// --- Verbindingen ---------------------------------------------------------

function smtpTransport() {
  const port = Number(process.env.SMTP_PORT || 465);
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465, // 465 = directe TLS, 587 = STARTTLS
    auth: { user: process.env.MAILBOX_USER, pass: process.env.MAILBOX_PASSWORD },
    // Niet eindeloos wachten op een trage/onbereikbare mailserver.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

// Best-effort stappen (kopie in Verzonden) krijgen een korte tijdslimiet.
const SENT_COPY_TIMEOUT_MS = 8_000;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout na ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function imapClient() {
  return new ImapFlow({
    host: process.env.IMAP_HOST,
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.MAILBOX_USER, pass: process.env.MAILBOX_PASSWORD },
    logger: false,
  });
}

// --- Versturen ------------------------------------------------------------

// Stuur de bijlage naar Basecone vanuit de eigen mailbox.
// Probeert daarna een kopie in de Verzonden-map te zetten (faalt zacht).
export async function sendToBasecone({ to, subject, text, filename, contentType, base64 }) {
  const mail = {
    from: process.env.MAILBOX_USER,
    to,
    subject: subject || 'Bon/Factuur',
    text: text || '',
    attachments: [{ filename, content: Buffer.from(base64, 'base64'), contentType }],
  };

  const info = await smtpTransport().sendMail(mail);
  if (!info.accepted || info.accepted.length === 0) {
    throw new Error(`SMTP weigerde de mail: ${JSON.stringify(info.rejected || info.response)}`);
  }

  // Best-effort: zelfde mail in de Verzonden-map opslaan zodat je 'm terugziet.
  try {
    await withTimeout(appendToSent(mail), SENT_COPY_TIMEOUT_MS, 'Verzonden-kopie');
  } catch {
    // niet kritisch; versturen is al gelukt
  }
  return true;
}

// Verkoopfactuur per mail naar de klant (HTML), met een kopie aan de eigen mailbox.
export async function sendInvoiceMail({ to, subject, html }) {
  const info = await smtpTransport().sendMail({ from: process.env.MAILBOX_USER, to, bcc: process.env.MAILBOX_USER, subject, html });
  if (!info.accepted || info.accepted.length === 0) throw new Error(`SMTP weigerde de mail: ${JSON.stringify(info.rejected || info.response)}`);
  return true;
}

// Interne mail zonder bijlage (bv. het wekelijkse overzicht).
export async function sendPlainMail({ to, subject, html }) {
  const info = await smtpTransport().sendMail({ from: process.env.MAILBOX_USER, to, subject, html });
  if (!info.accepted || info.accepted.length === 0) throw new Error(`SMTP weigerde de mail: ${JSON.stringify(info.rejected || info.response)}`);
  return true;
}

// Bouw de ruwe MIME-mail en plaats hem in de Verzonden-map via IMAP.
async function appendToSent(mail) {
  if (!process.env.IMAP_HOST) return;

  // Ruwe boodschap genereren zonder echt te versturen.
  const built = await nodemailer
    .createTransport({ streamTransport: true, buffer: true, newline: 'crlf' })
    .sendMail(mail);

  const client = imapClient();
  await client.connect();
  try {
    const sent = await findSentMailbox(client);
    if (sent) await client.append(sent, built.message, ['\\Seen']);
  } finally {
    await client.logout();
  }
}

async function findSentMailbox(client) {
  const list = await client.list();
  // Voorkeur voor de map met de \Sent special-use vlag, anders op naam.
  const special = list.find((b) => b.specialUse === '\\Sent');
  if (special) return special.path;
  const byName = list.find((b) => /^(sent|verzonden)/i.test(b.name));
  return byName ? byName.path : null;
}

// --- Lezen ----------------------------------------------------------------

// Zoek het pad van een map op naam (exact, of op het laatste pad-segment voor submappen).
async function findMailboxPath(client, name) {
  const list = await client.list();
  const exact = list.find((b) => b.path === name || b.name === name);
  if (exact) return exact.path;
  const sub = list.find((b) => b.path.split(b.delimiter || '/').pop() === name);
  return sub ? sub.path : null;
}

// Haal ongelezen berichten mét bijlagen uit de map en lever de bijlagen al gedecodeerd terug.
// Eén IMAP-sessie: eerst alle metadata verzamelen, daarna pas downloaden (imapflow-vereiste).
export async function fetchUnreadWithAttachments(folderName) {
  const client = imapClient();
  await client.connect();
  const out = [];
  try {
    const path = await findMailboxPath(client, folderName);
    if (!path) {
      throw new Error(`Map "${folderName}" niet gevonden in mailbox ${process.env.MAILBOX_USER}`);
    }

    const lock = await client.getMailboxLock(path);
    try {
      // 1) Metadata van alle ongelezen berichten ophalen.
      const metas = [];
      for await (const msg of client.fetch({ seen: false }, { uid: true, envelope: true, bodyStructure: true })) {
        const parts = collectAttachmentParts(msg.bodyStructure);
        if (parts.length === 0) continue; // alleen mail met bijlagen
        metas.push({ uid: msg.uid, envelope: msg.envelope, parts });
      }

      // 2) Per bericht de bijlagen downloaden.
      for (const m of metas) {
        const attachments = [];
        for (const p of m.parts) {
          const { content } = await client.download(String(m.uid), p.part, { uid: true });
          const buf = await streamToBuffer(content);
          attachments.push({
            id: p.part, // stabiel MIME-deelnummer -> goede idempotentiesleutel
            name: p.filename || `bijlage-${p.part}`,
            contentType: p.contentType,
            size: p.size || buf.length,
            base64: buf.toString('base64'),
          });
        }
        out.push({
          uid: m.uid,
          internetMessageId: m.envelope?.messageId || null,
          subject: m.envelope?.subject || null,
          from: m.envelope?.from?.[0]?.address || null,
          attachments,
        });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return out;
}

// Haal NIEUWE berichten (UID > state.last_uid) mét bijlagen uit een map, ongeacht gelezen/ongelezen.
// Zo blijft de inbox ongemoeid en maakt het niet uit of je een mail al in je mailprogramma las.
// Zonder state (eerste run, of UIDVALIDITY gewijzigd) wordt alleen een startpunt vastgelegd:
// de bestaande inbox wordt NIET naar Basecone gestuurd, tenzij opts.sinceDate is gezet.
// Geeft { uidValidity, lastUid, baseline, messages } terug; lastUid = veilig nieuw checkpoint.
export async function fetchNewMessages(folderName, state, opts = {}) {
  const { sinceDate = null, limit = 10, maxAttachmentBytes = 20 * 1024 * 1024 } = opts;
  const client = imapClient();
  await client.connect();
  try {
    const path = await findMailboxPath(client, folderName);
    if (!path) throw new Error(`Map "${folderName}" niet gevonden in mailbox ${process.env.MAILBOX_USER}`);

    const lock = await client.getMailboxLock(path);
    try {
      const uidValidity = Number(client.mailbox.uidValidity);
      const uidNext = Number(client.mailbox.uidNext);

      let lastUid;
      if (state && state.uidvalidity === uidValidity) {
        lastUid = state.last_uid;
      } else {
        // Startpunt bepalen.
        let start = uidNext - 1;
        if (sinceDate) {
          const found = await client.search({ since: new Date(sinceDate) }, { uid: true });
          if (found && found.length) start = Math.min(...found) - 1;
        }
        if (start >= uidNext - 1) {
          return { uidValidity, lastUid: start, baseline: true, messages: [] };
        }
        lastUid = start;
      }

      // 1) Metadata van alle nieuwe berichten.
      const metas = [];
      let maxSeen = lastUid;
      for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, envelope: true, bodyStructure: true }, { uid: true })) {
        if (msg.uid <= lastUid) continue; // '*' levert altijd het laatste bericht, ook als het al gedaan is
        maxSeen = Math.max(maxSeen, msg.uid);
        const parts = collectAttachmentParts(msg.bodyStructure).filter((p) => !p.size || p.size <= maxAttachmentBytes);
        if (parts.length) metas.push({ uid: msg.uid, envelope: msg.envelope, parts });
      }
      metas.sort((a, b) => a.uid - b.uid);

      // Begrens per run; checkpoint stopt dan bij het laatst meegenomen bericht.
      const batch = metas.slice(0, limit);
      const checkpoint = metas.length > limit ? batch[batch.length - 1].uid : maxSeen;

      // 2) Bijlagen downloaden.
      const messages = [];
      for (const m of batch) {
        const attachments = [];
        for (const p of m.parts) {
          const { content } = await client.download(String(m.uid), p.part, { uid: true });
          const buf = await streamToBuffer(content);
          attachments.push({
            id: p.part,
            name: p.filename || `bijlage-${p.part}`,
            contentType: p.contentType,
            size: p.size || buf.length,
            base64: buf.toString('base64'),
          });
        }
        messages.push({
          uid: m.uid,
          internetMessageId: m.envelope?.messageId || null,
          subject: m.envelope?.subject || null,
          from: m.envelope?.from?.[0]?.address || null,
          attachments,
        });
      }
      return { uidValidity, lastUid: checkpoint, baseline: false, messages };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

// Berichten op UID ophalen, met bijlagen (voor het alsnog inlezen van oudere mail). Wijzigt niets in de mailbox.
export async function fetchByUids(folderName, uids, maxAttachmentBytes = 20 * 1024 * 1024) {
  const client = imapClient();
  await client.connect();
  const messages = [];
  try {
    const path = await findMailboxPath(client, folderName);
    if (!path) throw new Error(`Map "${folderName}" niet gevonden in mailbox ${process.env.MAILBOX_USER}`);
    const lock = await client.getMailboxLock(path);
    try {
      const metas = [];
      for await (const msg of client.fetch(uids.join(','), { uid: true, envelope: true, bodyStructure: true }, { uid: true })) {
        metas.push({ uid: msg.uid, envelope: msg.envelope, parts: collectAttachmentParts(msg.bodyStructure).filter((p) => !p.size || p.size <= maxAttachmentBytes) });
      }
      for (const m of metas) {
        const attachments = [];
        for (const p of m.parts) {
          const { content } = await client.download(String(m.uid), p.part, { uid: true });
          const buf = await streamToBuffer(content);
          attachments.push({ id: p.part, name: p.filename || `bijlage-${p.part}`, contentType: p.contentType, size: p.size || buf.length, base64: buf.toString('base64') });
        }
        messages.push({ uid: m.uid, internetMessageId: m.envelope?.messageId || null, subject: m.envelope?.subject || null, from: m.envelope?.from?.[0]?.address || null, attachments });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return messages;
}

// Alleen-lezen zoekopdracht (geen download, niets gewijzigd): berichten van een afzender, met bijlagenamen.
export async function searchFrom(folderName, fromText, since = null) {
  const client = imapClient();
  await client.connect();
  const out = [];
  try {
    const path = await findMailboxPath(client, folderName);
    if (!path) return out;
    const lock = await client.getMailboxLock(path);
    try {
      const query = since ? { from: fromText, since: new Date(since) } : { from: fromText };
      const uids = await client.search(query, { uid: true });
      if (!uids || !uids.length) return out;
      for await (const msg of client.fetch(uids, { uid: true, envelope: true, bodyStructure: true }, { uid: true })) {
        out.push({
          uid: msg.uid,
          date: msg.envelope?.date || null,
          from: msg.envelope?.from?.[0]?.address || null,
          subject: msg.envelope?.subject || null,
          attachments: collectAttachmentParts(msg.bodyStructure).map((a) => ({ name: a.filename, type: a.contentType, size: a.size })),
        });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return out.sort((a, b) => a.uid - b.uid);
}

// Markeer berichten (op UID) als gelezen zodat de volgende cron-run ze overslaat.
export async function markReadUids(folderName, uids) {
  if (!uids || uids.length === 0) return;
  const client = imapClient();
  await client.connect();
  try {
    const path = await findMailboxPath(client, folderName);
    if (!path) return;
    const lock = await client.getMailboxLock(path);
    try {
      await client.messageFlagsAdd(
        uids.map(String),
        ['\\Seen'],
        { uid: true },
      );
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

// --- Helpers --------------------------------------------------------------

// Loop de MIME-boom af en verzamel de echte bijlagen (geen multipart-containers).
function collectAttachmentParts(node, acc = []) {
  if (!node) return acc;
  if (node.childNodes && node.childNodes.length) {
    for (const child of node.childNodes) collectAttachmentParts(child, acc);
  } else {
    const filename = node.dispositionParameters?.filename || node.parameters?.name || null;
    const isAttachment = node.disposition === 'attachment' || !!filename;
    if (isAttachment) {
      acc.push({
        part: node.part || '1',
        contentType: node.type || 'application/octet-stream',
        size: node.size || 0,
        filename,
      });
    }
  }
  return acc;
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}
