// Import van een bankafschrift (CSV). Bearer-auth op INTAKE_SECRET.
// Parseert de CSV, voegt nieuwe transacties toe, vervangt reeds ingevoerde (zelfde
// datum + bedrag) en draait daarna de matching.
import { parseBankCsv } from '../../../../lib/bankcsv.js';
import { insertTransaction, replaceTransaction, transactionsOnDates, classifyByRules, ensureBankAccount, bankAccounts, setOpeningBalance } from '../../../../lib/db.js';
import { planImport } from '../../../../lib/reconcile.js';
import { autoCategorize } from '../../../../lib/autocat.js';
import { matchSalesInvoices } from '../../../../lib/sales.js';
import { syncVendorRules } from '../../../../lib/db.js';
import { runMatching } from '../../../../lib/match.js';

export const runtime = 'nodejs';
// Vercel: standaard 10 s is te kort voor OCR + SMTP + IMAP per bestand.
export const maxDuration = 60;
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

export async function POST(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!process.env.INTAKE_SECRET || token !== process.env.INTAKE_SECRET) {
    return json({ error: 'unauthorized' }, 401);
  }

  let form;
  try {
    form = await req.formData();
  } catch {
    return json({ error: 'verwacht multipart/form-data met veld "file"' }, 400);
  }

  const file = form.get('file');
  if (!file || typeof file.text !== 'function') {
    return json({ error: 'geen CSV-bestand in veld "file"' }, 400);
  }

  let parsed;
  try {
    parsed = parseBankCsv(await file.text());
  } catch (err) {
    return json({ error: String(err.message || err) }, 400);
  }

  // Eigen rekening: uit het afschrift, of (als dat ontbreekt) uit het optionele veld "account".
  const fallbackAccount = normAccount(form.get('account'));
  for (const r of parsed.rows) {
    r.account = normAccount(r.account) || fallbackAccount || null;
    // Rekening in de fingerprint: dezelfde boeking op twee rekeningen mag niet botsen.
    if (r.account) r.fingerprint = `${r.account}|${r.fingerprint}`;
  }
  const byAccount = new Map();
  for (const r of parsed.rows) {
    if (!byAccount.has(r.account)) byAccount.set(r.account, []);
    byAccount.get(r.account).push(r);
  }

  // Vergelijk met wat er al staat: dezelfde transactie (datum + bedrag, binnen dezelfde rekening)
  // wordt vervangen in plaats van opnieuw toegevoegd, zodat een her-import nooit dubbel telt.
  // Bestaande boekingen zonder rekening worden bij her-import aan de rekening gekoppeld.
  const source_file = file.name || 'afschrift.csv';
  for (const a of byAccount.keys()) if (a) await ensureBankAccount(a); // zichtbaar in Administratie, nog toe te wijzen
  let imported = 0;
  let replaced = 0;
  let unchanged = 0;
  const surplus = [];
  for (const [account, rows] of byAccount) {
    // Beginsaldo: het dagsaldo vóór de oudste boeking in dit afschrift (alleen als het afschrift dat bevat).
    const firstRow = rows.filter((r) => r.day_open != null).sort((a, b) => (a.tx_date < b.tx_date ? -1 : a.tx_date > b.tx_date ? 1 : 0))[0];
    if (account && firstRow) await setOpeningBalance(account, firstRow.tx_date, firstRow.day_open);
    const dates = [...new Set(rows.map((r) => r.tx_date))];
    const existing = (await transactionsOnDates(dates)).filter((e) =>
      account ? e.account == null || e.account === account : e.account == null);
    const plan = planImport(rows, existing);
    for (const t of plan.insert) {
      if (await insertTransaction({ ...t, source_file })) imported++;
    }
    for (const { id, row } of plan.replace) {
      await replaceTransaction(id, { ...row, source_file });
    }
    replaced += plan.replace.length;
    unchanged += plan.unchanged;
    surplus.push(...plan.surplus);
  }

  // Na import meteen koppelen aan bestaande bonnen, daarna 'geen bon'-regels toepassen.
  const matched = await runMatching();
  await classifyByRules();
  try { await matchSalesInvoices(); await syncVendorRules(); } catch { /* koppelen mag de import niet laten falen */ }
  let autocat = null;
  try { autocat = await autoCategorize(); } catch { /* indelen mag de import niet laten falen */ }

  return json(
    {
      status: 'ok',
      parsed: parsed.rows.length,
      imported,
      replaced,
      duplicates: unchanged,
      accounts: [...byAccount.keys()].map((a) => a || 'onbekend'),
      unassignedAccounts: (await bankAccounts()).filter((a) => a.account && !a.entity_id && byAccount.has(a.account)).map((a) => a.account),
      surplus: surplus.map((e) => ({
        id: e.id, tx_date: e.tx_date, amount: Number(e.amount),
        counterparty: e.counterparty, description: e.description,
      })),
      matched,
      autocat,
      warnings: parsed.warnings,
    },
    200,
  );
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Rekeningnummer normaliseren: geen spaties, hoofdletters; leeg = null.
function normAccount(v) {
  const t = String(v || '').replace(/\s+/g, '').toUpperCase();
  return t || null;
}
