'use client';

import { useEffect, useState } from 'react';

const fld = { padding: '8px 10px', borderRadius: 8, border: '1px solid #d0d5dd' };

// Beheer: administraties (BV's) en hun bankrekeningen (betaal- en spaarrekening).
export default function Administratie() {
  const [secret, setSecret] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [acc, setAcc] = useState({ account: '', label: '', kind: 'betaal', entity_id: '' });
  const [newEnt, setNewEnt] = useState({ name: '', kind: 'holding' });

  useEffect(() => { setSecret(localStorage.getItem('INTAKE_SECRET') || ''); }, []);
  useEffect(() => { if (secret) load(); /* eslint-disable-next-line */ }, [secret]);

  async function load() {
    try {
      const res = await fetch('/api/admin', { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || `Laden faalde (${res.status})`); else { setData(d); setError(null); }
    } catch (e) { setError(String(e.message || e)); }
  }

  async function post(body) {
    const res = await fetch('/api/admin', {
      method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error || `Opslaan faalde (${res.status})`);
    else { setError(null); if (j.assigned != null) setNotice(`${j.assigned} boekingen aan de rekening gekoppeld.`); }
    await load();
    return j;
  }

  const entName = (id) => data?.entities.find((e) => String(e.id) === String(id))?.name || '— niet toegewezen —';

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>Administraties &amp; bankrekeningen</h1>
          <p className="subtitle">Elke BV heeft een eigen administratie met eigen rekeningen, btw en vpb. Een spaarrekening hoort bij de BV die de reserveringen aanhoudt.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a href="/wv" className="btn btn-outline btn-sm">W&amp;V</a>
          <a href="/check" className="btn btn-outline btn-sm">Controle</a>
        </div>
      </div>

      {!secret && <p className="subtitle">Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}
      {notice && <p style={{ color: '#027a48' }}>{notice}</p>}

      {data && (
        <>
          <h2 style={{ fontSize: 18, marginTop: 24 }}>Administraties</h2>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Naam</th><th>Type</th><th>KvK</th><th>Btw-nummer</th><th>Ook herkennen als (komma-gescheiden)</th><th></th></tr></thead>
              <tbody>
                {data.entities.map((e) => (
                  <EntityRow key={e.id} e={e} onSave={(v) => post({ action: 'entity_update', id: e.id, ...v })} />
                ))}
              </tbody>
            </table>
          </div>
          <form className="card" style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(ev) => { ev.preventDefault(); post({ action: 'entity_add', ...newEnt }).then(() => setNewEnt({ ...newEnt, name: '' })); }}>
            <input required placeholder="Nieuwe administratie (naam BV)" value={newEnt.name} onChange={(e) => setNewEnt({ ...newEnt, name: e.target.value })} style={{ ...fld, minWidth: 240 }} />
            <select value={newEnt.kind} onChange={(e) => setNewEnt({ ...newEnt, kind: e.target.value })} style={fld}><option value="holding">Holding</option><option value="werkmaatschappij">Werkmaatschappij</option></select>
            <button className="btn btn-outline btn-sm" type="submit">Toevoegen</button>
          </form>

          <h2 style={{ fontSize: 18, marginTop: 32 }}>Bankrekeningen</h2>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Rekening</th><th>Naam</th><th>Type</th><th>Administratie</th><th style={{ textAlign: 'right' }}>Boekingen</th></tr></thead>
              <tbody>
                {data.accounts.filter((a) => a.account).map((a) => (
                  <tr key={a.account}>
                    <td className="nowrap" style={{ fontFamily: 'monospace' }}>{a.account}</td>
                    <td><input defaultValue={a.label || ''} placeholder="naam" style={fld}
                      onBlur={(e) => e.target.value !== (a.label || '') && post({ action: 'account_upsert', account: a.account, label: e.target.value, kind: a.kind, entity_id: a.entity_id })} /></td>
                    <td><select value={a.kind} style={fld} onChange={(e) => post({ action: 'account_upsert', account: a.account, label: a.label, kind: e.target.value, entity_id: a.entity_id })}>
                      <option value="betaal">Betaalrekening</option><option value="spaar">Spaarrekening (reserveringen)</option></select></td>
                    <td><select value={a.entity_id || ''} style={{ ...fld, borderColor: a.entity_id ? '#d0d5dd' : '#f79009' }}
                      onChange={(e) => post({ action: 'account_upsert', account: a.account, label: a.label, kind: a.kind, entity_id: e.target.value })}>
                      <option value="">— niet toegewezen —</option>
                      {data.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
                    <td className="num-cell">{a.n}</td>
                  </tr>
                ))}
                {data.accounts.filter((a) => a.account).length === 0 && <tr><td colSpan={5} style={{ color: '#667085' }}>Nog geen rekeningen. Voeg ze hieronder toe, of upload een afschrift: de rekening verschijnt dan hier.</td></tr>}
              </tbody>
            </table>
          </div>
          <form className="card" style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(ev) => { ev.preventDefault(); post({ action: 'account_upsert', ...acc }).then(() => setAcc({ ...acc, account: '', label: '' })); }}>
            <input required placeholder="IBAN / rekeningnummer" value={acc.account} onChange={(e) => setAcc({ ...acc, account: e.target.value })} style={{ ...fld, minWidth: 240 }} />
            <input placeholder="Naam (bv. Betaalrekening HIM)" value={acc.label} onChange={(e) => setAcc({ ...acc, label: e.target.value })} style={{ ...fld, minWidth: 220 }} />
            <select value={acc.kind} onChange={(e) => setAcc({ ...acc, kind: e.target.value })} style={fld}><option value="betaal">Betaalrekening</option><option value="spaar">Spaarrekening</option></select>
            <select required value={acc.entity_id} onChange={(e) => setAcc({ ...acc, entity_id: e.target.value })} style={fld}>
              <option value="">Administratie…</option>{data.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <button className="btn btn-primary btn-sm" type="submit">Rekening toevoegen</button>
          </form>

          {data.unassigned > 0 && (
            <div className="card" style={{ marginTop: 24, background: '#fffaeb', borderColor: '#fedf89' }}>
              <b>{data.unassigned} boekingen hebben nog geen rekening</b> (eerder geüpload zonder rekeningnummer).
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <select id="assignAcc" style={fld} defaultValue="">
                  <option value="">Kies de rekening waar deze boekingen bij horen…</option>
                  {data.accounts.filter((a) => a.account).map((a) => <option key={a.account} value={a.account}>{a.label || a.account} — {entName(a.entity_id)}</option>)}
                </select>
                <button className="btn btn-outline btn-sm" onClick={() => { const v = document.getElementById('assignAcc').value; if (v) post({ action: 'assign_null', account: v }); }}>Koppel alle aan deze rekening</button>
              </div>
              <p style={{ fontSize: 13, color: '#667085', marginBottom: 0 }}>Of upload het afschrift opnieuw op <a href="/check">Controle</a>: dan worden de boekingen automatisch aan de juiste rekening gehangen.</p>
            </div>
          )}
        </>
      )}
    </main>
  );
}

function EntityRow({ e, onSave }) {
  const [v, setV] = useState({ name: e.name, kvk: e.kvk || '', btw_nummer: e.btw_nummer || '', aliases: e.aliases || '' });
  const dirty = v.name !== e.name || v.kvk !== (e.kvk || '') || v.btw_nummer !== (e.btw_nummer || '') || v.aliases !== (e.aliases || '');
  return (
    <tr>
      <td><input value={v.name} onChange={(x) => setV({ ...v, name: x.target.value })} style={{ ...fld, minWidth: 260 }} /></td>
      <td>{e.kind === 'holding' ? 'Holding' : 'Werkmaatschappij'}</td>
      <td><input value={v.kvk} onChange={(x) => setV({ ...v, kvk: x.target.value })} style={{ ...fld, width: 110 }} /></td>
      <td><input value={v.btw_nummer} onChange={(x) => setV({ ...v, btw_nummer: x.target.value })} style={{ ...fld, width: 150 }} /></td>
      <td><input value={v.aliases} onChange={(x) => setV({ ...v, aliases: x.target.value })} placeholder="bv. HIM, Holterman Interim Management" style={{ ...fld, minWidth: 260 }} /></td>
      <td>{dirty && <button className="btn btn-primary btn-sm" onClick={() => onSave(v)}>Opslaan</button>}</td>
    </tr>
  );
}
