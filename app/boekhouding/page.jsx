'use client';

import { useEffect, useState } from 'react';
import { openDoc } from '../../lib/open-doc.js';

const docLink = { color: '#1d4ed8', cursor: 'pointer', textDecoration: 'underline' };
let SECRET = ''; // token voor het openen van facturen vanuit de tabellen

const eur = (n) => (n == null ? '' : Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const cell = (n) => (!n ? '–' : eur(n));
const dmy = (d) => String(d).slice(0, 10).split('-').reverse().join('-');
const fld = { padding: '8px 10px', borderRadius: 8, border: '1px solid #d0d5dd' };
const TABS = ['Balans', 'W&V', 'Btw-aangifte', 'Grootboek', 'Kostenanalyse', 'Activa', 'Journaalposten', 'Afsluiting'];

export default function Boekhouding() {
  const [secret, setSecret] = useState('');
  const [entity, setEntity] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [tab, setTab] = useState('Balans');
  const [account, setAccount] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => { setSecret(localStorage.getItem('INTAKE_SECRET') || ''); }, []);
  useEffect(() => { if (secret) load(); /* eslint-disable-next-line */ }, [secret, entity, year, account, tab === 'Kostenanalyse']);

  async function load() {
    try {
      const q = new URLSearchParams({ entity, year, ...(account ? { account } : {}), ...(tab === 'Kostenanalyse' ? { view: 'costs' } : {}) });
      const res = await fetch(`/api/books?${q}`, { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || `Laden faalde (${res.status})`); else { setData(d); setError(null); }
    } catch (e) { setError(String(e.message || e)); }
  }
  async function post(body) {
    const res = await fetch('/api/books', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setError(j.error || `Opslaan faalde (${res.status})`); return false; }
    setError(null); await load(); return true;
  }

  SECRET = secret;
  const years = [0, 1, 2].map((i) => String(new Date().getFullYear() - i));
  const needEntity = (tab === 'Journaalposten' || tab === 'Afsluiting' || tab === 'Btw-aangifte') && !entity;

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>Boekhouding</h1>
          <p className="subtitle">Grootboek per administratie op basis van je bankboekingen, facturen en handboekingen.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a href="/inkoop" className="btn btn-outline btn-sm">Inkoop</a>
          <a href="/verkoop" className="btn btn-outline btn-sm">Verkoop</a>
          <a href="/wv" className="btn btn-outline btn-sm">Bank-W&amp;V</a>
          <a href="/administratie" className="btn btn-outline btn-sm">Administraties</a>
        </div>
      </div>
      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}

      <div className="card" style={{ marginTop: 14, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={entity} onChange={(e) => setEntity(e.target.value)} className="btn btn-outline">
          <option value="">Geconsolideerd (beide BV&apos;s)</option>
          {(data?.entities || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <select value={year} onChange={(e) => setYear(e.target.value)} className="btn btn-outline">{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        <div className="tabs">{TABS.map((t) => <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{t}</button>)}</div>
      </div>

      {data && needEntity && <p className="subtitle" style={{ marginTop: 16 }}>Kies hierboven een administratie: dit onderdeel geldt per BV.</p>}
      {data && !needEntity && (
        <>
          {tab === 'Balans' && <Balans d={data} />}
          {tab === 'W&V' && <PL d={data} />}
          {tab === 'Btw-aangifte' && <Vat d={data} />}
          {tab === 'Grootboek' && <Ledger d={data} account={account} setAccount={setAccount} />}
          {tab === 'Kostenanalyse' && <Costs d={data} />}
          {tab === 'Activa' && <Assets d={data} />}
          {tab === 'Journaalposten' && <Journal d={data} post={post} entity={entity} />}
          {tab === 'Afsluiting' && <Closing d={data} post={post} entity={entity} year={year} />}
        </>
      )}
    </main>
  );
}

function Balans({ d }) {
  const b = d.balance;
  const Rows = ({ rows }) => rows.map((r) => <tr key={r.code}><td className="wrap">{r.code.startsWith('B:') ? '' : r.code + ' '}{r.name}</td><td className="num-cell">{eur(r.amount)}</td></tr>);
  return (
    <>
      <p className="subtitle" style={{ margin: '14px 0 8px' }}>Balans per {dmy(b.asOf)}{d.consolidated ? ' · geconsolideerd' : ''}</p>
      {Math.abs(b.check) > 0.01 && <p style={{ color: '#b42318' }}>⚠ Balans sluit niet (verschil € {eur(b.check)}). Controleer de handboekingen.</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Activa</th><th style={{ textAlign: 'right' }}>€</th></tr></thead><tbody>
          <Rows rows={b.assets} />
          <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Totaal activa</td><td className="num-cell">{eur(b.totalAssets)}</td></tr>
        </tbody></table></div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Passiva</th><th style={{ textAlign: 'right' }}>€</th></tr></thead><tbody>
          <tr><td colSpan={2} style={{ fontWeight: 600, color: '#667085' }}>Eigen vermogen</td></tr>
          <Rows rows={b.equity} />
          <tr><td>Resultaat voorgaande jaren</td><td className="num-cell">{eur(b.priorResult)}</td></tr>
          <tr><td>Resultaat lopend boekjaar (na vpb)</td><td className="num-cell">{eur(b.currentResult)}</td></tr>
          <tr><td style={{ fontWeight: 600 }}>Totaal eigen vermogen</td><td className="num-cell">{eur(b.totalEquity)}</td></tr>
          <tr><td colSpan={2} style={{ fontWeight: 600, color: '#667085' }}>Schulden</td></tr>
          <Rows rows={b.liabilities} />
          <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Totaal passiva</td><td className="num-cell">{eur(b.totalPassiva)}</td></tr>
        </tbody></table></div>
      </div>
      <p style={{ color: '#667085', fontSize: 13, marginTop: 10 }}>
        Zonder beginbalans kloppen banksaldo, vorderingen en schulden alleen over de periode waarvoor je boekingen hebt. Voer de balans per 1 januari in via Journaalposten (soort: Beginbalans); een negatieve schuld of een afwijkend banksaldo wijst daarop.
      </p>
    </>
  );
}

function PL({ d }) {
  const p = d.pl;
  const Rows = ({ rows }) => rows.map((r) => <tr key={r.code}><td className="wrap" style={{ paddingLeft: 24 }}>{r.code} {r.name}</td><td className="num-cell">{eur(r.amount)}</td></tr>);
  return (
    <>
      <p className="subtitle" style={{ margin: '14px 0 8px' }}>Winst- en verliesrekening {dmy(p.from)} t/m {dmy(p.to)} (op factuurdatum, excl. btw){d.consolidated ? ' · geconsolideerd' : ''}</p>
      <div className="table-wrap"><table className="tbl"><tbody>
        <tr className="row-suggested"><td colSpan={2} style={{ fontWeight: 700 }}>Opbrengsten</td></tr><Rows rows={p.revenue} />
        <tr><td style={{ fontWeight: 700 }}>Totaal opbrengsten</td><td className="num-cell">{eur(p.totalRevenue)}</td></tr>
        <tr className="row-suggested"><td colSpan={2} style={{ fontWeight: 700 }}>Kosten</td></tr><Rows rows={p.expenses.filter((x) => x.code !== '4990')} />
        <tr><td style={{ fontWeight: 700 }}>Resultaat voor belasting</td><td className="num-cell">{eur(p.resultBeforeTax)}</td></tr>
        <tr><td style={{ paddingLeft: 24 }}>4990 Vennootschapsbelasting</td><td className="num-cell">{eur(p.expenses.find((x) => x.code === '4990')?.amount || 0)}</td></tr>
        <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Resultaat na belasting</td><td className="num-cell">{eur(p.result)}</td></tr>
      </tbody></table></div>
      {d.consolidated && <p style={{ color: '#667085', fontSize: 13 }}>Managementvergoeding tussen de BV&apos;s is weggelaten (valt tegen elkaar weg){Math.abs(p.intercompany) > 0.01 ? `; verschil tussen ontvangen en betaald: € ${eur(p.intercompany)}` : ''}.</p>}
    </>
  );
}

function Vat({ d }) {
  return (
    <>
      <p className="subtitle" style={{ margin: '14px 0 8px' }}>Btw-aangifte {d.year} per kwartaal, op factuurdatum. Bedragen exclusief btw; btw uit gekoppelde facturen, anders 21% geschat.</p>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>Rubriek</th>{d.vat.map((q) => <th key={q.q} style={{ textAlign: 'right' }}>Q{q.q}{q.closed ? '' : ' (lopend)'}</th>)}</tr></thead>
        <tbody>
          <tr><td>1a Leveringen/diensten 21% — omzet</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q['1a'].base)}</td>)}</tr>
          <tr><td style={{ paddingLeft: 24 }}>btw</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q['1a'].vat)}</td>)}</tr>
          <tr><td>1b Leveringen/diensten 9% — omzet</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q['1b'].base)}</td>)}</tr>
          <tr><td style={{ paddingLeft: 24 }}>btw</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q['1b'].vat)}</td>)}</tr>
          <tr><td>1e Overige 0% / vrijgesteld — omzet</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q['1e'].base)}</td>)}</tr>
          <tr><td>5b Voorbelasting</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{cell(q.voorbelasting)}</td>)}</tr>
          <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Te betalen (+) / terug te vragen (−)</td>{d.vat.map((q) => <td key={q.q} className="num-cell">{eur(q.totalDue)}</td>)}</tr>
        </tbody></table></div>
      <p style={{ color: '#667085', fontSize: 13, marginTop: 8 }}>Verlegde btw, intracommunautaire en buitenlandse leveringen worden nog niet apart herkend; controleer die handmatig voordat je aangifte doet.</p>
    </>
  );
}

