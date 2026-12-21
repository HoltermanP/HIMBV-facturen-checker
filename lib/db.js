// Neon Postgres (serverless driver). Eén verbinding per invocation volstaat.
import { neon } from '@neondatabase/serverless';

// Lazy init: pas een verbinding maken bij eerste query, niet bij module-load.
// Zo crasht `next build` niet wanneer DATABASE_URL nog niet gezet is.
// fetchOptions cache:'no-store' is cruciaal: anders cachet Next.js de HTTP-calls
// van de Neon-driver, waardoor statische queries een verouderd resultaat blijven geven.
let _sql;
function sql(strings, ...values) {
  if (!_sql) {
    _sql = neon(process.env.DATABASE_URL, { fetchOptions: { cache: 'no-store' } });
  }
  return _sql(strings, ...values);
}

// Insert een document, idempotent op message_id.
// Bij handmatige upload is message_id null -> Postgres staat meerdere nulls toe,
// dus die worden altijd geregistreerd. Bij mail voorkomt de unieke key dubbels.
export async function logDocument(d) {
  const rows = await sql`
    insert into documents (
      sent_at, doc_date, amount, vat, currency, vendor, source,
      subject, from_address, to_address, message_id, basecone_status,
      attachment_name, attachment_url, ocr_raw, file_data, file_type
    ) values (
      now(), ${d.doc_date}, ${d.amount}, ${d.vat}, ${d.currency || 'EUR'},
      ${d.vendor}, ${d.source}, ${d.subject}, ${d.from_address}, ${d.to_address},
      ${d.message_id}, ${d.basecone_status}, ${d.attachment_name},
      ${d.attachment_url}, ${d.ocr_raw ? JSON.stringify(d.ocr_raw) : null},
      ${d.file_base64 ? '\\x' + Buffer.from(d.file_base64, 'base64').toString('hex') : null}::bytea,
      ${d.file_type || null}
    )
    on conflict (message_id) do nothing
    returning id
  `;
  return rows[0] || null; // null = bestond al (conflict) -> niets gedaan
}

// --- Inbox-scan voortgang -------------------------------------------------

export async function getMailState(key) {
  const rows = await sql`select uidvalidity, last_uid from mail_state where key = ${key}`;
  return rows[0] ? { uidvalidity: Number(rows[0].uidvalidity), last_uid: Number(rows[0].last_uid) } : null;
}

export async function setMailState(key, uidvalidity, lastUid) {
  await sql`
    insert into mail_state (key, uidvalidity, last_uid, updated_at)
    values (${key}, ${uidvalidity}, ${lastUid}, now())
    on conflict (key) do update
      set uidvalidity = excluded.uidvalidity, last_uid = excluded.last_uid, updated_at = now()
  `;
}

// --- Archief (iCloud-map via lokaal sync-script) --------------------------

// Documenten met bestand dat nog niet naar de map is geschreven (zonder de bytes zelf).
export async function pendingArchive(limit = 50) {
  return await sql`
    select id, doc_date, created_at, vendor, amount, attachment_name, file_type,
           octet_length(file_data) as size
    from documents
    where archived_at is null and file_data is not null
    order by id asc
    limit ${limit}
  `;
}

export async function getArchiveFile(id) {
  const rows = await sql`
    select encode(file_data, 'base64') as b64, file_type from documents
    where id = ${id} and file_data is not null`;
  return rows[0] || null;
}

export async function markArchived(id, name) {
  await sql`update documents set archived_at = now(), archive_name = ${name} where id = ${id}`;
}

// Is een bijlage (op message_id-sleutel) al eerder verwerkt?
export async function seenMessage(messageId) {
  if (!messageId) return false;
  const rows = await sql`select 1 from documents where message_id = ${messageId} limit 1`;
  return rows.length > 0;
}

// Overzicht van verstuurde documenten (nieuwste eerst), met bron en archiefstatus.
export async function sentDocuments(limit = 200) {
  return await sql`
    select id, sent_at, created_at, doc_date, amount, vendor, source, subject, from_address,
           basecone_status, attachment_name, archive_name, (archived_at is not null) as archived,
           (matched_tx_id is not null) as matched
    from documents
    order by created_at desc
    limit ${limit}
  `;
}

// Recente documenten voor een eventueel overzicht.
export async function recentDocuments(limit = 20) {
  return await sql`
    select id, sent_at, doc_date, amount, vendor, source, basecone_status, attachment_name
    from documents
    order by created_at desc
    limit ${limit}
  `;
}

