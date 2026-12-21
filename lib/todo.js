// Takenlijst: wat moet er nog gebeuren om de boekhouding bij te houden? Per administratie.
// Gebruikt voor het blok "Te doen" op de startpagina en de wekelijkse overzichtsmail.
import { loadEntities, loadBooks } from './books.js';
import { closingOverview } from './closing.js';
import { flatten, saldoMap, vatReturn, bankCode } from './gl.js';

const r2 = (n) => Math.round(n * 100) / 100;
const eur = (n) => `€ ${Number(n).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmy = (d) => String(d).slice(0, 10).split('-').reverse().join('-');
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86_400_000);
const CAPITALIZE_FROM = 450; // bedrijfsmiddelen vanaf dit bedrag (excl. btw) horen op de balans

export async function buildTodo(today = new Date().toISOString().slice(0, 10)) {
  const year = Number(today.slice(0, 4));
  const out = [];
  for (const e of await loadEntities()) {
    const items = [];
    const add = (level, text, link = null) => items.push({ level, text, link });
    const books = await loadBooks(e.id, { asOf: today });
    if (!books.banks.length || !books.entries.length) {
      add('warn', 'Nog geen bankafschrift geüpload of rekening toegewezen.', '/administratie');
      out.push({ entity: { id: Number(e.id), name: e.name }, items });
      continue;
    }
    const entries = books.entries.filter((x) => x.date <= today);
    const lines = flatten(entries);
    const m = saldoMap(lines, null, today);
    const debit = (c) => r2((m.get(c)?.d || 0) - (m.get(c)?.c || 0));
    const co = await closingOverview(e.id, year, books, entries, today);
    for (const c of co.checks) if (!c.ok) add('warn', `${c.label}: ${c.detail || 'nog niet in orde'}`, c.link);

    // Btw-aangifte van het laatst afgelopen kwartaal.
    const cq = Math.ceil(Number(today.slice(5, 7)) / 3);
    const py = cq === 1 ? year - 1 : year;
    const pq = cq === 1 ? 4 : cq - 1;
    // Alleen als er nog btw openstaat bij de Belastingdienst (rekening 2120); een betaalde aangifte telt niet meer.
    if (!co.closedPeriods.includes(`${py}-Q${pq}`) && co.reserve.btwOpen > 1) {
      const v = vatReturn(entries, py)[pq - 1];
      const deadline = new Date(Date.UTC(py, pq * 3 + 1, 0)).toISOString().slice(0, 10); // laatste dag van de maand na het kwartaal
      if (v && (Math.abs(v.totalDue) > 0.5 || v.voorbelasting > 0.5)) {
        const left = daysBetween(today, deadline);
        add(left < 14 ? 'warn' : 'info', `Btw-aangifte ${py} Q${pq}: ${v.totalDue >= 0 ? 'te betalen' : 'terug te vragen'} ${eur(Math.abs(v.totalDue))}, uiterlijk ${dmy(deadline)}${left < 0 ? ' (te laat)' : ''}. Sluit het kwartaal af na het indienen.`, '/boekhouding');
      }
    }

    // Afschriften bij? En beginsaldo bekend?
    const openingManual = entries.some((x) => x.src === 'opening' && !String(x.ref).startsWith('openbank:'));
    for (const b of books.banks) {
      const code = bankCode(b.account);
      const last = lines.filter((l) => l.a === code && l.src === 'bank').reduce((mx, l) => (l.date > mx ? l.date : mx), '');
      const name = b.label || b.account;
      if (!last) add('warn', `${name}: nog geen boekingen. Upload een afschrift.`, '/check');
      else if (daysBetween(last, today) > 35) add('warn', `${name}: laatste boeking is van ${dmy(last)}. Upload een nieuw afschrift.`, '/check');
      if (last && b.opening_balance == null && !openingManual) add('info', `${name}: beginsaldo onbekend. Upload het oudste afschrift opnieuw (ABN TAB-export), dan neemt de app het beginsaldo over.`, '/check');
    }

    const cred = r2(-debit('2000'));
    if (cred > 0.5) add('info', `Openstaande crediteuren: ${eur(cred)}. Betaal ze, of zet ze op "privé betaald".`, '/inkoop');
    const deb = debit('1100');
    if (deb > 0.5) add('info', `Openstaande debiteuren: ${eur(deb)}.`, '/verkoop');
    const dga = r2(-debit('2400'));
    if (dga > 0.5) add('info', `De BV is jou ${eur(dga)} schuldig (privé betaalde kosten). Maak het over met rubriek "Privé / rekening-courant DGA".`, '/boekhouding');
    if (co.reserve.gap < -1) add(co.reserve.hasSpaar ? 'warn' : 'info', `Reservering: nodig ${eur(co.reserve.needed)} voor btw en vpb, op de spaarrekening staat ${eur(co.reserve.spaarSaldo)}. Tekort ${eur(-co.reserve.gap)}.`, '/boekhouding');

    // Grote aankopen die als kosten zijn geboekt: mogelijk activeren (rubriek Investering).
    const big = lines.filter((l) => l.a === '4400' && l.d >= CAPITALIZE_FROM && l.date.startsWith(String(year)) && (l.src === 'bank' || l.src === 'invoice'));
    for (const l of big) add('info', `Aankoop van ${eur(l.d)} op ${dmy(l.date)} (${String(l.desc).slice(0, 50)}) staat onder kosten. Vanaf € ${CAPITALIZE_FROM} hoort een bedrijfsmiddel onder rubriek "Investering"; de app schrijft dan zelf af.`, '/wv');

    out.push({ entity: { id: Number(e.id), name: e.name }, items });
  }
  return { date: today, entities: out, count: out.reduce((s, x) => s + x.items.filter((i) => i.level === 'warn').length, 0) };
}

export function todoHtml(todo, appUrl = '') {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const blocks = todo.entities.map((e) => `<h3 style="margin:18px 0 6px">${esc(e.entity.name)}</h3>${e.items.length
    ? `<ul style="margin:0;padding-left:18px">${e.items.map((i) => `<li style="margin:4px 0">${i.level === 'warn' ? '<b>Actie:</b> ' : ''}${esc(i.text)}${i.link && appUrl ? ` <a href="${appUrl}${i.link}">openen</a>` : ''}</li>`).join('')}</ul>`
    : '<p style="margin:0;color:#667085">Niets te doen.</p>'}`).join('');
  return `<div style="font-family:system-ui,Arial,sans-serif;font-size:14px;color:#101828"><p>Stand van de boekhouding op ${dmy(todo.date)}.</p>${blocks}</div>`;
}
