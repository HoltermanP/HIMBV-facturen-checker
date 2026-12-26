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

-- Boekhoudpakket stap 1: administraties (BV's) en bankrekeningen per administratie.
create table if not exists entities (
  id         int generated always as identity primary key,
  name       text not null,
  kind       text not null,          -- 'werkmaatschappij' | 'holding'
  kvk        text,
  btw_nummer text,
  created_at timestamptz not null default now()
);
alter table bank_accounts add column if not exists entity_id int references entities (id);
alter table bank_accounts add column if not exists kind text not null default 'betaal';   -- 'betaal' | 'spaar'
alter table expected_items add column if not exists entity_id int references entities (id);

-- Boekhoudpakket stap 2-6: grootboek, inkoop, verkoop, afsluiting.
alter table documents add column if not exists entity_id      int references entities (id);
alter table documents add column if not exists category       text;                -- rubriek (inkoopfactuur zonder bankkoppeling)
alter table documents add column if not exists doc_kind       text default 'inkoop';
alter table documents add column if not exists paid_by        text;
alter table documents add column if not exists invoice_number text;
alter table documents add column if not exists due_date       date;
alter table transactions add column if not exists sales_invoice_id bigint;
alter table entities add column if not exists aliases text;                          -- komma-gescheiden namen waarmee facturen aan deze BV herkend worden

create table if not exists vendor_rules (key text primary key, entity_id int, category text not null);
alter table vendor_rules add column if not exists paid_by text;
alter table documents add column if not exists file_hash text;                      -- sha256 van het bestand (dubbelcontrole)
alter table bank_accounts add column if not exists opening_balance numeric(14,2);    -- beginsaldo uit het oudste afschrift
alter table bank_accounts add column if not exists opening_date date;

create table if not exists manual_entries (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  entry_date date not null, description text not null,
  kind text not null default 'manual',       -- 'manual' | 'opening' | 'vpb'
  created_at timestamptz not null default now()
);
create table if not exists manual_lines (
  entry_id bigint not null references manual_entries (id) on delete cascade,
  account text not null, debit numeric(12,2) not null default 0, credit numeric(12,2) not null default 0
);

create table if not exists customers (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  name text not null, address text, postcode_city text, kvk text, btw_nummer text, email text,
  payment_days int not null default 30
);
create table if not exists sales_invoices (
  id bigint generated always as identity primary key,
  entity_id int not null references entities (id),
  number text not null, customer_id bigint references customers (id),
  invoice_date date not null, due_date date not null,
  status text not null default 'concept',    -- 'concept' | 'verstuurd'
  notes text, created_at timestamptz not null default now(), sent_at timestamptz,
  unique (entity_id, number)
);
create table if not exists sales_invoice_lines (
  id bigint generated always as identity primary key,
  invoice_id bigint not null references sales_invoices (id) on delete cascade,
  description text not null, qty numeric(10,2) not null default 1,
  unit_price numeric(12,2) not null, vat_rate numeric(4,1) not null default 21
);
create table if not exists closings (
  entity_id int not null references entities (id), period text not null,   -- 'YYYY' of 'YYYY-Q1'
  closed_at timestamptz not null default now(), note text, primary key (entity_id, period)
);

-- Termijnfactuur: één factuur die in meerdere betalingen wordt voldaan (bv. jaarfactuur managementfee).
-- Zo'n document mag aan meerdere boekingen hangen; grootboek en btw rekenen dan per betaling (btw naar rato).
alter table documents add column if not exists multi boolean not null default false;
