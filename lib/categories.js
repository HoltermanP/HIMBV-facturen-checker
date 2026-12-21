// W&V-rubrieken. type: 'revenue' (opbrengst) | 'cost' (kosten) | 'excluded' (niet in het resultaat:
// balans-/privé-/belastingposten). noVat: er zit normaal geen btw in; dan geen 21%-schatting.
export const CATEGORIES = [
  { key: 'omzet', label: 'Omzet', type: 'revenue' },
  { key: 'overige_opbrengsten', label: 'Overige opbrengsten', type: 'revenue' },
  { key: 'rente_opbrengst', label: 'Rente-opbrengsten', type: 'revenue', noVat: true },

  { key: 'inkoop', label: 'Inkoop / uitbesteed werk', type: 'cost' },
  { key: 'personeel', label: 'Personeelskosten', type: 'cost', noVat: true },
  { key: 'huisvesting', label: 'Huisvesting', type: 'cost' },
  { key: 'auto_reis', label: 'Auto- en reiskosten', type: 'cost' },
  { key: 'kantoor_ict', label: 'Kantoor- en ICT-kosten', type: 'cost' },
  { key: 'verzekeringen', label: 'Verzekeringen', type: 'cost', noVat: true },
  // both: telt als kosten bij afschrijvingen en als opbrengst bij bijschrijvingen (betaler vs. ontvanger).
  { key: 'managementvergoeding', label: 'Managementvergoeding', type: 'cost', both: true, intercompany: true },
  { key: 'advies_admin', label: 'Advies- en administratiekosten', type: 'cost' },
  { key: 'horeca_hotel', label: 'Hotel- en horecakosten', type: 'cost', noVat: true, noDeduct: true },
  { key: 'marketing', label: 'Marketing en representatie', type: 'cost' },
  { key: 'bank_rente', label: 'Bankkosten en rente', type: 'cost', noVat: true },
  { key: 'overige_kosten', label: 'Overige kosten', type: 'cost' },

  { key: 'btw', label: 'Belastingdienst – btw', type: 'excluded', noVat: true },
  { key: 'vpb', label: 'Belastingdienst – vennootschapsbelasting (vpb)', type: 'excluded', noVat: true },
  { key: 'prive', label: 'Privé / rekening-courant DGA', type: 'excluded', noVat: true },
  { key: 'intern', label: 'Rekening-courant andere BV / interne overboeking', type: 'excluded', noVat: true },
  { key: 'intern_spaar', label: 'Overboeking eigen spaar-/betaalrekening (reservering)', type: 'excluded', noVat: true },
  { key: 'financiering', label: 'Lening, financiering, dividend', type: 'excluded', noVat: true },
  { key: 'investering', label: 'Investering / aanschaf bedrijfsmiddel', type: 'excluded' },
];

export const CATEGORY_BY_KEY = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));
