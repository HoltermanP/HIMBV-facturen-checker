// Inbox-scan: nieuwe mail in INBOX_FOLDER (bv. INBOX) -> OCR -> Basecone -> Neon (+ archief).
// Voortgang staat in mail_state (laatst verwerkte UID), dus gelezen/ongelezen doet er niet toe
// en de inbox wordt niet aangepast.
import { fetchNewMessages } from './mail.js';
import { processAttachment, isProcessable } from './process.js';
import { getMailState, setMailState } from './db.js';
import { runMatching } from './match.js';
import { classifyByRules, syncVendorRules } from './db.js';

const STATE_KEY = 'inbox';

// Afzenders waarvan we nooit iets doorsturen (voorkomt lussen met Basecone-notificaties).
function isIgnoredSender(from) {
  return /basecone/i.test(from || '');
}

export async function scanInbox({ budgetMs = 45_000, limit = 10 } = {}) {
  const folder = process.env.INBOX_FOLDER;
  if (!folder) return { enabled: false };

  const started = Date.now();
  const state = await getMailState(STATE_KEY);
  const res = await fetchNewMessages(folder, state, { sinceDate: process.env.INBOX_SINCE || null, limit });

  if (res.baseline) {
    await setMailState(STATE_KEY, res.uidValidity, res.lastUid);
    return { enabled: true, baseline: true, lastUid: res.lastUid, processed: 0, skipped: 0, errors: 0, detail: [] };
  }

  let processed = 0, skipped = 0, errors = 0;
  const detail = [];
  let firstFailedUid = null;
  let stoppedUid = null; // eerste bericht dat door tijdgebrek niet meer aan bod kwam

  for (const msg of res.messages) {
    if (Date.now() - started > budgetMs) { stoppedUid = msg.uid; break; }

    if (isIgnoredSender(msg.from)) {
      detail.push({ uid: msg.uid, status: 'skipped', reason: 'afzender genegeerd' });
      continue;
    }

    // Bijlagen van één mail na elkaar, factuur eerst: parallel zagen twee bijlagen elkaar niet in de
    // dubbelcontrole. Zit er naast een factuur ook een betaalbewijs in dezelfde mail (Stripe:
    // Invoice-….pdf + Receipt-….pdf), dan is dat hetzelfde document en gaat alleen de factuur door.
    const isInvoiceName = (n) => /^(invoice|factuur)/i.test(n || '');
    const isReceiptName = (n) => /^(receipt|betaalbewijs|kwitantie)/i.test(n || '');
    const hasInvoice = msg.attachments.some((a) => isInvoiceName(a.name) && isProcessable(a.contentType, a.size, a.name));
    const ordered = [...msg.attachments].sort((a, b) => isInvoiceName(b.name) - isInvoiceName(a.name));
    const results = [];
    for (const att of ordered) results.push(await (async () => {
      const messageId = `${msg.internetMessageId || msg.uid}#${att.id}`;
      if (!isProcessable(att.contentType, att.size, att.name)) {
        return { filename: att.name, messageId, status: 'skipped', reason: 'type/grootte' };
      }
      if (hasInvoice && isReceiptName(att.name)) {
        return { filename: att.name, messageId, status: 'skipped', reason: 'betaalbewijs bij factuur in dezelfde mail' };
      }
      try {
        const r = await processAttachment({
          base64: att.base64,
          contentType: att.contentType,
          filename: att.name,
          note: msg.subject || null,
          messageId,
          fromAddress: msg.from,
          source: 'email-inbox',
          requireInvoice: true,
        });
        return { messageId, ...r };
      } catch (err) {
        return { filename: att.name, messageId, status: 'error', error: String(err.message || err) };
      }
    })());

    for (const r of results) {
      if (r.status === 'sent') processed++;
      else if (r.status === 'error') errors++;
      else skipped++;
      detail.push({ uid: msg.uid, ...r });
    }
    if (results.some((r) => r.status === 'error') && firstFailedUid == null) firstFailedUid = msg.uid;
  }

  // Checkpoint: nooit voorbij een mislukt of niet-verwerkt bericht (die wordt volgende run opnieuw
  // geprobeerd; al verwerkte bijlagen worden dan via message_id overgeslagen).
  let checkpoint = res.lastUid;
  for (const blocker of [firstFailedUid, stoppedUid]) {
    if (blocker != null) checkpoint = Math.min(checkpoint, blocker - 1);
  }
  await setMailState(STATE_KEY, res.uidValidity, Math.max(checkpoint, state?.last_uid ?? 0));

  if (processed > 0) {
    try {
      await runMatching();
      await classifyByRules();
      await syncVendorRules();
    } catch { /* koppelen mag de scan niet laten falen */ }
  }

  return { enabled: true, baseline: false, processed, skipped, errors, detail };
}
