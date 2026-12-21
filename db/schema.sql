-- Documents: één rij per verwerkte bon/factuur (per bijlage).
create table if not exists documents (
  id              bigint generated always as identity primary key,
  sent_at         timestamptz,                       -- moment van versturen naar Basecone
  doc_date        date,                              -- factuurdatum (uit OCR), null indien onbekend
  amount          numeric(12,2),                     -- totaalbedrag (incl. btw)
  vat             numeric(12,2),                     -- btw-bedrag
  currency        text default 'EUR',
  vendor          text,                              -- leverancier/winkel
  source          text not null,                     -- 'foto' | 'email-factuur'
  subject         text,                              -- onderwerp van de bron-mail (indien van toepassing)
  from_address    text,                              -- afzender van de bron-mail
  to_address      text,                              -- Basecone-adres waarheen verstuurd
  message_id      text unique,                       -- idempotentiesleutel; null bij handmatige upload
  basecone_status text,                              -- 'sent' | 'error'
  attachment_name text,
  attachment_url  text,
  ocr_raw         jsonb,                             -- ruwe OCR-respons voor debugging
  matched_tx_id   text,                              -- optioneel: koppeling aan banktransactie
  created_at      timestamptz not null default now()
);

create index if not exists documents_doc_date_idx on documents (doc_date);
create index if not exists documents_amount_idx   on documents (amount);

-- Transactions: regels uit een bankafschrift (CSV-import), voor volledigheidscontrole.
create table if not exists transactions (
  id             bigint generated always as identity primary key,
  tx_date        date not null,                     -- transactiedatum
  amount         numeric(12,2) not null,            -- negatief = uitgave (Af), positief = bij
  currency       text default 'EUR',
  counterparty   text,                              -- naam tegenpartij
  description     text,                             -- omschrijving/mededeling
  source_file    text,                              -- bestandsnaam van het afschrift
  fingerprint    text unique,                       -- idempotentie bij her-upload
  matched_doc_id bigint references documents (id),  -- gekoppelde bon/factuur
  created_at     timestamptz not null default now()
);

-- receipt_status: 'open' (bon nodig) | 'suggested_none' (voorgesteld: geen bon) | 'none_needed' (geen bon nodig)
alter table transactions add column if not exists receipt_status text not null default 'open';

-- match_diff: bij handmatige koppeling weggeschreven verschil (bedrag tx - bedrag bon).
alter table documents add column if not exists match_diff numeric(12,2);

create index if not exists transactions_tx_date_idx        on transactions (tx_date);
create index if not exists transactions_amount_idx         on transactions (amount);
create index if not exists transactions_receipt_status_idx on transactions (receipt_status);

-- Archief: het originele bestand wordt in de database bewaard zodat het lokale
-- sync-script het naar de iCloud-map kan schrijven (Vercel kan niet naar je Mac schrijven).
alter table documents add column if not exists file_data    bytea;
alter table documents add column if not exists file_type    text;
alter table documents add column if not exists archived_at  timestamptz;  -- null = nog niet in de map gezet
alter table documents add column if not exists archive_name text;         -- bestandsnaam in de map

create index if not exists documents_unarchived_idx on documents (id) where archived_at is null and file_data is not null;

-- Voortgang van de inbox-scan: laatst verwerkte IMAP-UID per map.
create table if not exists mail_state (
  key         text primary key,
  uidvalidity bigint,
  last_uid    bigint not null default 0,
  updated_at  timestamptz not null default now()
);

-- W&V per bankrekening: eigen rekening en rubriek per boeking.
alter table transactions add column if not exists account         text;   -- eigen rekening (IBAN/rekeningnr), genormaliseerd
alter table transactions add column if not exists category        text;   -- W&V-rubriek (zie lib/categories.js), null = niet ingedeeld
alter table transactions add column if not exists category_source text;   -- 'manual' | 'rule'
create index if not exists transactions_account_idx on transactions (account);

-- Geleerde indeling: tegenpartij (lowercase, getrimd) -> rubriek.
create table if not exists category_rules (
  key      text primary key,
  category text not null
);

-- Leesbare naam per rekening (bv. 'Holding', 'Werkmaatschappij').
create table if not exists bank_accounts (
  account text primary key,
  label   text
);

-- Verwachte boekingen voor de vpb-/btw-prognose (vervallen zodra de bankdata voorbij hun datum loopt).
create table if not exists expected_items (
  id bigint generated always as identity primary key,
  exp_date date not null, label text not null, amount numeric(12,2) not null,
  direction text not null,            -- 'in' | 'out'
  category text not null,             -- W&V-rubriek
  vat_mode text not null default 'excl',  -- 'excl' | 'incl' | 'none'
  vat_rate numeric(4,1) not null default 21,
  account text,                       -- null = alle rekeningen
  created_at timestamptz not null default now()
);