// --- Bankafschriften / volledigheidscontrole ------------------------------

// Insert een transactie, idempotent op fingerprint (her-upload geeft geen dubbels).
export async function insertTransaction(t) {
  const rows = await sql`
    insert into transactions (tx_date, amount, currency, counterparty, description, source_file, fingerprint, account)
    values (${t.tx_date}, ${t.amount}, ${t.currency || 'EUR'}, ${t.counterparty},
            ${t.description}, ${t.source_file}, ${t.fingerprint}, ${t.account || null})
    on conflict (fingerprint) do nothing
    returning id
  `;
  return rows[0] || null; // null = bestond al
}

// Bestaande transacties op de opgegeven datums ('YYYY-MM-DD'), om een her-import mee te vergelijken.
export async function transactionsOnDates(dates) {
  if (!dates.length) return [];
  return await sql`
    select id, to_char(tx_date, 'YYYY-MM-DD') as tx_date, amount, counterparty, description, fingerprint, account
    from transactions
    where tx_date = any(${dates}::date[])
    order by id
  `;
}

// Vervang de gegevens van een bestaande transactie door die uit een nieuw afschrift.
// Id, koppeling aan een bon en de bon-status blijven staan, zodat handwerk niet verloren gaat.
// Een bekende tegenpartij/omschrijving wordt niet door een lege waarde overschreven.
export async function replaceTransaction(id, t) {
  await sql`
    update transactions
    set counterparty = coalesce(${t.counterparty}, counterparty),
        description  = coalesce(${t.description}, description),
        fingerprint  = ${t.fingerprint},
        source_file  = ${t.source_file},
        account      = coalesce(${t.account || null}, account)
    where id = ${id}
  `;
}

// Ongematchte posten (beide richtingen) — kandidaten die een document zouden moeten hebben.
export async function unmatchedTransactions() {
  return await sql`
    select id, tx_date, amount, counterparty, description
    from transactions
    where matched_doc_id is null and amount <> 0
    order by tx_date asc
  `;
}

// Ongematchte bonnen/facturen met een bedrag — kandidaten om aan te koppelen.
export async function unmatchedDocumentsWithAmount() {
  return await sql`
    select id, doc_date, amount, vendor, attachment_name
    from documents
    where matched_tx_id is null and amount is not null
  `;
}

// Koppel een transactie en een document aan elkaar (beide kanten).
export async function linkMatch(txId, docId) {
  await sql`update transactions set matched_doc_id = ${docId} where id = ${txId}`;
  await sql`update documents set matched_tx_id = ${String(txId)} where id = ${docId}`;
}

// Openstaande posten (beide richtingen): document nodig (open) of voorgesteld geen
// document (suggested_none). 'none_needed' en gematchte vallen weg.
// Uitgaven (amount<0) horen bij een inkoopbon, bijschrijvingen (amount>0) bij een
// uitgaande factuur.
export async function openItems() {
  return await sql`
    select id, tx_date, amount, counterparty, description, receipt_status
    from transactions
    where matched_doc_id is null and amount <> 0 and receipt_status <> 'none_needed'
    order by tx_date desc, id desc
  `;
}

// Posten die bewust als 'geen document nodig' zijn gemarkeerd (om te kunnen terugdraaien).
export async function noneNeededItems() {
  return await sql`
    select id, tx_date, amount, counterparty, description
    from transactions
    where amount <> 0 and receipt_status = 'none_needed'
    order by tx_date desc, id desc
  `;
}

// Alle boekingen met statusindicatie + gekoppeld document (voor het totaaloverzicht).
export async function allTransactions() {
  return await sql`
    select t.id, t.tx_date, t.amount, t.counterparty, t.description, t.receipt_status,
           t.matched_doc_id, d.match_diff, d.attachment_name as doc_name
    from transactions t
    left join documents d on d.id = t.matched_doc_id
    order by t.tx_date desc, t.id desc
  `;
}

// Handmatig een document aan een transactie koppelen; verschil (tx - bon) wegschrijven.
export async function linkManual(docId, txId) {
  const d = await sql`select amount from documents where id = ${docId}`;
  const t = await sql`select amount from transactions where id = ${txId}`;
  if (!d[0] || !t[0]) return null;
  const diff = Math.round((Math.abs(Number(t[0].amount)) - Number(d[0].amount)) * 100) / 100;
  await sql`update transactions set matched_doc_id = ${docId} where id = ${txId}`;
  await sql`update documents set matched_tx_id = ${String(txId)}, match_diff = ${diff} where id = ${docId}`;
  return { diff };
}

