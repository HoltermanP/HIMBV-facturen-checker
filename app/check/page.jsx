'use client';

import { useEffect, useState, Fragment } from 'react';
import { openDoc } from '../../lib/open-doc.js';

// Volledigheidscontrole: bankafschrift uploaden, matchen, afvinken en overzicht.
export default function Check() {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [importInfo, setImportInfo] = useState(null);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('open'); // 'open' | 'all'
  const [pendingId, setPendingId] = useState(null);
  const [account, setAccount] = useState(''); // alleen nodig als het afschrift geen eigen rekening bevat

  useEffect(() => {
    setSecret(localStorage.getItem('INTAKE_SECRET') || '');
  }, []);

  useEffect(() => {
    if (secret) loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret]);

  async function uploadCsv(file) {
    if (!file) return;
    if (!secret) {
      setError('Vul eerst je INTAKE_SECRET in op de hoofdpagina (Instellingen).');
      return;
    }
    setBusy(true);
    setError(null);
    setImportInfo(null);
    try {
      const form = new FormData();
      form.append('file', file);
      if (account.trim()) form.append('account', account.trim());
      const res = await fetch('/api/transactions/import', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}` },
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || `Import faalde (${res.status})`);
      else {
        setImportInfo(data);
        await loadReport();
      }
    } catch (err) {
      setError(String(err.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function loadReport() {
    if (!secret) return;
    setError(null);
    try {
      const res = await fetch('/api/report', {
        headers: { authorization: `Bearer ${secret}` },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || `Rapport faalde (${res.status})`);
      else setReport(data);
    } catch (err) {
      setError(String(err.message || err));
    }
  }

  // Status van een transactie aanpassen (afvinken / goedkeuren / terugzetten).
  async function resolve(id, status) {
    setPendingId(id);
    try {
      const res = await fetch('/api/transactions/resolve', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, status }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || `Bijwerken faalde (${res.status})`);
      } else {
        await loadReport();
      }
    } catch (err) {
      setError(String(err.message || err));
    } finally {
      setPendingId(null);
    }
  }

  // Handmatig koppelen / ontkoppelen (met verschil wegschrijven).
  async function linkDoc(docId, txId, multi = false) {
    try {
      const res = await fetch('/api/transactions/link', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ docId, txId, multi }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || `Koppelen faalde (${res.status})`);
      } else await loadReport();
    } catch (err) {
      setError(String(err.message || err));
    }
  }

  async function unlinkTx(txId) {
    try {
      const res = await fetch('/api/transactions/link', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ unlink: true, txId }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || `Ontkoppelen faalde (${res.status})`);
      } else await loadReport();
    } catch (err) {
      setError(String(err.message || err));
    }
  }

  // Een boeking of bon verwijderen (met bevestiging).
  async function del(kind, id, label) {
    if (!window.confirm(`Definitief verwijderen?\n\n${label}`)) return;
    try {
      const res = await fetch('/api/delete', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(kind === 'tx' ? { txId: id } : { docId: id }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || `Verwijderen faalde (${res.status})`);
      } else await loadReport();
    } catch (err) {
      setError(String(err.message || err));
    }
  }

  const c = report?.counts;

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>Volledigheidscontrole</h1>
          <p className="subtitle">Bankafschrift uploaden, bonnen koppelen en de lijst leegwerken.</p>
        </div>
      </div>

      {/* Upload */}
      <div className="card" style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          value={account} onChange={(e) => setAccount(e.target.value)}
          placeholder="Rekening (IBAN) — alleen invullen als het afschrift die niet bevat"
          style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #d0d5dd', minWidth: 300 }}
        />
        <label className="btn btn-primary">
          {busy ? 'Bezig…' : '📄 Bankafschrift (CSV/TAB) kiezen'}
          <input
            type="file"
            accept=".csv,.tab,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            disabled={busy}
            style={{ display: 'none' }}
            onChange={(e) => { uploadCsv(e.target.files?.[0]); e.target.value = ''; }}
          />
        </label>
        <button className="btn btn-outline" onClick={loadReport} disabled={busy}>Ververs overzicht</button>
      </div>

      {error && <div className="errbox">{error}</div>}
      {importInfo && (
        <div className="note">
          {importInfo.parsed} regels gelezen · {importInfo.imported} nieuw · {importInfo.replaced ?? 0} vervangen ·{' '}
          {importInfo.duplicates} ongewijzigd · {importInfo.matched} gekoppeld
          {importInfo.warnings?.length ? ` · ${importInfo.warnings.length} overgeslagen` : ''}
          {importInfo.surplus?.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <strong>{importInfo.surplus.length} mogelijk dubbel</strong> — staat vaker in de app dan in dit afschrift.
              Controleer en verwijder zo nodig bij Alle boekingen:
              <ul style={{ margin: '4px 0 0 18px' }}>
                {importInfo.surplus.map((s) => (
                  <li key={s.id}>
                    {s.tx_date} · € {fmt(s.amount)} · {s.counterparty || s.description || '—'}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Statistiek */}
      {c && (
        <div className="stats">
          <div className="stat amber">
            <div className="num">{c.openOut}</div>
            <div className="lbl">Bon ophalen (inkoop){c.outTotal ? ` · € ${fmt(c.outTotal)}` : ''}</div>
          </div>
          <div className="stat purple">
            <div className="num">{c.openIn}</div>
            <div className="lbl">Factuur ontbreekt (verkoop){c.inTotal ? ` · € ${fmt(c.inTotal)}` : ''}</div>
          </div>
          <div className="stat blue">
            <div className="num">{c.suggested}</div>
            <div className="lbl">Ter goedkeuring (geen document?)</div>
          </div>
          <div className="stat green">
            <div className="num">{c.matched}</div>
            <div className="lbl">Document gekoppeld</div>
          </div>
        </div>
      )}

      {/* Tabs */}
      {report && (
        <div className="tabs" style={{ marginBottom: 18 }}>
          <button className={`tab ${tab === 'open' ? 'active' : ''}`} onClick={() => setTab('open')}>
            Openstaand{c ? ` (${c.openOut + c.openIn + c.suggested})` : ''}
          </button>
          <button className={`tab ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>
            Alle boekingen{report.all ? ` (${report.all.length})` : ''}
          </button>
          <button className={`tab ${tab === 'vat' ? 'active' : ''}`} onClick={() => setTab('vat')}>
            BTW per maand
          </button>
        </div>
      )}

      {report && tab === 'open' && (
        <OpenTab report={report} resolve={resolve} pendingId={pendingId} linkDoc={linkDoc} del={del} />
      )}
      {report && tab === 'all' && <AllTab rows={report.all || []} unlinkTx={unlinkTx} del={del} />}
      {report && tab === 'vat' && <VatTab vat={report.vat} />}
    </main>
  );
}

