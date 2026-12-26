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

export { sql };

// Insert een document, idempotent op message_id.
// Bij handmatige upload is message_id null -> Postgres staat meerdere nulls toe,
// dus die worden altijd geregistreerd. Bij mail voorkomt de unieke key dubbels.
export async function logDocument(d) {
  const rows = await sql`
    insert into documents (
      sent_at, doc_date, amount, vat, currency, vendor, source,
      subject, from_address, to_address, message_id, basecone_status,
      attachment_name, attachment_url, ocr_raw, file_data, file_type,
      entity_id, category, invoice_number, due_date, file_hash, doc_kind
    ) values (
      now(), ${d.doc_date}, ${d.amount}, ${d.vat}, ${d.currency || 'EUR'},
      ${d.vendor}, ${d.source}, ${d.subject}, ${d.from_address}, ${d.to_address},
      ${d.message_id}, ${d.basecone_status}, ${d.attachment_name},
      ${d.attachment_url}, ${d.ocr_raw ? JSON.stringify(d.ocr_raw) : null},
      ${d.file_base64 ? '\\x' + Buffer.from(d.file_base64, 'base64').toString('hex') : null}::bytea,
      ${d.file_type || null},
      ${d.entity_id || null}, ${d.category || null}, ${d.invoice_number || null}, ${d.due_date || null},
      ${d.file_hash || null}, ${d.doc_kind || 'inkoop'}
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
    where archived_at is null and file_data is not null and coalesce(basecone_status, '') <> 'dubbel'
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
    select id, doc_date, amount, vendor, attachment_name, invoice_number
    from documents
    where matched_tx_id is null and amount is not null and coalesce(doc_kind, 'inkoop') <> 'overig'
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
// multi=true markeert het document als termijnfactuur: het mag dan aan meerdere boekingen hangen
// (matched_tx_id houdt de eerste boeking vast; elke boeking wijst via matched_doc_id naar het document).
export async function linkManual(docId, txId, multi = false) {
  if (multi) await sql`update documents set multi = true where id = ${docId}`;
  const d = await sql`select amount, multi from documents where id = ${docId}`;
  const t = await sql`select amount from transactions where id = ${txId}`;
  if (!d[0] || !t[0]) return null;
  await sql`update transactions set matched_doc_id = ${docId} where id = ${txId}`;
  if (d[0].multi) {
    await sql`update documents set matched_tx_id = coalesce(matched_tx_id, ${String(txId)}), match_diff = null where id = ${docId}`;
    return { diff: 0, multi: true };
  }
  const diff = Math.round((Math.abs(Number(t[0].amount)) - Math.abs(Number(d[0].amount))) * 100) / 100;
  await sql`update documents set matched_tx_id = ${String(txId)}, match_diff = ${diff} where id = ${docId}`;
  return { diff };
}

// Koppeling losmaken vanaf de bon-kant (bij een termijnfactuur: alle boekingen).
export async function unlinkByDoc(docId) {
  await sql`update transactions set matched_doc_id = null where matched_doc_id = ${docId}`;
  await sql`update documents set matched_tx_id = null, match_diff = null where id = ${docId}`;
}

// Koppeling losmaken vanaf de transactie-kant. Een termijnfactuur blijft aan zijn andere boekingen hangen.
export async function unlinkByTx(txId) {
  const t = await sql`select matched_doc_id from transactions where id = ${txId}`;
  await sql`update transactions set matched_doc_id = null where id = ${txId}`;
  const docId = t[0]?.matched_doc_id;
  if (docId) {
    const rest = await sql`select min(id) as id from transactions where matched_doc_id = ${docId}`;
    await sql`update documents set matched_tx_id = ${rest[0]?.id != null ? String(rest[0].id) : null}, match_diff = null where id = ${docId}`;
  }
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
    select id, doc_date, amount, vendor, attachment_name, source, multi
    from documents
    where matched_tx_id is null or multi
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
           t.receipt_status, t.matched_doc_id, (case when d.multi then round(d.vat * abs(t.amount) / nullif(abs(d.amount), 0), 2) else d.vat end) as doc_vat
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
  // Alle rekeningen: geregistreerde + rekeningen die alleen in boekingen voorkomen (nog niet toegewezen).
  return await sql`
    select coalesce(b.account, x.account) as account, b.label, coalesce(b.kind, 'betaal') as kind,
           b.entity_id, coalesce(x.n, 0)::int as n
    from bank_accounts b
    full join (select account, count(*) as n from transactions group by account) x on x.account = b.account
    order by 1 nulls last
  `;
}

export async function entities() {
  return await sql`select id, name, kind, kvk, btw_nummer, aliases from entities order by id`;
}

export async function addEntity(name, kind) {
  const r = await sql`insert into entities (name, kind) values (${name}, ${kind}) returning id`;
  return r[0].id;
}

export async function updateEntity(id, name, kvk, btw, aliases) {
  await sql`update entities set name = ${name}, kvk = ${kvk || null}, btw_nummer = ${btw || null}, aliases = ${aliases || null} where id = ${id}`;
}

// Rekening aanmaken/bijwerken (administratie + type + naam).
export async function upsertBankAccount(account, label, kind, entityId) {
  await sql`
    insert into bank_accounts (account, label, kind, entity_id)
    values (${account}, ${label || null}, ${kind || 'betaal'}, ${entityId || null})
    on conflict (account) do update set label = excluded.label, kind = excluded.kind, entity_id = excluded.entity_id`;
}

// Beginsaldo van een rekening: alleen overschrijven als dit afschrift verder teruggaat dan wat er al stond.
export async function setOpeningBalance(account, date, balance) {
  await sql`update bank_accounts set opening_balance = ${balance}, opening_date = ${date}
            where account = ${account} and (opening_date is null or opening_date >= ${date})`;
}

// Dubbelcontrole bij binnenkomst: zelfde bestand, of zelfde bedrag + datum bij (ongeveer) dezelfde leverancier.
export async function findDocByHash(hash) {
  const r = await sql`select id from documents where file_hash = ${hash} order by id limit 1`;
  return r[0]?.id || null;
}
export async function findSimilarDocs(amount, docDate) {
  if (amount == null || !docDate) return [];
  return await sql`select id, vendor, invoice_number, attachment_name from documents
                   where abs(amount) = abs(${amount}::numeric) and doc_date = ${docDate} and coalesce(doc_kind, 'inkoop') <> 'overig' order by id`;
}

// Rekening vastleggen zonder bestaande instellingen te overschrijven (bij import).
export async function ensureBankAccount(account) {
  await sql`insert into bank_accounts (account) values (${account}) on conflict (account) do nothing`;
}

export async function countUnassigned() {
  const r = await sql`select count(*)::int as n from transactions where account is null`;
  return r[0].n;
}

// Boekingen zonder rekening aan een rekening hangen (oude uploads zonder rekeningnummer).
export async function assignNullTransactions(account) {
  const r = await sql`update transactions set account = ${account} where account is null returning id`;
  return r.length;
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
export async function plTransactions(account, year, entity = '') {
  // entity: '' = alle administraties, '__none__' = niet toegewezen, anders het id.
  return await sql`
    select t.id, to_char(t.tx_date, 'YYYY-MM-DD') as tx_date, t.amount, t.counterparty, t.description,
           t.receipt_status, t.matched_doc_id, t.account, t.category, t.category_source, (case when d.multi then round(d.vat * abs(t.amount) / nullif(abs(d.amount), 0), 2) else d.vat end) as doc_vat
    from transactions t left join documents d on d.id = t.matched_doc_id
    where t.amount <> 0 and extract(year from t.tx_date) = ${year}
      and (${account}::text = '' or (${account}::text = '__none__' and t.account is null) or t.account = ${account}::text)
      and (${entity}::text = ''
           or (${entity}::text = '__none__' and not exists (select 1 from bank_accounts b where b.account = t.account and b.entity_id is not null))
           or exists (select 1 from bank_accounts b where b.account = t.account and b.entity_id::text = ${entity}::text))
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
           vat_mode, vat_rate, account, entity_id
    from expected_items where extract(year from exp_date) = ${year}
    order by exp_date, id`;
}

export async function addExpected(i) {
  const r = await sql`
    insert into expected_items (exp_date, label, amount, direction, category, vat_mode, vat_rate, account, entity_id)
    values (${i.exp_date}, ${i.label}, ${i.amount}, ${i.direction}, ${i.category}, ${i.vat_mode}, ${i.vat_rate}, ${i.account || null}, ${i.entity_id || null})
    returning id`;
  return r[0].id;
}

export async function deleteExpected(id) {
  await sql`delete from expected_items where id = ${id}`;
}

// --- Inkoop: toewijzing van facturen aan administratie en rubriek ---------------

export async function vendorRule(vendor) {
  if (!vendor) return null;
  const r = await sql`select entity_id, category from vendor_rules where key = ${vendor.trim().toLowerCase()}`;
  return r[0] || null;
}

export async function entitiesForMatch() {
  return await sql`select id, name, aliases from entities order by id`;
}

// Leer leverancier -> rubriek (+ administratie) van facturen die al aan een bankboeking hangen,
// en pas bekende regels toe op nog niet toegewezen facturen.
export async function syncVendorRules() {
  await sql`
    insert into vendor_rules (key, entity_id, category)
    select lower(trim(d.vendor)), b.entity_id, t.category
    from documents d
    join transactions t on t.id::text = d.matched_tx_id
    join bank_accounts b on b.account = t.account
    where d.vendor is not null and t.category is not null and t.category <> 'btw'
    group by 1, 2, 3
    on conflict (key) do nothing`;
  await sql`
    update documents d set category = r.category, entity_id = coalesce(d.entity_id, r.entity_id)
    from vendor_rules r
    where d.matched_tx_id is null and d.category is null and d.vendor is not null and lower(trim(d.vendor)) = r.key
      and coalesce(d.doc_kind, 'inkoop') = 'inkoop'`;
  await sql`
    update documents d set paid_by = r.paid_by
    from vendor_rules r
    where d.matched_tx_id is null and d.paid_by is null and r.paid_by is not null and d.vendor is not null and lower(trim(d.vendor)) = r.key`;
}

// Factuur privé betaald (schuld aan DGA, rekening 2400) of weer zakelijk (open crediteur). Geldt voor alle
// nog niet aan een bankboeking gekoppelde facturen van dezelfde leverancier en onthoudt de keuze voor nieuwe.
export async function setPaidBy(id, paidBy) {
  const val = paidBy === 'prive' ? 'prive' : null;
  const d = await sql`select vendor, category, entity_id from documents where id = ${id}`;
  const vendor = d[0]?.vendor;
  if (!vendor) { await sql`update documents set paid_by = ${val} where id = ${id}`; return 1; }
  const key = vendor.trim().toLowerCase();
  if (d[0].category) {
    await sql`insert into vendor_rules (key, entity_id, category, paid_by) values (${key}, ${d[0].entity_id || null}, ${d[0].category}, ${val})
              on conflict (key) do update set paid_by = excluded.paid_by`;
  } else {
    await sql`update vendor_rules set paid_by = ${val} where key = ${key}`;
  }
  const r = await sql`update documents set paid_by = ${val} where matched_tx_id is null and (id = ${id} or lower(trim(vendor)) = ${key}) returning id`;
  return r.length;
}

export async function inkoopDocuments(year) {
  return await sql`
    select d.id, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date, d.created_at, d.amount, d.vat, d.vendor, d.invoice_number,
           d.attachment_name, d.source, d.entity_id, d.category, d.paid_by, coalesce(d.doc_kind, 'inkoop') as doc_kind, d.matched_tx_id, (d.file_data is not null) as has_file,
           (select b.entity_id from transactions t join bank_accounts b on b.account = t.account where t.id::text = d.matched_tx_id) as tx_entity,
           (select t.category from transactions t where t.id::text = d.matched_tx_id) as tx_category
    from documents d
    where extract(year from coalesce(d.doc_date, d.created_at)) = ${year}
    order by coalesce(d.doc_date, d.created_at) desc, d.id desc`;
}

// Wijs een factuur toe; met remember ook de leverancier onthouden en gelijke ongeboekte facturen meenemen.
export async function assignDocument(id, { entity_id, category, doc_kind, remember }) {
  const kind = doc_kind === 'overig' ? 'overig' : 'inkoop';
  await sql`update documents set entity_id = ${entity_id || null}, category = ${category || null}, doc_kind = ${kind} where id = ${id}`;
  const d = await sql`select vendor from documents where id = ${id}`;
  const vendor = d[0]?.vendor;
  let more = 0;
  if (remember && vendor && category && kind === 'inkoop') {
    const key = vendor.trim().toLowerCase();
    await sql`insert into vendor_rules (key, entity_id, category) values (${key}, ${entity_id || null}, ${category})
              on conflict (key) do update set entity_id = excluded.entity_id, category = excluded.category`;
    const r = await sql`update documents set category = ${category}, entity_id = coalesce(entity_id, ${entity_id || null})
              where id <> ${id} and matched_tx_id is null and category is null and lower(trim(vendor)) = ${key}
                and coalesce(doc_kind, 'inkoop') = 'inkoop' returning id`;
    more = r.length;
  }
  return more;
}

// ---- Bestand achteraf aan een bestaand document hangen (documenten van vóór de bestandsopslag) ----
export async function docsWithoutFile() {
  return await sql`select id, attachment_name, amount, to_char(doc_date, 'YYYY-MM-DD') as doc_date, vendor from documents where file_data is null`;
}
export async function attachFile(id, base64, fileType, hash) {
  const r = await sql`update documents set file_data = ${'\\x' + Buffer.from(base64, 'base64').toString('hex')}::bytea, file_type = ${fileType}, file_hash = ${hash}
                      where id = ${id} and file_data is null returning id`;
  return r.length > 0;
}

// ---- Document opnieuw lezen (OCR mislukte bij binnenkomst): alleen gevonden velden overschrijven ----
export async function updateDocFields(id, f, entityId, category) {
  const r = await sql`
    update documents set
      amount = coalesce(${f.amount}, amount), vat = coalesce(${f.vat}, vat), vendor = coalesce(${f.vendor}, vendor),
      doc_date = coalesce(${f.doc_date}::date, doc_date), invoice_number = coalesce(${f.invoice_number}, invoice_number),
      due_date = coalesce(${f.due_date}::date, due_date), ocr_raw = ${JSON.stringify(f)}::jsonb,
      entity_id = coalesce(entity_id, ${entityId || null}), category = coalesce(category, ${category || null})
    where id = ${id} returning id`;
  return r.length > 0;
}