// Koppeling losmaken vanaf de bon-kant.
export async function unlinkByDoc(docId) {
  const d = await sql`select matched_tx_id from documents where id = ${docId}`;
  if (d[0]?.matched_tx_id) {
    await sql`update transactions set matched_doc_id = null where id = ${Number(d[0].matched_tx_id)}`;
  }
  await sql`update documents set matched_tx_id = null, match_diff = null where id = ${docId}`;
}

// Koppeling losmaken vanaf de transactie-kant.
export async function unlinkByTx(txId) {
  const t = await sql`select matched_doc_id from transactions where id = ${txId}`;
  if (t[0]?.matched_doc_id) {
    await sql`update documents set matched_tx_id = null, match_diff = null where id = ${t[0].matched_doc_id}`;
  }
  await sql`update transactions set matched_doc_id = null where id = ${txId}`;
}

// Een boeking verwijderen (koppeling eerst losmaken zodat de bon niet dangelt).
export async function deleteTransaction(txId) {
  await unlinkByTx(txId);
  await sql`delete from transactions where id = ${txId}`;
}

// Een bon/document verwijderen (koppeling eerst losmaken).
export async function deleteDocument(docId) {
  await unlinkByDoc(docId);
  await sql`delete from documents where id = ${docId}`;
}

// Tellingen voor de statistiekblokken (gesplitst naar in-/uitgaand).
export async function itemStatusCounts() {
  const rows = await sql`
    select
      count(*) filter (where receipt_status='open' and matched_doc_id is null and amount<0)::int as open_out,
      count(*) filter (where receipt_status='open' and matched_doc_id is null and amount>0)::int as open_in,
      count(*) filter (where receipt_status='suggested_none' and matched_doc_id is null and amount<>0)::int as suggested,
      count(*) filter (where receipt_status='none_needed' and amount<>0)::int as none_needed,
      count(*) filter (where matched_doc_id is not null)::int as matched,
      coalesce(sum(abs(amount)) filter (where receipt_status='open' and matched_doc_id is null and amount<0), 0) as out_total,
      coalesce(sum(abs(amount)) filter (where receipt_status='open' and matched_doc_id is null and amount>0), 0) as in_total
    from transactions`;
  return rows[0];
}

// Zet de bon-status van één transactie.
export async function setReceiptStatus(id, status) {
  await sql`update transactions set receipt_status = ${status} where id = ${id}`;
}

// Markeer gelijksoortige OPEN posten (zelfde tegenpartij) als voorgesteld 'geen document'.
export async function suggestSimilarOpen(id) {
  await sql`
    update transactions t
    set receipt_status = 'suggested_none'
    where t.receipt_status = 'open' and t.matched_doc_id is null and t.amount <> 0
      and t.id <> ${id} and t.counterparty is not null
      and lower(trim(t.counterparty)) = (select lower(trim(counterparty)) from transactions where id = ${id})
  `;
}

// Pas alle bestaande 'geen document nodig'-regels toe op nog open posten (na import).
export async function classifyByRules() {
  await sql`
    update transactions t
    set receipt_status = 'suggested_none'
    where t.receipt_status = 'open' and t.matched_doc_id is null and t.amount <> 0
      and t.counterparty is not null
      and exists (
        select 1 from transactions r
        where r.receipt_status = 'none_needed' and r.counterparty is not null
          and lower(trim(r.counterparty)) = lower(trim(t.counterparty))
      )
  `;
}

// Rapport: geregistreerde bonnen zonder bijbehorende banktransactie.
export async function documentsWithoutTransaction() {
  return await sql`
    select id, doc_date, amount, vendor, attachment_name, source
    from documents
    where matched_tx_id is null
    order by created_at desc
  `;
}