function Ledger({ d, account, setAccount }) {
  return (
    <>
      <div style={{ margin: '14px 0 8px', display: 'flex', gap: 10, alignItems: 'center' }}>
        <select value={account} onChange={(e) => setAccount(e.target.value)} className="btn btn-outline" style={{ maxWidth: 420 }}>
          <option value="">Proefbalans (alle rekeningen)</option>
          {d.trial.map((t) => <option key={t.code} value={t.code}>{t.code.startsWith('B:') ? '' : t.code + ' '}{t.name}</option>)}
        </select>
      </div>
      {!account ? (
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Rekening</th><th style={{ textAlign: 'right' }}>Debet</th><th style={{ textAlign: 'right' }}>Credit</th><th style={{ textAlign: 'right' }}>Saldo</th></tr></thead><tbody>
          {d.trial.map((t) => <tr key={t.code} style={{ cursor: 'pointer' }} onClick={() => setAccount(t.code)}><td>{t.code.startsWith('B:') ? '' : t.code + ' '}{t.name}</td><td className="num-cell">{cell(t.debit)}</td><td className="num-cell">{cell(t.credit)}</td><td className="num-cell">{eur(t.saldo)}</td></tr>)}
          <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Totaal</td><td className="num-cell">{eur(d.trial.reduce((s, t) => s + t.debit, 0))}</td><td className="num-cell">{eur(d.trial.reduce((s, t) => s + t.credit, 0))}</td><td /></tr>
        </tbody></table></div>
      ) : (
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Datum</th><th>Omschrijving</th><th>Bron</th><th style={{ textAlign: 'right' }}>Debet</th><th style={{ textAlign: 'right' }}>Credit</th><th style={{ textAlign: 'right' }}>Saldo</th></tr></thead><tbody>
          {(d.ledger || []).map((r, i) => <tr key={i}><td className="nowrap">{dmy(r.date)}</td><td className="wrap">{r.doc ? <span style={docLink} title="Factuur bekijken" onClick={() => openDoc(r.doc, SECRET)}>{r.desc}</span> : r.desc}</td><td>{r.src}</td><td className="num-cell">{cell(r.debit)}</td><td className="num-cell">{cell(r.credit)}</td><td className="num-cell">{eur(r.saldo)}</td></tr>)}
        </tbody></table></div>
      )}
    </>
  );
}

