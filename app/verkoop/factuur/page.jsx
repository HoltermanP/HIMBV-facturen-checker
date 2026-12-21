'use client';

import { useEffect, useState } from 'react';

const eur = (n) => Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (d) => String(d).slice(0, 10).split('-').reverse().join('-');

// Afdrukbare factuur: kies in het printvenster "Opslaan als pdf".
export default function Factuur() {
  const [inv, setInv] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id');
    const secret = localStorage.getItem('INTAKE_SECRET') || '';
    fetch(`/api/sales?invoice=${id}`, { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' })
      .then((r) => r.json().then((j) => (r.ok ? setInv(j.invoice) : setError(j.error || 'Niet gevonden'))))
      .catch((e) => setError(String(e.message || e)));
  }, []);

  if (error) return <main style={{ padding: 40 }}>{error}</main>;
  if (!inv) return <main style={{ padding: 40 }}>Laden…</main>;
  const t = inv.totals;
  return (
    <main style={{ maxWidth: 780, margin: '0 auto', padding: '40px 32px', background: '#fff', color: '#111', fontSize: 14 }}>
      <style>{`@media print { .noprint { display: none } body { background: #fff } }`}</style>
      <div className="noprint" style={{ textAlign: 'right', marginBottom: 20 }}><button onClick={() => window.print()} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #ccc', cursor: 'pointer' }}>Afdrukken / opslaan als PDF</button></div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <div><div style={{ fontSize: 22, fontWeight: 700 }}>{inv.entity.name}</div>
          <div>{inv.entity.kvk && `KvK ${inv.entity.kvk}`}{inv.entity.btw_nummer && ` · Btw ${inv.entity.btw_nummer}`}</div></div>
        <div style={{ textAlign: 'right' }}><div style={{ fontSize: 22, fontWeight: 700 }}>FACTUUR</div><div>{inv.number}</div></div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 36 }}>
        <div><b>{inv.customer_name}</b><br />{inv.customer_address}<br />{inv.customer_city}{inv.customer_btw && <><br />Btw {inv.customer_btw}</>}</div>
        <div style={{ textAlign: 'right' }}>Factuurdatum: {dmy(inv.invoice_date)}<br />Vervaldatum: {dmy(inv.due_date)}</div>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 36 }}>
        <thead><tr style={{ borderBottom: '2px solid #111', textAlign: 'left' }}><th style={{ padding: 6 }}>Omschrijving</th><th style={{ textAlign: 'right' }}>Aantal</th><th style={{ textAlign: 'right' }}>Prijs</th><th style={{ textAlign: 'right' }}>Btw</th><th style={{ textAlign: 'right' }}>Bedrag</th></tr></thead>
        <tbody>{inv.lines.map((l, i) => (
          <tr key={i} style={{ borderBottom: '1px solid #ddd' }}><td style={{ padding: 6 }}>{l.description}</td><td style={{ textAlign: 'right' }}>{Number(l.qty)}</td><td style={{ textAlign: 'right' }}>€ {eur(l.unit_price)}</td><td style={{ textAlign: 'right' }}>{Number(l.vat_rate)}%</td><td style={{ textAlign: 'right' }}>€ {eur(l.qty * l.unit_price)}</td></tr>))}</tbody>
      </table>
      <div style={{ marginLeft: 'auto', width: 280, marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Totaal excl. btw</span><span>€ {eur(t.net)}</span></div>
        {Object.entries(t.byRate).map(([r, v]) => <div key={r} style={{ display: 'flex', justifyContent: 'space-between' }}><span>Btw {r}%</span><span>€ {eur(v.vat)}</span></div>)}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderTop: '2px solid #111', marginTop: 6, paddingTop: 6 }}><span>Totaal te betalen</span><span>€ {eur(t.gross)}</span></div>
      </div>
      {inv.notes && <p style={{ marginTop: 24 }}>{inv.notes}</p>}
      <p style={{ marginTop: 36 }}>Wij verzoeken u het bedrag vóór {dmy(inv.due_date)} te voldoen{inv.iban ? ` op ${inv.iban}` : ''} onder vermelding van factuurnummer {inv.number}.</p>
    </main>
  );
}
