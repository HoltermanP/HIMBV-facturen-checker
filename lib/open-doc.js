// Open een opgeslagen factuur/bon in een nieuw tabblad. Het venster wordt direct bij de klik geopend
// (anders blokkeert de browser de pop-up); daarna wordt het bestand met het token opgehaald.
export async function openDoc(id, secret) {
  const w = window.open('', '_blank');
  if (w) w.document.write('<p style="font-family:system-ui;padding:20px">Factuur laden…</p>');
  try {
    const res = await fetch(`/api/documents?id=${id}`, { headers: { authorization: `Bearer ${secret}` }, cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'Van dit document is geen bestand bewaard.' : `Laden faalde (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    if (w) w.location.href = url; else window.location.href = url;
  } catch (e) {
    if (w) { w.document.body.innerHTML = `<p style="font-family:system-ui;padding:20px">${String(e.message || e)}</p>`; } else alert(String(e.message || e));
  }
}