// BTW per maand op basis van de boekingen (transacties).
// Per boeking: echte BTW van de gekoppelde bon indien aanwezig; 'geen document nodig'
// telt als 0 (geen BTW); anders een 21%-schatting (21/121 van het bedrag).
// Uitgaven = terug te vorderen (inkoop), bijschrijvingen = af te dragen (verkoop).
export async function vatByMonth() {
  const rows = await sql`
    select t.id, t.tx_date, t.amount, t.counterparty, t.description,
           t.receipt_status, t.matched_doc_id, d.vat as doc_vat
    from transactions t
    left join documents d on d.id = t.matched_doc_id
    where t.amount <> 0
    order by t.tx_date desc, t.id desc`;

  const r2 = (n) => Math.round(n * 100) / 100;
  // Neon levert date-kolommen als Date-object; normaliseer naar 'YYYY-MM-DD'.
  const isoDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  const months = new Map();
  const quarters = new Map();

  for (const r of rows) {
    const amt = Number(r.amount);
    let vat = 0;
    let estimated = false;
    let source = 'geen'; // 'bon' | 'schatting' | 'geen'

    if (r.matched_doc_id && r.doc_vat != null) {
      vat = Math.abs(Number(r.doc_vat)); // echte BTW uit de bon
      source = 'bon';
    } else if (r.receipt_status === 'none_needed') {
      vat = 0; // bewust geen document -> geen BTW
      source = 'geen';
    } else {
      vat = (Math.abs(amt) * 21) / 121; // schatting 21%
      estimated = true;
      source = 'schatting';
    }
    vat = r2(vat);

    const iso = isoDate(r.tx_date); // 'YYYY-MM-DD'
    const ym = iso.slice(0, 7); // 'YYYY-MM'
    const q = `${ym.slice(0, 4)}-Q${Math.ceil(Number(ym.slice(5, 7)) / 3)}`;
    const dir = amt > 0 ? 'output' : 'input'; // verkoop / inkoop

    const mo = months.get(ym) || { month: ym, output: 0, input: 0, estimated: 0, rows: [] };
    if (dir === 'output') mo.output = r2(mo.output + vat);
    else mo.input = r2(mo.input + vat);
    if (estimated) mo.estimated = r2(mo.estimated + vat);
    mo.rows.push({
      id: r.id, tx_date: iso, amount: amt,
      counterparty: r.counterparty, description: r.description,
      vat, direction: dir, source,
    });
    months.set(ym, mo);

    const qa = quarters.get(q) || { quarter: q, output: 0, input: 0, estimated: 0 };
    if (dir === 'output') qa.output = r2(qa.output + vat);
    else qa.input = r2(qa.input + vat);
    if (estimated) qa.estimated = r2(qa.estimated + vat);
    quarters.set(q, qa);
  }

  const monthsArr = [...months.values()]
    .map((m) => ({ ...m, reserve: r2(m.output - m.input) }))
    .sort((a, b) => (a.month < b.month ? 1 : -1));
  const quartersArr = [...quarters.values()]
    .map((q) => ({ ...q, reserve: r2(q.output - q.input) }))
    .sort((a, b) => (a.quarter < b.quarter ? 1 : -1));

  return { months: monthsArr, quarters: quartersArr };
}


// --- W&V per bankrekening -------------------------------------------------

// Rekeningen met aantal boekingen en (indien ingesteld) naam.
export async function bankAccounts() {
  return await sql`
    select t.account, b.label, count(*)::int as n
    from transactions t left join bank_accounts b on b.account = t.account
    group by t.account, b.label
    order by t.account nulls last
  `;
}

export async function setAccountLabel(account, label) {
  await sql`
    insert into bank_accounts (account, label) values (${account}, ${label || null})
    on conflict (account) do update set label = excluded.label
  `;
}

export async function transactionYears() {
  const rows = await sql`select distinct extract(year from tx_date)::int as y from transactions order by y desc`;
  return rows.map((r) => r.y);
}

// account: '' = alle rekeningen, '__none__' = boekingen zonder rekening, anders de rekening zelf.
export async function plTransactions(account, year) {
  return await sql`
    select t.id, to_char(t.tx_date, 'YYYY-MM-DD') as tx_date, t.amount, t.counterparty, t.description,
           t.receipt_status, t.matched_doc_id, t.account, t.category, t.category_source, d.vat as doc_vat
    from transactions t left join documents d on d.id = t.matched_doc_id
    where t.amount <> 0 and extract(year from t.tx_date) = ${year}
      and (${account}::text = '' or (${account}::text = '__none__' and t.account is null) or t.account = ${account}::text)
    order by t.tx_date desc, t.id desc
  `;
}

