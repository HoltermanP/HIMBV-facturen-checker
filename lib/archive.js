// Eenduidige bestandsnaam voor de archiefmap:
//   YYYY-MM-DD_Leverancier_123.45_0042.pdf
// datum = factuurdatum (anders ontvangstdatum), bedrag incl. btw, laatste deel = id uit de database
// (garandeert unieke namen).

const EXT_BY_TYPE = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif',
  'image/webp': 'webp', 'image/gif': 'gif', 'image/tiff': 'tif',
};

function isoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const m = String(v).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
}

function cleanVendor(v) {
  const s = String(v || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // accenten weg
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'Onbekend';
}

export function archiveName({ id, doc_date, created_at, vendor, amount, file_type, attachment_name }) {
  const date = isoDate(doc_date) || isoDate(created_at) || '0000-00-00';
  const amt = amount == null || amount === '' ? 'onbekend' : Number(amount).toFixed(2);
  const extFromName = (String(attachment_name || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/) || [])[1];
  const ext = EXT_BY_TYPE[file_type] || extFromName || 'bin';
  return `${date}_${cleanVendor(vendor)}_${amt}_${String(id).padStart(4, '0')}.${ext}`;
}
