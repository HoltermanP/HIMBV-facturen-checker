'use client';

import { useEffect, useState } from 'react';
import { openDoc } from '../../lib/open-doc.js';

const eur = (n) => (n == null ? '—' : Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('-') : '—');
const sel = { padding: '6px 8px', borderRadius: 8, border: '1px solid #d0d5dd', maxWidth: 220 };
const STATUS = { bank: ['green', 'aan bank gekoppeld'], crediteur: ['blue', 'open crediteur'], 'te-boeken': ['amber', 'te boeken'], 'niet-boeken': ['gray', 'niet boeken'] };

export default function Inkoop() {
  const [secret, setSecret] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [onlyOpen, setOnlyOpen] = useState(true);

  useEffect(() => { setSecret(localStorage.getItem('INTAKE_SECRET') || ''); }, []);
  useEffect(() => { if (secret) load(); /* eslint-disable-next-line */ }, [secret, year]);

  async function load() {
    try {
      const res = await fetch(`/api/inkoop?year=${year}`, { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || `Laden faalde (${res.status})`); else { setData(d); setError(null); }
    } catch (e) { setError(String(e.message || e)); }
  }
  async function setPaid(d, v) {
    const res = await fetch('/api/inkoop', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id, paid_by: v || null }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error || `Opslaan faalde (${res.status})`);
    else setNotice(j.updated > 1 ? `${j.updated} facturen van deze leverancier zijn aangepast.` : null);
    await load();
  }
  // Bestanden alsnog aan documenten zonder bestand hangen (op bestandsnaam, anders op bedrag + datum).
  async function attachFiles(files) {
    if (!files?.length) return;
    let ok = 0; const miss = [];
    setNotice(`Bezig met ${files.length} bestand(en)…`);
    for (const f of files) {
      const fd = new FormData(); fd.append('file', f);
      try {
        const res = await fetch('/api/documents', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: fd });
        const j = await res.json().catch(() => ({}));
        const r = j.results?.[0];
        if (r?.status === 'attached') ok++; else miss.push(`${f.name}: ${r?.reason || r?.error || j.error || res.status}`);
      } catch (e) { miss.push(`${f.name}: ${String(e.message || e)}`); }
    }
    setNotice(`${ok} bestand(en) gekoppeld.${miss.length ? ` Niet gekoppeld: ${miss.join(' | ')}` : ''}`);
    await load();
  }
  // OCR nogmaals op het bewaarde bestand (lezen mislukte bij binnenkomst).
  async function reread(d) {
    setNotice('Document wordt opnieuw gelezen…');
    const res = await fetch('/api/inkoop', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id, action: 'reread', name: d.attachment_name }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setNotice(null); setError(j.error || `Opnieuw lezen faalde (${res.status})`); }
    else setNotice(`Gelezen: ${j.fields?.vendor || 'leverancier onbekend'}${j.fields?.amount != null ? `, ${eur(j.fields.amount)}` : ''}.`);
    await load();
  }
  async function assign(d, patch) {
    const body = { id: d.id, entity_id: d.entity_id, category: d.category, doc_kind: d.doc_kind, remember: true, ...patch };
    const res = await fetch('/api/inkoop', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error || `Opslaan faalde (${res.status})`);
    else setNotice(j.more ? `${j.more} andere facturen van deze leverancier zijn ook toegewezen.` : null);
    await load();
  }

  const docs = (data?.documents || []).filter((d) => !onlyOpen || d.status === 'te-boeken');
  const counts = (data?.documents || []).reduce((m, d) => ({ ...m, [d.status]: (m[d.status] || 0) + 1 }), {});

  return (
    <main className="container">
      <div className="page-head">
        <div><h1>Inkoopfacturen</h1><p className="subtitle">Facturen uit de mail worden herkend per BV (aanhef) en rubriek (eerder geleerd per leverancier). Wat nog niet duidelijk is, wijs je hier één keer toe.</p></div>
      </div>
      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}
      {notice && <p style={{ color: '#027a48' }}>{notice}</p>}
      {data && (
        <>
          <div className="card" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginTop: 14 }}>
            <select value={year} onChange={(e) => setYear(e.target.value)} className="btn btn-outline">{[0, 1, 2].map((i) => String(new Date().getFullYear() - i)).map((y) => <option key={y}>{y}</option>)}</select>
            <label className="btn btn-outline" style={{ cursor: 'pointer' }} title="Voor documenten zonder bewaard bestand: kies de pdf's/foto's, de app hangt ze aan de juiste factuur">Bestanden aanvullen<input type="file" multiple accept="application/pdf,image/*" style={{ display: 'none' }} onChange={(e) => { attachFiles([...e.target.files]); e.target.value = ''; }} /></label>
            <label style={{ fontSize: 14 }}><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Alleen te boeken ({counts['te-boeken'] || 0})</label>
            <span style={{ fontSize: 13, color: '#667085' }}>aan bank gekoppeld: {counts.bank || 0} · open crediteur: {counts.crediteur || 0} · niet boeken: {counts['niet-boeken'] || 0}</span>
          </div>
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="tbl">
              <thead><tr><th>Datum</th><th>Leverancier</th><th style={{ textAlign: 'right' }}>Bedrag</th><th>Status</th><th>Administratie</th><th>Rubriek</th><th>Betaald</th></tr></thead>
              <tbody>
                {docs.length === 0 && <tr><td colSpan={7} style={{ color: '#667085' }}>Niets te boeken.</td></tr>}
                {docs.map((d) => {
                  const st = STATUS[d.status];
                  return (
                    <tr key={d.id}>
                      <td className="nowrap">{dmy(d.doc_date)}</td>
                      <td className="wrap" style={{ cursor: 'pointer' }} title="Factuur bekijken" onClick={() => openDoc(d.id, secret)}><div style={{ fontWeight: 600, color: '#1d4ed8', textDecoration: 'underline' }}>{d.vendor || 'Onbekend'}</div><div style={{ fontSize: 12.5, color: '#667085' }}>{d.invoice_number || d.attachment_name}{!d.has_file && <span style={{ color: '#b42318' }}> · geen bestand</span>}</div>{d.has_file && (!d.vendor || d.amount == null) && <button className="btn btn-outline btn-sm" style={{ marginTop: 4 }} onClick={(e) => { e.stopPropagation(); reread(d); }}>Opnieuw lezen</button>}</td>
                      <td className="num-cell">{eur(d.amount)}</td>
                      <td><span className={`badge ${st[0]}`}>{st[1]}</span></td>
                      <td>{d.matched ? <span>{data.entities.find((e) => String(e.id) === String(d.effective_entity))?.name || '—'}</span> : (
                        <select value={d.entity_id || ''} style={sel} onChange={(e) => assign(d, { entity_id: e.target.value })}>
                          <option value="">— kies —</option>{data.entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>)}</td>
                      <td>{d.matched ? <span>{data.categories.find((c) => c.key === d.effective_category)?.label || '—'}</span> : (
                        <select value={d.doc_kind === 'overig' ? '__overig' : d.category || ''} style={sel}
                          onChange={(e) => e.target.value === '__overig' ? assign(d, { doc_kind: 'overig', category: null }) : assign(d, { category: e.target.value, doc_kind: 'inkoop' })}>
                          <option value="">— kies —</option>
                          {data.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                          <option value="__overig">Niet boeken (geen factuur)</option></select>)}</td>
                      <td>{d.matched || d.doc_kind === 'overig' ? <span style={{ color: '#667085' }}>bank</span> : (
                        <select value={d.paid_by || ''} style={sel} onChange={(e) => setPaid(d, e.target.value)}>
                          <option value="">Nog open (crediteur)</option><option value="prive">Privé betaald</option></select>)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ color: '#667085', fontSize: 13, marginTop: 8 }}>Kies je een rubriek, dan geldt die voor alle nog ongeboekte facturen van dezelfde leverancier en onthoudt de app het voor nieuwe facturen. Facturen die aan een bankboeking hangen, nemen administratie en rubriek van die boeking over.</p>
        </>
      )}
    </main>
  );
}