// Rubriek instellen voor één boeking. Met propagate=true worden ook de andere NIET-ingedeelde
// boekingen van dezelfde tegenpartij (en dezelfde richting: af/bij) ingedeeld en wordt de keuze
// onthouden voor volgende imports. Boekingen in een andere rubriek blijven staan; zat de boeking al
// in een rubriek, dan gaan ook de andere boekingen uit die rubriek mee (verplaatsen).
// Geeft het aantal extra ingedeelde boekingen terug.
export async function setCategory(id, category, propagate = false) {
  const t = await sql`select counterparty, amount, category from transactions where id = ${id}`;
  if (!t[0]) return 0;
  const oldCat = t[0].category;
  if (!category) {
    await sql`update transactions set category = null, category_source = null where id = ${id}`;
    return 0;
  }
  await sql`update transactions set category = ${category}, category_source = 'manual' where id = ${id}`;
  if (!propagate || !t[0].counterparty) return 0;

  const name = t[0].counterparty.trim().toLowerCase();
  const out = Number(t[0].amount) < 0;
  const key = `${name}|${out ? 'out' : 'in'}`;
  await sql`insert into category_rules (key, category) values (${key}, ${category})
            on conflict (key) do update set category = excluded.category`;
  const rows = await sql`
    update transactions set category = ${category}, category_source = 'rule'
    where id <> ${id} and lower(trim(counterparty)) = ${name} and (amount < 0) = ${out}
      and (category is null or (${oldCat}::text is not null and category = ${oldCat}::text))
    returning id`;
  return rows.length;
}

// Geleerde regels toepassen op nog niet ingedeelde boekingen (na import).
export async function applyCategoryRules() {
  await sql`
    update transactions t set category = r.category, category_source = 'rule'
    from category_rules r
    where t.category is null and t.counterparty is not null
      and lower(trim(t.counterparty)) || '|' || (case when t.amount < 0 then 'out' else 'in' end) = r.key
  `;
}

// --- Automatisch indelen --------------------------------------------------

export async function uncategorizedForAuto(limit = 300) {
  return await sql`
    select id, counterparty, description, amount from transactions
    where category is null and amount <> 0
    order by tx_date desc, id desc limit ${limit}`;
}

// Eerder ingedeelde boekingen (handmatig of via regel) als voorbeeld voor nieuwe.
export async function categorizedHistory() {
  return await sql`
    select counterparty, description, amount, category from transactions
    where category is not null and category_source in ('manual', 'rule') and counterparty is not null`;
}

// Zet rubrieken in één keer; raakt alleen boekingen die nog geen rubriek hebben.
export async function applyAutoCategories(ids, cats, source) {
  if (!ids.length) return 0;
  const rows = await sql`
    update transactions t set category = u.c, category_source = ${source}
    from unnest(${ids}::bigint[], ${cats}::text[]) as u(id, c)
    where t.id = u.id and t.category is null
    returning t.id`;
  return rows.length;
}

export async function getTransaction(id) {
  const r = await sql`select id, counterparty, description, amount, category from transactions where id = ${id}`;
  return r[0] || null;
}

// Boekingen van dezelfde tegenpartij en richting die nog open zijn of een AI-voorstel hebben.
export async function openOrAiSameCounterparty(counterparty, out, excludeId) {
  return await sql`
    select id, description, category, category_source from transactions
    where id <> ${excludeId} and lower(trim(counterparty)) = ${counterparty.trim().toLowerCase()}
      and (amount < 0) = ${out} and (category is null or category_source = 'ai')`;
}

// Zet rubrieken voor open boekingen én AI-voorstellen (handmatige indelingen blijven ongemoeid).
export async function applyApproved(ids, cats) {
  if (!ids.length) return 0;
  const rows = await sql`
    update transactions t set category = u.c, category_source = 'rule'
    from unnest(${ids}::bigint[], ${cats}::text[]) as u(id, c)
    where t.id = u.id and (t.category is null or t.category_source = 'ai')
    returning t.id`;
  return rows.length;
}

// --- Verwachte boekingen ----------------------------------------------------

export async function expectedItems(year) {
  return await sql`
    select id, to_char(exp_date, 'YYYY-MM-DD') as exp_date, label, amount, direction, category,
           vat_mode, vat_rate, account
    from expected_items where extract(year from exp_date) = ${year}
    order by exp_date, id`;
}

export async function addExpected(i) {
  const r = await sql`
    insert into expected_items (exp_date, label, amount, direction, category, vat_mode, vat_rate, account)
    values (${i.exp_date}, ${i.label}, ${i.amount}, ${i.direction}, ${i.category}, ${i.vat_mode}, ${i.vat_rate}, ${i.account || null})
    returning id`;
  return r[0].id;
}

export async function deleteExpected(id) {
  await sql`delete from expected_items where id = ${id}`;
}
