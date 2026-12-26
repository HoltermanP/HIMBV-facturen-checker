// OCR via OpenAI gpt-4o-mini (vision). Faalt zacht: bij elke fout geven we
// nulls terug zodat het versturen naar Basecone nooit geblokkeerd wordt.

const EMPTY = { amount: null, vat: null, vendor: null, doc_date: null, doc_type: null, customer: null, invoice_number: null, due_date: null };

// Harde grens: OCR mag nooit het hele functie-budget (Vercel maxDuration) opeten.
const OCR_TIMEOUT_MS = 25_000;

const SYSTEM = [
  'Je bent een nauwkeurige OCR-assistent voor Nederlandse bonnen en facturen.',
  'Geef UITSLUITEND een JSON-object terug met exact deze velden:',
  '{ "amount": number|null, "vat": number|null, "vendor": string|null, "doc_date": string|null, "doc_type": "invoice"|"receipt"|"other", "customer": string|null, "invoice_number": string|null, "due_date": string|null }',
  '- amount: totaalbedrag inclusief btw, als getal (punt als decimaalteken).',
  '- vat: het btw-bedrag, als getal, of null.',
  '- vendor: naam van de leverancier/winkel, of null.',
  '- doc_date: factuur-/bondatum als "YYYY-MM-DD", of null als niet leesbaar.',
  '- doc_type: "invoice" voor facturen en creditnota\'s, "receipt" voor kassabonnen/betaalbewijzen, "other" voor al het andere (offerte, contract, nieuwsbrief, brochure, reisdocument, handtekening-afbeelding, enz.).',
  '- customer: naam van het bedrijf aan wie de factuur is gericht (de afnemer), of null.',
  '- invoice_number: factuurnummer als tekst, of null.',
  '- due_date: uiterste betaaldatum als "YYYY-MM-DD", of null.',
  'Verzin niets; gebruik null bij twijfel.',
].join('\n');

// dataUrl = "data:<contentType>;base64,<...>"; hint = optionele context; filename voor PDF-input.
export async function extractFields(dataUrl, hint, filename) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { ...EMPTY };

  try {
    // PDF's gaan als 'file'-input (image_url accepteert alleen afbeeldingen);
    // afbeeldingen blijven via image_url.
    const isPdf = dataUrl.startsWith('data:application/pdf');
    const media = isPdf
      ? { type: 'file', file: { filename: filename || 'document.pdf', file_data: dataUrl } }
      : { type: 'image_url', image_url: { url: dataUrl } };

    const userContent = [
      {
        type: 'text',
        text: hint
          ? `Context: ${hint}. Lees onderstaand document en geef de gevraagde JSON.`
          : 'Lees onderstaand document en geef de gevraagde JSON.',
      },
      media,
    ];

    // Eén herkansing bij een snelle fout (storing/limiet bij de API); een time-out proberen we niet opnieuw,
    // want dan is het budget van de functie op.
    const started = Date.now();
    const call = () => fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(Math.max(5_000, OCR_TIMEOUT_MS - (Date.now() - started))),
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: userContent },
        ],
      }),
    });
    let res = await call().catch(() => null);
    if ((!res || !res.ok) && Date.now() - started < 10_000) {
      await new Promise((r) => setTimeout(r, 1500));
      res = await call().catch(() => null);
    }
    if (!res) return { ...EMPTY };

    if (!res.ok) return { ...EMPTY };

    const json = await res.json();
    const raw = json.choices?.[0]?.message?.content;
    if (!raw) return { ...EMPTY };

    const parsed = JSON.parse(raw);
    return {
      amount: toNumber(parsed.amount),
      vat: toNumber(parsed.vat),
      vendor: typeof parsed.vendor === 'string' && parsed.vendor.trim() ? parsed.vendor.trim() : null,
      doc_date: isIsoDate(parsed.doc_date) ? parsed.doc_date : null,
      doc_type: ['invoice', 'receipt', 'other'].includes(parsed.doc_type) ? parsed.doc_type : null,
      customer: typeof parsed.customer === 'string' && parsed.customer.trim() ? parsed.customer.trim().slice(0, 120) : null,
      invoice_number: parsed.invoice_number != null && String(parsed.invoice_number).trim() ? String(parsed.invoice_number).trim().slice(0, 60) : null,
      due_date: isIsoDate(parsed.due_date) ? parsed.due_date : null,
    };
  } catch {
    // Soft fail: nooit de pipeline laten crashen op OCR.
    return { ...EMPTY };
  }
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function isIsoDate(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}