// --- Tab: openstaande uitgaven + terugdraai-sectie ------------------------

function OpenTab({ report, resolve, pendingId, linkDoc, del }) {
  const items = report.items || [];
  const noneNeeded = report.noneNeeded || [];
  const docsWithout = report.docsWithout || [];

  return (
    <>
      <h2 className="section-title">Openstaande posten</h2>
      <p className="subtitle" style={{ marginTop: -4, marginBottom: 12 }}>
        Uitgaven hebben een <b>inkoopbon</b> nodig, bijschrijvingen een <b>uitgaande factuur</b>.
      </p>
      {items.length === 0 ? (
        <div className="empty">✓ Alles afgehandeld — geen openstaande posten.</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <colgroup>
              <col style={{ width: 104 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: '24%' }} />
              <col />
              <col style={{ width: 270 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Datum</th><th style={{ textAlign: 'right' }}>Bedrag</th>
                <th>Tegenpartij</th><th>Omschrijving</th><th>Nodig / actie</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => {
                const sug = t.receipt_status === 'suggested_none';
                const wait = pendingId === t.id;
                const isOut = Number(t.amount) < 0;
                const docWord = isOut ? 'bon' : 'factuur'; // inkoopbon vs uitgaande factuur
                return (
                  <tr key={t.id} className={sug ? 'row-suggested' : ''}>
                    <td className="nowrap">{dt(t.tx_date)}</td>
                    <td className={`num-cell ${isOut ? 'amount-out' : 'amount-in'}`}>
                      {isOut ? '−' : '+'} € {fmt(Math.abs(Number(t.amount)))}
                    </td>
                    <td className="wrap">{t.counterparty || <span className="muted">—</span>}</td>
                    <td className="wrap">{t.description || <span className="muted">—</span>}</td>
                    <td>
                      {sug ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <span className="badge amber">voorgesteld: geen {docWord}</span>
                          <div className="actions">
                            <button className="btn btn-primary btn-sm" disabled={wait} onClick={() => resolve(t.id, 'none_needed')}>Akkoord</button>
                            <button className="btn btn-outline btn-sm" disabled={wait} onClick={() => resolve(t.id, 'open')}>Toch {docWord} nodig</button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <span className={`badge ${isOut ? 'amber' : 'purple'}`}>{isOut ? 'inkoopbon nodig' : 'verkoopfactuur nodig'}</span>
                          <div className="actions">
                            <button className="btn btn-outline btn-sm" disabled={wait} onClick={() => resolve(t.id, 'none_needed')}>
                              ✓ Geen {docWord} nodig
                            </button>
                            <button className="btn btn-danger-ghost btn-sm" onClick={() => del('tx', t.id, `${dt(t.tx_date)} · € ${fmt(Math.abs(Number(t.amount)))} · ${t.counterparty || t.description || ''}`)}>
                              Verwijder
                            </button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {noneNeeded.length > 0 && (
        <>
          <h2 className="section-title">Gemarkeerd als “geen document nodig” ({noneNeeded.length})</h2>
          <div className="table-wrap">
            <table className="tbl">
              <colgroup>
                <col style={{ width: 104 }} /><col style={{ width: 116 }} />
                <col style={{ width: '24%' }} /><col /><col style={{ width: 180 }} />
              </colgroup>
              <thead>
                <tr><th>Datum</th><th style={{ textAlign: 'right' }}>Bedrag</th><th>Tegenpartij</th><th>Omschrijving</th><th>Actie</th></tr>
              </thead>
              <tbody>
                {noneNeeded.map((t) => {
                  const isOut = Number(t.amount) < 0;
                  return (
                    <tr key={t.id}>
                      <td className="nowrap">{dt(t.tx_date)}</td>
                      <td className={`num-cell ${isOut ? 'amount-out' : 'amount-in'}`}>
                        {isOut ? '−' : '+'} € {fmt(Math.abs(Number(t.amount)))}
                      </td>
                      <td className="wrap">{t.counterparty || <span className="muted">—</span>}</td>
                      <td className="wrap">{t.description || <span className="muted">—</span>}</td>
                      <td>
                        <div className="actions">
                          <button className="btn btn-outline btn-sm" disabled={pendingId === t.id} onClick={() => resolve(t.id, 'open')}>
                            Terugzetten
                          </button>
                          <button className="btn btn-danger-ghost btn-sm" onClick={() => del('tx', t.id, `${dt(t.tx_date)} · € ${fmt(Math.abs(Number(t.amount)))} · ${t.counterparty || t.description || ''}`)}>
                            Verwijder
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2 className="section-title">Bonnen zonder transactie</h2>
      {docsWithout.length === 0 ? (
        <div className="empty">✓ Elke bon is gekoppeld.</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <colgroup>
              <col style={{ width: 104 }} /><col style={{ width: 116 }} />
              <col style={{ width: '20%' }} /><col /><col style={{ width: 320 }} />
            </colgroup>
            <thead>
              <tr><th>Datum</th><th style={{ textAlign: 'right' }}>Bedrag</th><th>Leverancier</th><th>Bestand</th><th>Koppelen aan boeking</th></tr>
            </thead>
            <tbody>
              {docsWithout.map((d) => (
                <tr key={d.id}>
                  <td className="nowrap">{dt(d.doc_date)}</td>
                  <td className="num-cell">{d.amount != null ? `€ ${fmt(Number(d.amount))}` : <span className="muted">—</span>}</td>
                  <td className="wrap">{d.vendor || <span className="muted">—</span>}</td>
                  <td className="wrap">{d.attachment_name ? <span style={{ color: '#1d4ed8', textDecoration: 'underline', cursor: 'pointer' }} title="Factuur bekijken" onClick={() => openDoc(d.id, secret)}>{d.attachment_name}</span> : <span className="muted">—</span>}</td>
                  <td>
                    <DocLink doc={d} candidates={items} linkDoc={linkDoc} />
                    <button className="btn btn-danger-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => del('doc', d.id, `Bon: ${d.attachment_name || d.vendor || d.id}`)}>
                      Verwijder bon
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// Kies handmatig een banktransactie om aan deze bon te koppelen; toont het verschil.
function LinkPicker({ doc, candidates, linkDoc }) {
  const [txId, setTxId] = useState('');
  const [busy, setBusy] = useState(false);
  const docAmt = Number(doc.amount);

  // Kandidaten sorteren op bedrag-nabijheid t.o.v. de bon.
  const sorted = [...candidates].sort(
    (a, b) => Math.abs(Math.abs(Number(a.amount)) - docAmt) - Math.abs(Math.abs(Number(b.amount)) - docAmt),
  );
  const chosen = sorted.find((t) => String(t.id) === txId);
  const diff = chosen ? Math.round((Math.abs(Number(chosen.amount)) - docAmt) * 100) / 100 : null;

  async function go() {
    if (!chosen) return;
    setBusy(true);
    await linkDoc(doc.id, chosen.id);
    setBusy(false);
  }

  if (!candidates.length) return <span className="muted">geen openstaande boekingen</span>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <select className="select" value={txId} onChange={(e) => setTxId(e.target.value)} disabled={busy}>
        <option value="">— kies boeking —</option>
        {sorted.slice(0, 12).map((t) => {
          const a = Number(t.amount);
          return (
            <option key={t.id} value={t.id}>
              {dt(t.tx_date)} · {a < 0 ? '−' : '+'}€{fmt(Math.abs(a))} · {(t.counterparty || t.description || '').slice(0, 28)}
            </option>
          );
        })}
      </select>
      <div className="actions" style={{ alignItems: 'center' }}>
        <button className="btn btn-primary btn-sm" disabled={!chosen || busy} onClick={go}>Koppel</button>
        {diff != null && diff !== 0 && (
          <span className="badge amber">verschil € {fmt(Math.abs(diff))} wegschrijven</span>
        )}
        {diff === 0 && <span className="badge green">exact</span>}
      </div>
    </div>
  );
}

// --- Tab: alle boekingen --------------------------------------------------

function AllTab({ rows, unlinkTx, del }) {
  return (
    <div className="table-wrap">
      <table className="tbl">
        <colgroup>
          <col style={{ width: 104 }} /><col style={{ width: 120 }} />
          <col style={{ width: '24%' }} /><col /><col style={{ width: 240 }} />
        </colgroup>
        <thead>
          <tr><th>Datum</th><th style={{ textAlign: 'right' }}>Bedrag</th><th>Tegenpartij</th><th>Omschrijving</th><th>Bon</th></tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const amt = Number(t.amount);
            const diff = t.match_diff != null ? Number(t.match_diff) : null;
            return (
              <tr key={t.id}>
                <td className="nowrap">{dt(t.tx_date)}</td>
                <td className={`num-cell ${amt < 0 ? 'amount-out' : 'amount-in'}`}>
                  {amt < 0 ? '−' : '+'} € {fmt(Math.abs(amt))}
                </td>
                <td className="wrap">{t.counterparty || <span className="muted">—</span>}</td>
                <td className="wrap">{t.description || <span className="muted">—</span>}</td>
                <td>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {t.matched_doc_id ? <span style={{ cursor: 'pointer' }} title="Factuur bekijken" onClick={() => openDoc(t.matched_doc_id, secret)}>{bonBadge(t)}</span> : bonBadge(t)}
                    {t.matched_doc_id && diff != null && diff !== 0 && (
                      <span className="badge amber">verschil € {fmt(Math.abs(diff))} weggeschreven</span>
                    )}
                    <div className="actions">
                      {t.matched_doc_id && (
                        <button className="btn btn-outline btn-sm" onClick={() => unlinkTx(t.id)}>Ontkoppelen</button>
                      )}
                      <button className="btn btn-danger-ghost btn-sm" onClick={() => del('tx', t.id, `${dt(t.tx_date)} · € ${fmt(Math.abs(amt))} · ${t.counterparty || t.description || ''}`)}>Verwijder</button>
                    </div>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function bonBadge(t) {
  const isOut = Number(t.amount) < 0;
  const docWord = isOut ? 'bon' : 'factuur';
  if (t.matched_doc_id) return <span className="badge green">● document gekoppeld</span>;
  if (t.receipt_status === 'none_needed') return <span className="badge gray">geen {docWord} nodig</span>;
  if (t.receipt_status === 'suggested_none') return <span className="badge blue">geen {docWord}?</span>;
  return <span className={`badge ${isOut ? 'amber' : 'purple'}`}>{isOut ? 'inkoopbon nodig' : 'verkoopfactuur nodig'}</span>;
}

// --- Tab: BTW per maand ---------------------------------------------------

function VatTab({ vat }) {
  const months = vat?.months || [];
  const quarters = vat?.quarters || [];
  const [open, setOpen] = useState({});

  if (!months.length) {
    return <div className="empty">Nog geen boekingen om BTW over te berekenen.</div>;
  }
  const toggle = (m) => setOpen((o) => ({ ...o, [m]: !o[m] }));
  const tot = months.reduce(
    (a, m) => ({ output: a.output + m.output, input: a.input + m.input, reserve: a.reserve + m.reserve, estimated: a.estimated + m.estimated }),
    { output: 0, input: 0, reserve: 0, estimated: 0 },
  );

  return (
    <>
      <p className="subtitle" style={{ marginTop: 0, marginBottom: 12 }}>
        Op basis van de boekingen. Echte BTW van de gekoppelde bon waar aanwezig, anders een{' '}
        <b>21%-schatting</b>; posten “geen document nodig” tellen als 0%. Klik een maand uit
        om alle posten te zien.
      </p>

      <h2 className="section-title" style={{ marginTop: 4 }}>Per kwartaal</h2>
      <div className="table-wrap">
        <table className="tbl">
          <colgroup><col style={{ width: 140 }} /><col /><col /><col /><col style={{ width: 150 }} /></colgroup>
          <thead>
            <tr>
              <th>Kwartaal</th>
              <th style={{ textAlign: 'right' }}>Af te dragen</th>
              <th style={{ textAlign: 'right' }}>Terug te vorderen</th>
              <th style={{ textAlign: 'right' }}>Te reserveren</th>
              <th style={{ textAlign: 'right' }}>waarvan geschat</th>
            </tr>
          </thead>
          <tbody>
            {quarters.map((q) => (
              <tr key={q.quarter}>
                <td className="nowrap"><b>{q.quarter}</b></td>
                <td className="num-cell">€ {fmt(q.output)}</td>
                <td className="num-cell">€ {fmt(q.input)}</td>
                <td className="num-cell" style={{ color: q.reserve >= 0 ? '#b54708' : '#027a48' }}><b>€ {fmt(q.reserve)}</b></td>
                <td className="num-cell muted">{q.estimated ? `€ ${fmt(q.estimated)}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Per maand <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>(klik om uit te klappen)</span></h2>
      <div className="table-wrap">
        <table className="tbl">
          <colgroup><col style={{ width: 200 }} /><col /><col /><col /><col style={{ width: 150 }} /></colgroup>
          <thead>
            <tr>
              <th>Maand</th>
              <th style={{ textAlign: 'right' }}>Af te dragen (verkoop)</th>
              <th style={{ textAlign: 'right' }}>Terug te vorderen (inkoop)</th>
              <th style={{ textAlign: 'right' }}>Te reserveren</th>
              <th style={{ textAlign: 'right' }}>waarvan geschat</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <Fragment key={m.month}>
                <tr onClick={() => toggle(m.month)} style={{ cursor: 'pointer' }}>
                  <td className="nowrap"><span className="muted">{open[m.month] ? '▾' : '▸'}</span> <b>{maand(m.month)}</b></td>
                  <td className="num-cell">€ {fmt(m.output)}</td>
                  <td className="num-cell">€ {fmt(m.input)}</td>
                  <td className="num-cell" style={{ color: m.reserve >= 0 ? '#b54708' : '#027a48' }}>€ {fmt(m.reserve)}</td>
                  <td className="num-cell muted">{m.estimated ? `€ ${fmt(m.estimated)}` : '—'}</td>
                </tr>
                {open[m.month] && (
                  <tr>
                    <td colSpan={5} style={{ padding: 0, background: '#fafbfc' }}>
                      <MonthDetail rows={m.rows} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            <tr style={{ borderTop: '2px solid #e5e7eb' }}>
              <td className="nowrap"><b>Totaal</b></td>
              <td className="num-cell"><b>€ {fmt(tot.output)}</b></td>
              <td className="num-cell"><b>€ {fmt(tot.input)}</b></td>
              <td className="num-cell"><b>€ {fmt(tot.reserve)}</b></td>
              <td className="num-cell muted">{tot.estimated ? `€ ${fmt(tot.estimated)}` : '—'}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="note">
        “Te reserveren” = af te dragen − terug te vorderen. Hoe meer bonnen je koppelt, hoe
        kleiner het geschatte deel en hoe nauwkeuriger het bedrag.
      </div>
    </>
  );
}

// Detailregels (alle posten) onder een uitgeklapte maand.
function MonthDetail({ rows }) {
  return (
    <table className="tbl" style={{ background: 'transparent' }}>
      <colgroup><col style={{ width: 110 }} /><col style={{ width: 120 }} /><col style={{ width: '26%' }} /><col /><col style={{ width: 230 }} /></colgroup>
      <thead>
        <tr>
          <th style={{ paddingLeft: 28 }}>Datum</th>
          <th style={{ textAlign: 'right' }}>Bedrag</th>
          <th>Tegenpartij</th><th>Omschrijving</th><th style={{ textAlign: 'right' }}>BTW</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const out = r.direction === 'output';
          const badge = r.source === 'bon' ? 'green' : r.source === 'schatting' ? 'amber' : 'gray';
          const label = r.source === 'bon' ? 'uit bon' : r.source === 'schatting' ? '21% schatting' : 'geen BTW';
          return (
            <tr key={r.id}>
              <td className="nowrap" style={{ paddingLeft: 28 }}>{dt(r.tx_date)}</td>
              <td className={`num-cell ${r.amount < 0 ? 'amount-out' : 'amount-in'}`}>{r.amount < 0 ? '−' : '+'} € {fmt(Math.abs(r.amount))}</td>
              <td className="wrap">{r.counterparty || <span className="muted">—</span>}</td>
              <td className="wrap">{r.description || <span className="muted">—</span>}</td>
              <td style={{ textAlign: 'right' }}>
                <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>€ {fmt(r.vat)} · {out ? 'verkoop' : 'inkoop'}</span>
                  <span className={`badge ${badge}`}>{label}</span>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const MAANDEN = ['', 'januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
function maand(ym) {
  const [y, m] = ym.split('-');
  return `${MAANDEN[Number(m)]} ${y}`;
}

function fmt(n) {
  return Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Datum (ISO of YYYY-MM-DD) -> dd-mm-jjjj, zonder tijdzone-gedoe.
function dt(s) {
  if (!s) return '—';
  const m = String(s).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(s);
}

// Koppelen met de optie 'termijnfactuur': dezelfde factuur aan meerdere betalingen hangen (bv. een jaarfactuur).
function DocLink({ doc, candidates, linkDoc }) {
  const [multi, setMulti] = useState(!!doc.multi);
  return (
    <div>
      <LinkPicker doc={doc} candidates={candidates} linkDoc={(docId, txId) => linkDoc(docId, txId, multi)} />
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12.5, color: '#667085' }}>
        <input type="checkbox" checked={multi} disabled={!!doc.multi} onChange={(e) => setMulti(e.target.checked)} />
        Termijnfactuur (meerdere betalingen)
      </label>
    </div>
  );
}