function Journal({ d, post, entity }) {
  const blank = () => ({ account: '', debit: '', credit: '' });
  const [f, setF] = useState({ date: `${d.year}-01-01`, description: '', kind: 'manual', lines: [blank(), blank()] });
  const deb = f.lines.reduce((s, l) => s + Number(String(l.debit).replace(',', '.') || 0), 0);
  const cre = f.lines.reduce((s, l) => s + Number(String(l.credit).replace(',', '.') || 0), 0);
  const upd = (i, k, v) => setF({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) });
  const mine = d.manual.filter((m) => String(m.entity) === String(entity));
  return (
    <>
      <h2 style={{ fontSize: 18, marginTop: 20 }}>Handboekingen</h2>
      <div className="table-wrap"><table className="tbl"><thead><tr><th>Datum</th><th>Omschrijving</th><th>Soort</th><th>Regels</th><th></th></tr></thead><tbody>
        {mine.length === 0 && <tr><td colSpan={5} style={{ color: '#667085' }}>Nog geen handboekingen.</td></tr>}
        {mine.map((m) => (
          <tr key={m.id}><td className="nowrap">{dmy(m.date)}</td><td className="wrap">{m.desc}</td><td>{m.kind === 'opening' ? 'Beginbalans' : m.kind === 'vpb' ? 'Vpb definitief' : 'Memoriaal'}</td>
            <td className="wrap" style={{ fontSize: 13 }}>{m.lines.map((l, i) => <div key={i}>{l.a.startsWith('B:') ? l.a : (d.accounts.find((a) => a.code === l.a)?.name || l.a)}: {l.d ? `D ${eur(l.d)}` : `C ${eur(l.c)}`}</div>)}</td>
            <td><button className="btn btn-outline btn-sm" onClick={() => confirm('Handboeking verwijderen?') && post({ action: 'manual_delete', id: m.id })}>✕</button></td></tr>
        ))}
      </tbody></table></div>

      <h2 style={{ fontSize: 18, marginTop: 24 }}>Nieuwe boeking</h2>
      <form className="card" onSubmit={async (ev) => {
        ev.preventDefault();
        const ok = await post({ action: 'manual_add', entity_id: Number(entity), date: f.date, description: f.description, kind: f.kind,
          lines: f.lines.map((l) => ({ account: l.account, debit: Number(String(l.debit).replace(',', '.') || 0), credit: Number(String(l.credit).replace(',', '.') || 0) })) });
        if (ok) setF({ ...f, description: '', lines: [blank(), blank()] });
      }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} style={fld} />
          <input required placeholder="Omschrijving (bv. Beginbalans 1-1-2026)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} style={{ ...fld, minWidth: 280 }} />
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} style={fld}>
            <option value="manual">Memoriaal</option><option value="opening">Beginbalans</option><option value="vpb">Definitieve vpb (vervangt de voorlopige)</option></select>
        </div>
        {f.lines.map((l, i) => (
          <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <select value={l.account} onChange={(e) => upd(i, 'account', e.target.value)} style={{ ...fld, minWidth: 320 }}>
              <option value="">Rekening…</option>{d.accounts.map((a) => <option key={a.code} value={a.code}>{a.code.startsWith('B:') ? '' : a.code + ' '}{a.name}</option>)}</select>
            <input inputMode="decimal" placeholder="Debet" value={l.debit} onChange={(e) => upd(i, 'debit', e.target.value)} style={{ ...fld, width: 120 }} />
            <input inputMode="decimal" placeholder="Credit" value={l.credit} onChange={(e) => upd(i, 'credit', e.target.value)} style={{ ...fld, width: 120 }} />
          </div>
        ))}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 6 }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setF({ ...f, lines: [...f.lines, blank()] })}>+ regel</button>
          <span style={{ color: Math.abs(deb - cre) < 0.005 ? '#027a48' : '#b42318', fontSize: 14 }}>Debet {eur(deb)} · Credit {eur(cre)}{Math.abs(deb - cre) < 0.005 ? ' ✓' : ` · verschil ${eur(deb - cre)}`}</span>
          <button className="btn btn-primary btn-sm" type="submit" disabled={Math.abs(deb - cre) > 0.005 || deb === 0}>Boeken</button>
        </div>
        <p style={{ color: '#667085', fontSize: 13, marginBottom: 0 }}>Beginbalans: boek per 1 januari de banksaldi, vorderingen en schulden (bijv. vpb 2025 te betalen op 2300 aan credit) en zet het verschil op 3100 Overige reserves.</p>
      </form>
    </>
  );
}

