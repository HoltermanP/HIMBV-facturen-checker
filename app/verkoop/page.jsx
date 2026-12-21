'use client';

import { useEffect, useState } from 'react';

const eur = (n) => Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('-') : '—');
const fld = { padding: '8px 10px', borderRadius: 8, border: '1px solid #d0d5dd' };
const today = () => new Date().toISOString().slice(0, 10);

export default function Verkoop() {
  const [secret, setSecret] = useState('');
  const [entity, setEntity] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const blankLine = () => ({ description: '', qty: 1, unit_price: '', vat_rate: 21 });
  const [inv, setInv] = useState({ customer_id: '', invoice_date: today(), notes: '', lines: [blankLine()] });
  const [cust, setCust] = useState({ name: '', address: '', postcode_city: '', email: '', btw_nummer: '', payment_days: 30 });

  useEffect(() => { setSecret(localStorage.getItem('INTAKE_SECRET') || ''); }, []);
  useEffect(() => { if (secret) load(); /* eslint-disable-next-line */ }, [secret, entity]);

  async function load() {
    try {
      const res = await fetch(`/api/sales?entity=${entity}`, { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || `Laden faalde (${res.status})`);
      else { setData(d); setError(null); if (!entity) setEntity(String(d.entity)); }
    } catch (e) { setError(String(e.message || e)); }
  }
  async function post(body) {
    const res = await fetch('/api/sales', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setError(j.error || `Mislukt (${res.status})`); return null; }
    setError(null); await load(); return j;
  }

  const upd = (i, k, v) => setInv({ ...inv, lines: inv.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) });
  const sub = inv.lines.reduce((s, l) => s + Number(l.qty || 0) * Number(String(l.unit_price).replace(',', '.') || 0), 0);
  const vat = inv.lines.reduce((s, l) => s + Number(l.qty || 0) * Number(String(l.unit_price).replace(',', '.') || 0) * Number(l.vat_rate) / 100, 0);

  return (
    <main className="container">
      <div className="page-head">
        <div><h1>Verkoop</h1><p className="subtitle">Facturen maken, versturen en volgen. Bijschrijvingen op de bank worden automatisch aan de factuur gekoppeld.</p></div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a href="/boekhouding" className="btn btn-outline btn-sm">Boekhouding</a>
          <a href="/inkoop" className="btn btn-outline btn-sm">Inkoop</a>
        </div>
      </div>
      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}
      {notice && <p style={{ color: '#027a48' }}>{notice}</p>}

      {data && (
        <>
          <div className="card" style={{ marginTop: 14, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <select value={entity} onChange={(e) => setEntity(e.target.value)} className="btn btn-outline">{data.entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
            <span>Openstaand (debiteuren): <b>€ {eur(data.debiteuren)}</b></span>
          </div>

          <h2 style={{ fontSize: 18, marginTop: 24 }}>Facturen</h2>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>Nummer</th><th>Klant</th><th>Datum</th><th>Vervalt</th><th style={{ textAlign: 'right' }}>Bedrag</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {data.invoices.length === 0 && <tr><td colSpan={7} style={{ color: '#667085' }}>Nog geen facturen.</td></tr>}
              {data.invoices.map((i) => (
                <tr key={i.id}>
                  <td className="nowrap" style={{ fontWeight: 600 }}>{i.number}</td><td>{i.customer_name}</td><td className="nowrap">{dmy(i.invoice_date)}</td><td className="nowrap">{dmy(i.due_date)}</td>
                  <td className="num-cell">{eur(i.totals.gross)}</td>
                  <td>{i.status === 'concept' ? <span className="badge gray">concept</span> : i.paid_tx ? <span className="badge green">betaald {dmy(i.paid_date)}</span>
                    : i.overdue ? <span className="badge amber">{i.daysOverdue} dagen te laat</span> : <span className="badge blue">verstuurd</span>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <a className="btn btn-outline btn-sm" href={`/verkoop/factuur?id=${i.id}`} target="_blank" rel="noreferrer">Bekijk / PDF</a>{' '}
                    {i.status === 'concept' && <>
                      <button className="btn btn-primary btn-sm" onClick={async () => { const r = await post({ action: 'invoice_send', id: i.id }); if (r) setNotice(`Factuur ${i.number} gemaild naar ${i.customer_email}.`); }}>Mail naar klant</button>{' '}
                      <button className="btn btn-outline btn-sm" title="Markeer als verstuurd (zelf verstuurd)" onClick={() => post({ action: 'invoice_finalize', id: i.id })}>Definitief</button>{' '}
                      <button className="btn btn-outline btn-sm" onClick={() => confirm('Concept verwijderen?') && post({ action: 'invoice_delete', id: i.id })}>✕</button></>}
                    {i.status !== 'concept' && !i.paid_tx && <button className="btn btn-outline btn-sm" onClick={async () => { const r = await post({ action: 'invoice_send', id: i.id }); if (r) setNotice(`Factuur ${i.number} opnieuw gemaild.`); }}>Herinnering / opnieuw mailen</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>

          <h2 style={{ fontSize: 18, marginTop: 28 }}>Nieuwe factuur</h2>
          {data.customers.length === 0 && <p className="subtitle">Voeg eerst een klant toe.</p>}
          <form className="card" onSubmit={async (ev) => {
            ev.preventDefault();
            const r = await post({ action: 'invoice_create', entity_id: Number(entity), ...inv, customer_id: Number(inv.customer_id),
              lines: inv.lines.map((l) => ({ ...l, unit_price: Number(String(l.unit_price).replace(',', '.')), qty: Number(l.qty) })) });
            if (r) { setNotice(`Conceptfactuur ${r.number} aangemaakt.`); setInv({ ...inv, notes: '', lines: [blankLine()] }); }
          }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <select required value={inv.customer_id} onChange={(e) => setInv({ ...inv, customer_id: e.target.value })} style={{ ...fld, minWidth: 220 }}>
                <option value="">Klant…</option>{data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              <input type="date" required value={inv.invoice_date} onChange={(e) => setInv({ ...inv, invoice_date: e.target.value })} style={fld} />
              <input placeholder="Opmerking op factuur (optioneel)" value={inv.notes} onChange={(e) => setInv({ ...inv, notes: e.target.value })} style={{ ...fld, minWidth: 260 }} />
            </div>
            {inv.lines.map((l, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                <input required placeholder="Omschrijving" value={l.description} onChange={(e) => upd(i, 'description', e.target.value)} style={{ ...fld, minWidth: 300 }} />
                <input inputMode="decimal" placeholder="Aantal" value={l.qty} onChange={(e) => upd(i, 'qty', e.target.value)} style={{ ...fld, width: 80 }} />
                <input required inputMode="decimal" placeholder="Prijs excl. btw" value={l.unit_price} onChange={(e) => upd(i, 'unit_price', e.target.value)} style={{ ...fld, width: 130 }} />
                <select value={l.vat_rate} onChange={(e) => upd(i, 'vat_rate', e.target.value)} style={fld}><option value={21}>21%</option><option value={9}>9%</option><option value={0}>0%</option></select>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 6 }}>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setInv({ ...inv, lines: [...inv.lines, blankLine()] })}>+ regel</button>
              <span style={{ fontSize: 14 }}>Excl. btw € {eur(sub)} · btw € {eur(vat)} · <b>totaal € {eur(sub + vat)}</b></span>
              <button className="btn btn-primary btn-sm" type="submit">Concept opslaan</button>
            </div>
          </form>

          <h2 style={{ fontSize: 18, marginTop: 28 }}>Klanten</h2>
          <div className="table-wrap"><table className="tbl"><thead><tr><th>Naam</th><th>Adres</th><th>E-mail</th><th>Btw-nr</th><th>Betaaltermijn</th></tr></thead><tbody>
            {data.customers.map((c) => <tr key={c.id}><td style={{ fontWeight: 600 }}>{c.name}</td><td>{[c.address, c.postcode_city].filter(Boolean).join(', ')}</td><td>{c.email}</td><td>{c.btw_nummer}</td><td>{c.payment_days} dagen</td></tr>)}
          </tbody></table></div>
          <form className="card" style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={async (ev) => { ev.preventDefault(); if (await post({ action: 'customer_add', entity_id: Number(entity), ...cust })) setCust({ ...cust, name: '', address: '', postcode_city: '', email: '', btw_nummer: '' }); }}>
            <input required placeholder="Naam klant" value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} style={{ ...fld, minWidth: 200 }} />
            <input placeholder="Adres" value={cust.address} onChange={(e) => setCust({ ...cust, address: e.target.value })} style={fld} />
            <input placeholder="Postcode en plaats" value={cust.postcode_city} onChange={(e) => setCust({ ...cust, postcode_city: e.target.value })} style={fld} />
            <input type="email" placeholder="E-mail facturen" value={cust.email} onChange={(e) => setCust({ ...cust, email: e.target.value })} style={fld} />
            <input placeholder="Btw-nummer" value={cust.btw_nummer} onChange={(e) => setCust({ ...cust, btw_nummer: e.target.value })} style={fld} />
            <input type="number" min="0" value={cust.payment_days} onChange={(e) => setCust({ ...cust, payment_days: e.target.value })} style={{ ...fld, width: 90 }} title="Betaaltermijn in dagen" />
            <button className="btn btn-outline btn-sm" type="submit">Klant toevoegen</button>
          </form>
        </>
      )}
    </main>
  );
}
