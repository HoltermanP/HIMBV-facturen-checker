// Import van een bankafschrift (CSV). Bearer-auth op INTAKE_SECRET.
// Parseert de CSV, voegt nieuwe transacties toe, vervangt reeds ingevoerde (zelfde
// datum + bedrag) en draait daarna de matching.
import { parseBankCsv } from '../../../../lib/bankcsv.js';
import { insertTransaction, replaceTransaction, transactionsOnDates, classifyByRules } from '../../../../lib/db.js';
import { planImport } from '../../../../lib/reconcile.js';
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

  // Vergelijk met wat er al staat: dezelfde transactie (datum + bedrag) wordt vervangen
  // in plaats van opnieuw toegevoegd, zodat een her-import nooit dubbel telt.
  const source_file = file.name || 'afschrift.csv';
  const dates = [...new Set(parsed.rows.map((r) => r.tx_date))];
  const plan = planImport(parsed.rows, await transactionsOnDates(dates));

  let imported = 0;
  for (const t of plan.insert) {
    if (await insertTransaction({ ...t, source_file })) imported++;
  }
  for (const { id, row } of plan.replace) {
    await replaceTransaction(id, { ...row, source_file });
  }

  // Na import meteen koppelen aan bestaande bonnen, daarna 'geen bon'-regels toepassen.
  const matched = await runMatching();
  await classifyByRules();

  return json(
    {
      status: 'ok',
      parsed: parsed.rows.length,
      imported,
      replaced: plan.replace.length,
      duplicates: plan.unchanged,
      surplus: plan.surplus.map((e) => ({
        id: e.id, tx_date: e.tx_date, amount: Number(e.amount),
        counterparty: e.counterparty, description: e.description,
      })),
      matched,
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
