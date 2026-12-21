'use client';

import { useEffect, useState } from 'react';
import { openDoc } from '../../lib/open-doc.js';

const eur = (n) => (n == null ? '' : Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const cell = (n) => (n === 0 ? '–' : eur(n));
const fld = { padding: '8px 10px', borderRadius: 8, border: '1px solid #d0d5dd' };
const dmy = (d) => String(d).slice(0, 10).split('-').reverse().join('-');

// W&V per bankrekening (kasstelsel, excl. btw) met inline indelen van boekingen.
export default function WV() {
  const [secret, setSecret] = useState('');
  const [account, setAccount] = useState('');
  const [entity, setEntity] = useState('');
  const [year, setYear] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [propagate, setPropagate] = useState(false);
  const [notice, setNotice] = useState(null);
  const [open, setOpen] = useState({}); // uitgeklapte rubrieken
  const [exp, setExp] = useState({ exp_date: '', label: '', amount: '', direction: 'in', category: 'omzet', vat_mode: 'excl', vat_rate: 21 });

  useEffect(() => { setSecret(localStorage.getItem('INTAKE_SECRET') || ''); }, []);
  useEffect(() => { if (secret) load(); /* eslint-disable-next-line */ }, [secret, entity, account, year]);

  async function load() {
    setError(null);
    try {
      const res = await fetch(`/api/pl?entity=${encodeURIComponent(entity)}&account=${encodeURIComponent(account)}&year=${year}`, {
        headers: { authorization: `Bearer ${secret}` }, cache: 'no-store',
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || `Laden faalde (${res.status})`);
      else { setData(d); if (!year) setYear(String(d.year)); }
    } catch (e) { setError(String(e.message || e)); }
  }

  async function post(body) {
    const res = await fetch('/api/pl', {
      method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) setError(`Opslaan faalde (${res.status})`);
    else {
      const j = await res.json().catch(() => ({}));
      setNotice(j.history != null ? `Automatisch ingedeeld: ${j.history} op basis van eerdere boekingen, ${j.ai} via AI-voorstel; ${j.left} blijven open.` : j.extra ? `${j.extra} andere boekingen van dezelfde tegenpartij zijn ook ingedeeld.` : null);
    }
    await load();
  }

  const accName = (a) => (a.account ? `${a.label ? `${a.label} (${a.account})` : a.account}${a.kind === 'spaar' ? ' · spaar' : ''}` : 'Zonder rekening');
  const accountsShown = (data?.accounts || []).filter((a) => !entity || (entity === '__none__' ? !a.entity_id : String(a.entity_id) === entity));
  const current = data?.accounts.find((a) => (a.account || '__none__') === account);
  const pl = data?.pl;
  const list = (data?.transactions || []).filter((t) => !onlyOpen || !t.category || t.category_source === 'ai');

  const byCat = {};
  const bothKeys = new Set((data?.categories || []).filter((c) => c.both).map((c) => c.key));
  for (const t of data?.transactions || []) {
    const k = t.category ? (bothKeys.has(t.category) && t.amount > 0 ? `${t.category}:in` : t.category) : '__none__';
    (byCat[k] ||= []).push(t);
  }
  const toggle = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));

  const CatSelect = ({ t }) => (
    <select value={t.category || ''} onChange={(e) => post({ action: 'category', id: t.id, category: e.target.value, propagate })}
      style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid #d0d5dd', maxWidth: 240 }}>
      <option value="">— niet ingedeeld —</option>
      <optgroup label="Opbrengsten">{data.categories.filter((c) => c.type === 'revenue').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
      <optgroup label="Kosten">{data.categories.filter((c) => c.type === 'cost').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
      <optgroup label="Niet in resultaat">{data.categories.filter((c) => c.type === 'excluded').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
    </select>
  );

  // Uitklapbare rubrieksregel met de bijbehorende boekingen (en keuze om te verplaatsen).
  const Line = ({ k, label, q, total }) => {
    const items = byCat[k] || [];
    const isOpen = !!open[k];
    return (
      <>
        <tr onClick={() => items.length && toggle(k)} style={{ cursor: items.length ? 'pointer' : 'default' }}>
          <td className="wrap" style={{ paddingLeft: 12 }}>
            <span style={{ display: 'inline-block', width: 16, color: '#667085' }}>{items.length ? (isOpen ? '▾' : '▸') : ''}</span>
            {label} {items.length > 0 && <span style={{ color: '#98a2b3', fontSize: 12 }}>({items.length})</span>}
          </td>
          {q.map((v, i) => <td key={i} className="num-cell">{cell(v)}</td>)}
          <td className="num-cell">{cell(total)}</td>
        </tr>
        {isOpen && (
          <tr>
            <td colSpan={6} style={{ background: '#fafbfc', padding: '4px 16px 12px 32px' }}>
              <table className="tbl" style={{ background: 'transparent' }}>
                <tbody>
                  {items.map((t) => (
                    <tr key={t.id}>
                      <td className="nowrap">{dmy(t.tx_date)}</td>
                      <td className="wrap">
                        <div style={{ fontWeight: 600 }}>{t.doc ? <span style={{ color: '#1d4ed8', textDecoration: 'underline', cursor: 'pointer' }} title="Factuur bekijken" onClick={(e) => { e.stopPropagation(); openDoc(t.doc, secret); }}>{t.counterparty || 'Factuur'}</span> : (t.counterparty || '—')}</div>
                        <div style={{ fontSize: 12.5, color: '#667085' }}>{t.description}</div>
                      </td>
                      <td className="num-cell">{eur(t.amount)}</td>
                      <td className="num-cell" title={t.estimated ? 'btw geschat (21%)' : ''}>{eur(t.net)}{t.estimated ? '*' : ''}</td>
                      <td><CatSelect t={t} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </td>
          </tr>
        )}
      </>
    );
  };

  const Section = ({ title, block, sign }) => (
    <>
      <tr className="row-suggested"><td colSpan={6} style={{ fontWeight: 700 }}>{title}</td></tr>
      {block.lines.map((l) => <Line key={l.key} k={l.key} label={l.label} q={l.q} total={l.total} />)}
      <tr>
        <td style={{ fontWeight: 700 }}>Totaal {sign}</td>
        {block.q.map((v, i) => <td key={i} className="num-cell">{cell(v)}</td>)}
        <td className="num-cell">{cell(block.total)}</td>
      </tr>
    </>
  );

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>W&amp;V-rekening</h1>
          <p className="subtitle">Per bankrekening, op bankdatum (kasstelsel), bedragen exclusief btw.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a href="/boekhouding" className="btn btn-outline btn-sm">Boekhouding</a>
          <a href="/administratie" className="btn btn-outline btn-sm">Administraties</a>
          <a href="/check" className="btn btn-outline btn-sm">Controle</a>
          <a href="/" className="btn btn-outline btn-sm">Uploaden</a>
        </div>
      </div>

      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}

      {data && (
        <>
          <div className="card" style={{ marginTop: 18, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <select value={entity} onChange={(e) => { setEntity(e.target.value); setAccount(''); }} className="btn btn-outline">
              <option value="">{(data.entities || []).length > 1 ? 'Geconsolideerd (alle administraties)' : 'Alle administraties'}</option>
              {(data.entities || []).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.kind})</option>)}
              <option value="__none__">Niet toegewezen</option>
            </select>
            <select value={account} onChange={(e) => setAccount(e.target.value)} className="btn btn-outline">
              <option value="">Alle rekeningen</option>
              {accountsShown.map((a) => (
                <option key={a.account || '__none__'} value={a.account || '__none__'}>{accName(a)} · {a.n} boekingen</option>
              ))}
            </select>
            <select value={year} onChange={(e) => setYear(e.target.value)} className="btn btn-outline">
              {data.years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }} title="Geldt voor alle wijzigingen op deze pagina">
              <input type="checkbox" checked={propagate} onChange={(e) => setPropagate(e.target.checked)} />
              Ook gelijke tegenpartij meenemen
            </label>
            {current?.account && (
              <input
                key={current.account} defaultValue={current.label || ''} placeholder="Naam rekening (bv. Holding)"
                onBlur={(e) => e.target.value !== (current.label || '') && post({ action: 'label', account: current.account, label: e.target.value })}
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #d0d5dd' }}
              />
            )}
          </div>

          <div className="table-wrap" style={{ marginTop: 18 }}>
            <table className="tbl">
              <thead>
                <tr><th>Rubriek</th><th style={{ textAlign: 'right' }}>Q1</th><th style={{ textAlign: 'right' }}>Q2</th><th style={{ textAlign: 'right' }}>Q3</th><th style={{ textAlign: 'right' }}>Q4</th><th style={{ textAlign: 'right' }}>{data.year}</th></tr>
              </thead>
              <tbody>
                <Section title="Opbrengsten" block={pl.revenue} sign="opbrengsten" />
                <Section title="Kosten" block={pl.cost} sign="kosten" />
                <tr className="row-suggested">
                  <td style={{ fontWeight: 700 }}>Resultaat</td>
                  {pl.result.q.map((v, i) => <td key={i} className="num-cell">{eur(v)}</td>)}
                  <td className="num-cell">{eur(pl.result.total)}</td>
                </tr>
                <tr><td colSpan={6} style={{ paddingTop: 22, fontWeight: 700, color: '#667085' }}>Niet in het resultaat</td></tr>
                {data.categories.filter((c) => c.type === 'excluded' && (byCat[c.key] || []).length).map((c) => {
                  const l = pl.excluded.lines.find((x) => x.key === c.key);
                  return <Line key={c.key} k={c.key} label={c.label} q={l ? l.q : [0, 0, 0, 0]} total={l ? l.total : 0} />;
                })}
                {pl.uncategorized.count > 0 && (
                  <Line k="__none__" label="Niet ingedeeld" q={pl.uncategorized.q} total={pl.uncategorized.total} />
                )}
              </tbody>
            </table>
          </div>

          {pl.uncategorized.count > 0 && (
            <p style={{ color: '#b54708', marginTop: 12 }}>
              ⚠ {pl.uncategorized.count} boekingen zijn nog niet ingedeeld (saldo € {eur(pl.uncategorized.total)}) en tellen nog niet mee.
            </p>
          )}
          {pl.estimatedRows > 0 && (
            <p style={{ color: '#667085', fontSize: 13 }}>
              Bij {pl.estimatedRows} boekingen is de btw geschat (21%) omdat er geen bon aan gekoppeld is.
            </p>
          )}
          {data.tax && (() => {
            const v = data.tax.vpb;
            const b = data.tax.btw;
            const stat = { actueel: ['green', 'afgesloten'], lopend: ['amber', 'lopend, geëxtrapoleerd'], prognose: ['blue', 'prognose'] };
            const box = { flex: '1 1 150px', padding: '10px 12px', borderRadius: 10, background: '#f9fafb', border: '1px solid #eaecf0' };
            return (
              <>
                <h2 style={{ fontSize: 18, marginTop: 32 }}>Verwachte boekingen {data.year}</h2>
                <p className="subtitle" style={{ marginBottom: 10 }}>
                  Nog niet in het afschrift: een factuur die nog betaald wordt, een voorschot dat nog wordt afgeboekt. Ze tellen mee in de vpb- en btw-prognose tot je een afschrift uploadt dat voorbij hun datum loopt; daarna staat de echte boeking erin en vervalt de verwachting.
                </p>
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>Datum</th><th>Omschrijving</th><th>Rubriek</th><th style={{ textAlign: 'right' }}>Excl. btw</th><th style={{ textAlign: 'right' }}>Btw</th><th style={{ textAlign: 'right' }}>Bank</th><th></th></tr></thead>
                    <tbody>
                      {(data.expected || []).length === 0 && <tr><td colSpan={7} style={{ color: '#667085' }}>Geen verwachte boekingen.</td></tr>}
                      {(data.expected || []).map((e) => (
                        <tr key={e.id} style={{ opacity: e.open ? 1 : 0.5 }}>
                          <td className="nowrap">{dmy(e.exp_date)}</td>
                          <td className="wrap">{e.label} {!e.open && <span className="badge gray">telt niet mee (afschrift loopt erlangs)</span>}</td>
                          <td className="wrap">{data.categories.find((c) => c.key === e.category)?.label}</td>
                          <td className="num-cell">{e.direction === 'in' ? '' : '− '}{eur(e.net)}</td>
                          <td className="num-cell">{cell(e.vat)}</td>
                          <td className="num-cell">{e.direction === 'in' ? '' : '− '}{eur(e.gross)}</td>
                          <td><button className="btn btn-outline btn-sm" onClick={() => post({ action: 'expected_delete', id: e.id })}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <form className="card" style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                  onSubmit={(ev) => { ev.preventDefault(); post({ action: 'expected_add', ...exp, amount: Number(String(exp.amount).replace(',', '.')), vat_rate: Number(exp.vat_rate), account: account && account !== '__none__' ? account : null, entity_id: entity && entity !== '__none__' ? Number(entity) : null }).then(() => setExp({ ...exp, label: '', amount: '' })); }}>
                  <input type="date" required value={exp.exp_date} onChange={(e) => setExp({ ...exp, exp_date: e.target.value })} style={fld} />
                  <input required placeholder="Omschrijving (bv. STAR factuur dec)" value={exp.label} onChange={(e) => setExp({ ...exp, label: e.target.value })} style={{ ...fld, minWidth: 220 }} />
                  <select value={exp.direction} onChange={(e) => setExp({ ...exp, direction: e.target.value })} style={fld}><option value="in">Bijschrijving</option><option value="out">Afschrijving</option></select>
                  <select value={exp.category} onChange={(e) => setExp({ ...exp, category: e.target.value })} style={fld}>
                    {data.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </select>
                  <input required inputMode="decimal" placeholder="Bedrag" value={exp.amount} onChange={(e) => setExp({ ...exp, amount: e.target.value })} style={{ ...fld, width: 110 }} />
                  <select value={exp.vat_mode} onChange={(e) => setExp({ ...exp, vat_mode: e.target.value })} style={fld}><option value="excl">excl. btw</option><option value="incl">incl. btw</option><option value="none">geen btw</option></select>
                  {exp.vat_mode !== 'none' && <select value={exp.vat_rate} onChange={(e) => setExp({ ...exp, vat_rate: e.target.value })} style={fld}><option value={21}>21%</option><option value={9}>9%</option><option value={0}>0%</option></select>}
                  <button className="btn btn-primary btn-sm" type="submit">Toevoegen</button>
                </form>

                <h2 style={{ fontSize: 18, marginTop: 32 }}>Vennootschapsbelasting {data.year}</h2>
                <p className="subtitle" style={{ marginBottom: 10 }}>
                  Indicatie op basis van de boekingen tot {dmy(v.cutoff)} ({v.daysElapsed} van {v.daysInYear} dagen): kosten worden doorgetrokken naar het hele jaar, opbrengsten niet (voeg verwachte facturen toe onder Verwachte boekingen).
                  Tarief 19% tot € 200.000 en 25,8% daarboven; zonder fiscale correcties of verliesverrekening.
                  {data.consolidated && ' Let op: dit is het geconsolideerde totaal van beide BV\'s (managementvergoeding weggelaten). Vpb en btw gelden per BV: kies hierboven een administratie voor de echte aangifte.'}
                </p>
                <div className="card" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <div style={box}><div style={{ fontSize: 12.5, color: '#667085' }}>Resultaat tot nu</div><div style={{ fontSize: 20, fontWeight: 700 }}>€ {eur(v.resultYtd)}</div></div>
                  <div style={box}><div style={{ fontSize: 12.5, color: '#667085' }}>Verwachte winst hele jaar</div><div style={{ fontSize: 20, fontWeight: 700 }}>€ {eur(v.profitYear)}</div></div>
                  <div style={box}><div style={{ fontSize: 12.5, color: '#667085' }}>Verwachte vpb hele jaar</div><div style={{ fontSize: 20, fontWeight: 700 }}>€ {eur(v.vpbYear)}</div></div>
                  <div style={box}><div style={{ fontSize: 12.5, color: '#667085' }}>Voorschot betaald{v.voorschotExpected > 0 ? ' + verwacht' : ''}</div><div style={{ fontSize: 20, fontWeight: 700 }}>€ {eur(v.voorschotTotal)}</div></div>
                  <div style={{ ...box, background: v.difference > 0 ? '#fffaeb' : '#ecfdf3', borderColor: v.difference > 0 ? '#fedf89' : '#abefc6' }}>
                    <div style={{ fontSize: 12.5, color: '#667085' }}>{v.difference > 0 ? 'Nog bij te betalen' : 'Terug te ontvangen'}</div>
                    <div style={{ fontSize: 20, fontWeight: 700 }}>€ {eur(Math.abs(v.difference))}</div>
                  </div>
                </div>
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="tbl">
                    <tbody>
                      <tr><td>Opbrengsten tot {dmy(v.cutoff)} (niet doorgetrokken)</td><td className="num-cell">{eur(v.revenueYtd)}</td></tr>
                      <tr><td>Kosten tot {dmy(v.cutoff)}, doorgetrokken naar 12 maanden (× {String(v.factor).replace('.', ',')})</td><td className="num-cell">− {eur(v.costYear)}</td></tr>
                      <tr><td>Verwachte boekingen (zie hieronder), saldo resultaat</td><td className="num-cell">{eur(v.expectedPl)}</td></tr>
                      <tr><td style={{ fontWeight: 600 }}>Verwachte winst {data.year}</td><td className="num-cell">{eur(v.profitYear)}</td></tr>
                      <tr><td style={{ paddingLeft: 28 }}>19% over € {eur(v.low)}</td><td className="num-cell">{eur(v.low * 0.19)}</td></tr>
                      <tr><td style={{ paddingLeft: 28 }}>25,8% over € {eur(v.high)}</td><td className="num-cell">{eur(v.high * 0.258)}</td></tr>
                      <tr><td style={{ fontWeight: 700 }}>Verwachte vpb {data.year}</td><td className="num-cell">{eur(v.vpbYear)}</td></tr>
                      <tr><td>Betaalde voorschotten {data.year} ({v.voorschot.length}×)</td><td className="num-cell">− {eur(v.voorschotPaid)}</td></tr>
                      {v.voorschotExpected > 0 && <tr><td>Nog te betalen voorschot (verwacht)</td><td className="num-cell">− {eur(v.voorschotExpected)}</td></tr>}
                      <tr className="row-suggested"><td style={{ fontWeight: 700 }}>{v.difference > 0 ? 'Nog bij te betalen' : 'Terug te ontvangen'}</td><td className="num-cell">{eur(Math.abs(v.difference))}</td></tr>
                    </tbody>
                  </table>
                </div>
                {(v.overig.length > 0 || v.reserved.length > 0) && (
                  <p style={{ color: '#667085', fontSize: 13, marginTop: 8 }}>
                    Niet meegeteld als voorschot:
                    {v.overig.length > 0 && ` € ${eur(v.overigPaid)} betaald aan de Belastingdienst zonder jaartal in de omschrijving (${v.overig.map((o) => dmy(o.tx_date)).join(', ')}; bijv. een aanslag over een vorig jaar)`}
                    {v.overig.length > 0 && v.reserved.length > 0 && ';'}
                    {v.reserved.length > 0 && ` € ${eur(v.reservedPaid)} aan reserveringen op een eigen rekening (nog niet aan de Belastingdienst betaald)`}.
                    Klopt dit niet? Pas de rubriek van die boekingen aan.
                  </p>
                )}

                <h2 style={{ fontSize: 18, marginTop: 32 }}>Btw per kwartaal {data.year}</h2>
                <p className="subtitle" style={{ marginBottom: 10 }}>
                  {b.basis === 'factuur' ? 'Af te dragen btw (verkoop) min voorbelasting, op factuurdatum uit het grootboek, zoals in je aangifte.' : 'Af te dragen btw (verkoop) min voorbelasting, berekend op bankdatum omdat je op één rekening filtert (echte btw van gekoppelde bonnen, anders 21% geschat).'} Bij een lopend kwartaal wordt de voorbelasting doorgetrokken tot het einde en komen verwachte boekingen erbij; een kwartaal zonder boekingen is het gemiddelde van de voorgaande.
                </p>
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th></th>{b.quarters.map((x) => <th key={x.q} style={{ textAlign: 'right' }}>Q{x.q}</th>)}<th style={{ textAlign: 'right' }}>{data.year}</th></tr></thead>
                    <tbody>
                      <tr><td>Status</td>{b.quarters.map((x) => <td key={x.q} style={{ textAlign: 'right' }}><span className={`badge ${stat[x.status][0]}`}>{stat[x.status][1]}</span></td>)}<td /></tr>
                      <tr><td>Btw over verkoop</td>{b.quarters.map((x) => <td key={x.q} className="num-cell">{eur(x.output)}</td>)}<td className="num-cell">{eur(b.totals.output)}</td></tr>
                      <tr><td>Voorbelasting</td>{b.quarters.map((x) => <td key={x.q} className="num-cell">− {eur(x.input)}</td>)}<td className="num-cell">− {eur(b.totals.input)}</td></tr>
                      <tr className="row-suggested"><td style={{ fontWeight: 700 }}>Te betalen btw (verwacht)</td>{b.quarters.map((x) => <td key={x.q} className="num-cell">{eur(x.balance)}</td>)}<td className="num-cell">{eur(b.totals.balance)}</td></tr>
                      <tr><td>Reeds betaald aan Belastingdienst</td>{b.quarters.map((x) => <td key={x.q} className="num-cell">{cell(x.paid)}</td>)}<td className="num-cell">{cell(b.totals.paid)}</td></tr>
                      <tr><td style={{ fontWeight: 700 }}>Nog te betalen / (terug)</td>{b.quarters.map((x) => <td key={x.q} className="num-cell" style={{ color: x.open < 0 ? '#027a48' : undefined }}>{x.open < 0 ? `(${eur(-x.open)})` : eur(x.open)}</td>)}<td className="num-cell">{eur(b.totals.balance - b.totals.paid)}</td></tr>
                    </tbody>
                  </table>
                </div>
                <p style={{ color: '#667085', fontSize: 13, marginTop: 8 }}>
                  Betalingen zijn aan het kwartaal gekoppeld op basis van de omschrijving (bijv. "t/m juni", "Q1") of anders de betaaldatum.
                  {b.prevYearQ4Paid > 0 && ` De betaling over Q4 ${data.year - 1} (€ ${eur(b.prevYearQ4Paid)}) valt buiten deze tabel.`}
                  {' '}De prognose volgt het kasstelsel: facturen die in een ander kwartaal zijn betaald dan gefactureerd leveren verschillen op met je aangifte.
                </p>
              </>
            );
          })()}

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 28 }}>
            <h2 style={{ fontSize: 18, margin: 0 }}>Boekingen indelen</h2>
            <button className="btn btn-outline btn-sm" onClick={() => post({ action: 'autocat' })}>Automatisch indelen</button>
          </div>
          <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', margin: '6px 0 12px' }}>
            <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Alleen te controleren: niet ingedeeld ({data.transactions.filter((t) => !t.category).length}) en AI-voorstellen ({data.transactions.filter((t) => t.category_source === 'ai').length})
          </label>
          <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <input type="checkbox" checked={propagate} onChange={(e) => setPropagate(e.target.checked)} />
            Ook andere boekingen van dezelfde tegenpartij (zelfde richting af/bij) meenemen: niet-ingedeelde, en bij verplaatsen die in dezelfde rubriek stonden
          </label>
          <p className="subtitle" style={{ marginBottom: 10 }}>
            Handig voor vaste leveranciers (Shell, Ziggo). Zet het uit bij tegenpartijen met verschillende soorten boekingen, zoals de eigen BV. Boekingen in een andere rubriek blijven staan.
          </p>
          {notice && <p style={{ color: '#027a48' }}>{notice}</p>}
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Datum</th><th>Tegenpartij</th><th style={{ textAlign: 'right' }}>Bedrag</th><th style={{ textAlign: 'right' }}>Excl. btw</th><th>Rubriek</th></tr></thead>
              <tbody>
                {list.length === 0 && <tr><td colSpan={5} style={{ color: '#667085' }}>Alles is ingedeeld.</td></tr>}
                {list.map((t) => (
                  <tr key={t.id}>
                    <td className="nowrap">{dmy(t.tx_date)}</td>
                    <td className="wrap">
                      <div style={{ fontWeight: 600 }}>{t.doc ? <span style={{ color: '#1d4ed8', textDecoration: 'underline', cursor: 'pointer' }} title="Factuur bekijken" onClick={(e) => { e.stopPropagation(); openDoc(t.doc, secret); }}>{t.counterparty || 'Factuur'}</span> : (t.counterparty || '—')}</div>
                      <div style={{ fontSize: 12.5, color: '#667085' }}>{t.description}</div>
                    </td>
                    <td className="num-cell">{eur(t.amount)}</td>
                    <td className="num-cell" title={t.estimated ? 'btw geschat (21%)' : ''}>{eur(t.net)}{t.estimated ? '*' : ''}</td>
                    <td>
                      <CatSelect t={t} />
                      {t.category_source === 'rule' && <span style={{ fontSize: 11.5, color: '#667085', marginLeft: 6 }}>auto</span>}
                      {t.category_source === 'ai' && <><span className="badge amber" style={{ marginLeft: 6 }}>AI — controleer</span>
                        <button className="btn btn-outline btn-sm" style={{ marginLeft: 6 }} title="Akkoord, ook voor gelijksoortige boekingen" onClick={() => post({ action: 'category', id: t.id, category: t.category, approve: true })}>✓</button></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