function Closing({ d, post, entity, year }) {
  const c = d.closing;
  if (!c) return null;
  const r = c.reserve;
  const periods = [year, ...[1, 2, 3, 4].map((q) => `${year}-Q${q}`)];
  return (
    <>
      <h2 style={{ fontSize: 18, marginTop: 20 }}>Controles</h2>
      <div className="card">
        {c.checks.map((x) => (
          <div key={x.key} style={{ display: 'flex', gap: 10, padding: '6px 0', alignItems: 'baseline' }}>
            <span>{x.ok ? '✅' : '⚠️'}</span>
            <div><div>{x.label}</div>{x.detail && <div style={{ fontSize: 13, color: '#b54708' }}>{x.detail} {x.link && <a href={x.link}>→ oplossen</a>}</div>}</div>
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 18, marginTop: 24 }}>Reserveringen (spaarrekening)</h2>
      <div className="table-wrap"><table className="tbl"><tbody>
        <tr><td>Btw afgesloten kwartalen, nog te betalen (rekening-courant Belastingdienst)</td><td className="num-cell">{eur(Math.max(r.btwOpen, 0))}</td></tr>
        <tr><td>Btw lopend kwartaal tot nu</td><td className="num-cell">{eur(Math.max(r.quarterToDate, 0))}</td></tr>
        <tr><td>Vennootschapsbelasting nog te betalen (voorziening min voorschotten)</td><td className="num-cell">{eur(Math.max(r.vpbReserve, 0))}</td></tr>
        <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Benodigde reservering</td><td className="num-cell">{eur(r.needed)}</td></tr>
        <tr><td>Saldo spaarrekening{r.hasSpaar ? '' : ' (geen spaarrekening gekoppeld aan deze administratie)'}</td><td className="num-cell">{eur(r.spaarSaldo)}</td></tr>
        <tr><td style={{ fontWeight: 700 }}>{r.gap >= 0 ? 'Overschot' : 'Tekort'}</td><td className="num-cell" style={{ color: r.gap >= 0 ? '#027a48' : '#b42318' }}>{eur(Math.abs(r.gap))}</td></tr>
      </tbody></table></div>

      <h2 style={{ fontSize: 18, marginTop: 24 }}>Perioden afsluiten</h2>
      <p className="subtitle" style={{ marginBottom: 8 }}>Een afgesloten periode accepteert geen nieuwe handboekingen meer. Bankboekingen en facturen blijven aanpasbaar; sluit pas af als de controles hierboven groen zijn.</p>
      <div className="card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {periods.map((p) => {
          const closed = c.closedPeriods.includes(p);
          return <button key={p} className={`btn btn-sm ${closed ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => post({ action: closed ? 'reopen' : 'close', entity_id: Number(entity), period: p })}>{closed ? '🔒 ' : ''}{p}{closed ? ' (heropenen)' : ' afsluiten'}</button>;
        })}
      </div>
    </>
  );
}

// Kosten per cluster > leverancier > soort, met vinkjes; de som van de selectie staat bovenaan.
function Costs({ d }) {
  const [open, setOpen] = useState({});
  const [sel, setSel] = useState({});
  const [acct, setAcct] = useState('');
  const [detail, setDetail] = useState(null);
  const items = (d.costs || []).filter((x) => !acct || x.account === acct);
  const tree = {};
  for (const x of items) {
    const c = (tree[x.cluster] ||= { total: 0, groups: {} });
    const g = (c.groups[x.group] ||= { total: 0, types: {} });
    const t = (g.types[x.type] ||= { total: 0, items: [] });
    for (const o of [c, g, t]) o.total = Math.round((o.total + x.amount) * 100) / 100;
    t.items.push(x);
  }
  const key = (...p) => p.join('›');
  const toggle = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const leafTotals = [];
  for (const [cn, c] of Object.entries(tree)) for (const [gn, g] of Object.entries(c.groups)) for (const [tn, t] of Object.entries(g.types)) leafTotals.push({ k: key(cn, gn, tn), cn, gn, tn, total: t.total, n: t.items.length });
  const selected = leafTotals.filter((l) => sel[l.k]);
  const selTotal = selected.reduce((s, l) => s + l.total, 0);
  const leavesOf = (prefix) => leafTotals.filter((l) => l.k === prefix || l.k.startsWith(prefix + '›'));
  const setBox = (prefix, on) => setSel((s) => { const n = { ...s }; for (const l of leavesOf(prefix)) n[l.k] = on; return n; });
  const state = (prefix) => { const ls = leavesOf(prefix); const k = ls.filter((l) => sel[l.k]).length; return k === 0 ? false : k === ls.length ? true : 'mixed'; };
  const Box = ({ prefix }) => <input type="checkbox" checked={state(prefix) === true} ref={(el) => { if (el) el.indeterminate = state(prefix) === 'mixed'; }} onChange={(e) => setBox(prefix, e.target.checked)} onClick={(e) => e.stopPropagation()} />;
  const total = items.reduce((s, x) => s + x.amount, 0);
  const accts = [...new Set((d.costs || []).map((x) => x.account))].sort();
  const row = (pad, k, label, amount, extra, boxKey, bold) => (
    <tr key={k} style={{ cursor: 'pointer', fontWeight: bold ? 600 : 400 }} onClick={() => toggle(k)}>
      <td style={{ paddingLeft: pad }}><Box prefix={boxKey} /> <span style={{ marginLeft: 6 }}>{open[k] ? '▾' : '▸'} {label}</span></td>
      <td className="num-cell">{extra}</td><td className="num-cell">{eur(amount)}</td>
    </tr>
  );
  return (
    <>
      <div style={{ margin: '14px 0 8px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <select value={acct} onChange={(e) => setAcct(e.target.value)} className="btn btn-outline">
          <option value="">Alle kostenrekeningen</option>
          {accts.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <button className="btn btn-outline" onClick={() => setOpen(Object.fromEntries(Object.keys(tree).map((c) => [c, true])))}>Alles inklappen tot clusters</button>
        <button className="btn btn-outline" onClick={() => setSel({})}>Selectie wissen</button>
        <div style={{ marginLeft: 'auto', padding: '8px 14px', borderRadius: 8, background: '#eef4ff', fontWeight: 600 }}>
          Selectie: {selected.length ? `${eur(selTotal)} (${selected.length} soorten)` : 'vink iets aan'} · Totaal: {eur(total)}
        </div>
      </div>
      <div className="table-wrap"><table className="tbl"><thead><tr><th>Cluster › leverancier › soort</th><th style={{ textAlign: 'right' }}>Boekingen</th><th style={{ textAlign: 'right' }}>Bedrag excl. btw</th></tr></thead><tbody>
        {Object.entries(tree).sort((a, b) => b[1].total - a[1].total).map(([cn, c]) => [
          row(8, key(cn), cn, c.total, '', key(cn), true),
          open[key(cn)] && Object.entries(c.groups).sort((a, b) => b[1].total - a[1].total).map(([gn, g]) => [
            row(32, key(cn, gn), gn, g.total, '', key(cn, gn), true),
            open[key(cn, gn)] && Object.entries(g.types).sort((a, b) => b[1].total - a[1].total).map(([tn, t]) => [
              row(60, key(cn, gn, tn), tn, t.total, t.items.length, key(cn, gn, tn), false),
              open[key(cn, gn, tn)] && [...t.items].sort((x, y) => (x.date < y.date ? 1 : -1)).map((x, i) => (
                <tr key={key(cn, gn, tn) + i} style={{ fontSize: 13, color: '#475467' }}>
                  <td style={{ paddingLeft: 90 }} className="wrap">{dmy(x.date)} · {x.doc ? <span style={docLink} title="Factuur bekijken" onClick={() => openDoc(x.doc, SECRET)}>{x.desc}</span> : x.desc}</td><td>{x.account} · {x.src}</td><td className="num-cell">{eur(x.amount)}</td>
                </tr>)),
            ]),
          ]),
        ])}
        <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Totaal kosten</td><td /><td className="num-cell">{eur(total)}</td></tr>
      </tbody></table></div>
      <p className="subtitle" style={{ marginTop: 8 }}>Klik op een regel om open te klappen. Bedragen zijn excl. btw, op factuurdatum (facturen) of bankdatum (pinbetalingen zonder factuur).</p>
    </>
  );
}

// Activastaat: bedrijfsmiddelen (rubriek Investering) met automatische afschrijving in 5 jaar.
function Assets({ d }) {
  const a = d.assets || [];
  const sum = (k) => a.reduce((s, x) => s + x[k], 0);
  return (
    <>
      <div className="table-wrap" style={{ marginTop: 14 }}><table className="tbl"><thead><tr><th>Aangeschaft</th><th>Omschrijving</th><th style={{ textAlign: 'right' }}>Aanschaf excl. btw</th><th style={{ textAlign: 'right' }}>Per maand</th><th style={{ textAlign: 'right' }}>Afgeschreven</th><th style={{ textAlign: 'right' }}>Boekwaarde</th></tr></thead><tbody>
        {a.length === 0 && <tr><td colSpan={6} style={{ color: '#667085' }}>Geen bedrijfsmiddelen. Zet een aankoop op rubriek "Investering / aanschaf bedrijfsmiddel" om hem te activeren.</td></tr>}
        {a.map((x, i) => <tr key={i}><td className="nowrap">{dmy(x.date)}</td><td className="wrap">{x.desc}</td><td className="num-cell">{eur(x.cost)}</td><td className="num-cell">{eur(x.perMonth)}</td><td className="num-cell">{eur(x.depreciated)}</td><td className="num-cell">{eur(x.bookValue)}</td></tr>)}
        {a.length > 0 && <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Totaal</td><td /><td className="num-cell">{eur(sum('cost'))}</td><td className="num-cell">{eur(sum('perMonth'))}</td><td className="num-cell">{eur(sum('depreciated'))}</td><td className="num-cell">{eur(sum('bookValue'))}</td></tr>}
      </tbody></table></div>
      <p className="subtitle" style={{ marginTop: 8 }}>Lineair in 60 maanden vanaf de aanschafmaand, zonder restwaarde. De afschrijving wordt elke maand automatisch geboekt (4850 tegenover 0190).</p>
    </>
  );
}
