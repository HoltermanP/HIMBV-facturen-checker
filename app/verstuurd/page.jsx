'use client';

import { useEffect, useState } from 'react';
import { openDoc } from '../../lib/open-doc.js';

const SOURCES = {
  'email-inbox': { label: 'Inbox (automatisch)', cls: 'green' },
  'email-factuur': { label: 'Mailmap (automatisch)', cls: 'green' },
  foto: { label: 'Handmatig', cls: 'blue' },
};

const fmtAmount = (a) => (a == null ? '—' : `€ ${Number(a).toLocaleString('nl-NL', { minimumFractionDigits: 2 })}`);
const fmtDate = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('-') : '—');
const fmtDateTime = (d) =>
  d ? new Date(d).toLocaleString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

// Overzicht van wat de app naar Basecone heeft gestuurd.
export default function Verstuurd() {
  const [secret, setSecret] = useState('');
  const [docs, setDocs] = useState(null);
  const [error, setError] = useState(null);
  const [onlyAuto, setOnlyAuto] = useState(true);

  useEffect(() => {
    setSecret(localStorage.getItem('INTAKE_SECRET') || '');
  }, []);

  useEffect(() => {
    if (!secret) return;
    (async () => {
      try {
        const res = await fetch('/api/documents', { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) setError(data.error || `Laden faalde (${res.status})`);
        else setDocs(data.documents);
      } catch (e) {
        setError(String(e.message || e));
      }
    })();
  }, [secret]);

  const shown = (docs || []).filter((d) => !onlyAuto || d.source === 'email-inbox' || d.source === 'email-factuur');

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>Verstuurd naar Basecone</h1>
          <p className="subtitle">Wat de app automatisch uit de inbox heeft gehaald en doorgestuurd.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={onlyAuto} onChange={(e) => setOnlyAuto(e.target.checked)} />
            Alleen automatisch
          </label>
          <a href="/" className="btn btn-outline btn-sm">Uploaden</a>
          <a href="/check" className="btn btn-outline btn-sm">Controle</a>
        </div>
      </div>

      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}

      {docs && (
        <div className="table-wrap" style={{ marginTop: 18 }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Verstuurd</th>
                <th>Factuurdatum</th>
                <th>Leverancier</th>
                <th style={{ textAlign: 'right' }}>Bedrag</th>
                <th>Bron</th>
                <th>Status</th>
                <th>Map</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={7} style={{ color: '#667085' }}>Nog niets automatisch verstuurd.</td></tr>
              )}
              {shown.map((d) => {
                const src = SOURCES[d.source] || { label: d.source, cls: 'gray' };
                const ok = d.basecone_status === 'sent';
                return (
                  <tr key={d.id}>
                    <td className="nowrap">{fmtDateTime(d.sent_at || d.created_at)}</td>
                    <td className="nowrap">{fmtDate(d.doc_date)}</td>
                    <td className="wrap">
                      <div style={{ fontWeight: 600, color: '#1d4ed8', textDecoration: 'underline', cursor: 'pointer' }} title="Factuur bekijken" onClick={() => openDoc(d.id, secret)}>{d.vendor || 'Onbekend'}</div>
                      <div style={{ fontSize: 12.5, color: '#667085' }}>{d.subject || d.attachment_name}</div>
                    </td>
                    <td className="num-cell">{fmtAmount(d.amount)}</td>
                    <td><span className={`badge ${src.cls}`}>{src.label}</span></td>
                    <td>
                      <span className={`badge ${ok ? 'green' : 'blue'}`}>{ok ? 'verstuurd' : d.basecone_status || '—'}</span>
                      {d.matched && <span className="badge purple" style={{ marginLeft: 6 }}>gekoppeld</span>}
                    </td>
                    <td className="nowrap" title={d.archive_name || ''}>{d.archived ? '✓ opgeslagen' : '…wacht'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
