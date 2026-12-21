// Kostenanalyse: deelt kostenregels in naar cluster > leverancier > soort (bv. AI > Anthropic > API).
// Alleen presentatie; de grootboekrekening (bv. 4400 Kantoor- en ICT-kosten) blijft ongewijzigd.

// Anthropic/OpenAI: het factuurnummer begint met een vast account-id. Abonnementen (Claude Max/Pro, ChatGPT Plus)
// zijn maandelijks terugkerend; API-tegoed wordt onregelmatig bijgekocht.
const PREFIX_TYPE = {
  '7157XXWU': 'Abonnement', // Anthropic, maandelijks 21,78 / 108,90 / 217,80
  ZIMVPZPT: 'API',          // Anthropic, onregelmatig tegoed
  '9BF0758D': 'API',        // Anthropic Ireland
  '2C1T6UAH': 'API',        // OpenAI, API-tegoed
  '85B9A473': 'Abonnement', // OpenAI, ChatGPT Plus
};

const VENDORS = [
  { re: /anthropic/, cluster: 'AI', group: 'Anthropic', ai: true, dflt: 'Overig (controleer)' },
  { re: /openai/, cluster: 'AI', group: 'OpenAI', ai: true, dflt: 'API' },
  { re: /strato/, cluster: 'Hosting & domeinen', group: 'STRATO', types: [[/domein/, 'Domeinen'], [/hosting|mail/, 'Hosting']], dflt: 'Hosting en domeinen (niet gespecificeerd)' },
  { re: /vercel/, cluster: 'Hosting & domeinen', group: 'Vercel', dflt: 'Hosting' },
  { re: /neon/, cluster: 'Hosting & domeinen', group: 'Neon', dflt: 'Database' },
  { re: /render services|render\.com/, cluster: 'Hosting & domeinen', group: 'Render', dflt: 'Hosting' },
  { re: /transip/, cluster: 'Hosting & domeinen', group: 'TransIP', dflt: 'Domeinen' },
  { re: /kpn/, cluster: 'Telefoon & internet', group: 'KPN', dflt: 'Internet en telefonie' },
  { re: /simyo/, cluster: 'Telefoon & internet', group: 'Simyo', dflt: 'Mobiel abonnement' },
  { re: /coolblue|amazon|bol\.com|sbvr|123inkt|mediamarkt/, cluster: 'Hardware & kantoorartikelen', group: null, dflt: 'Aanschaf' },
  { re: /digidentity|microsoft|google|adobe|autodesk|github|notion|slack|zoom|dropbox|canva|cijfermeesters|basecone/, cluster: 'Software & diensten', group: null, dflt: 'Abonnement' },
];

const cap = (s) => String(s || 'Onbekend').replace(/\s+(b\.?v\.?|gmbh|inc\.?|llc|pbc|limited|opco)\b.*$/i, '').replace(/,\s*$/, '').trim() || 'Onbekend';

const ACCT_CLUSTER = { '4000': 'Inkoop & uitbesteed werk', '4100': 'Personeel', '4200': 'Huisvesting', '4300': 'Auto & reizen', '4500': 'Verzekeringen', '4600': 'Advies & administratie', '4700': 'Marketing & representatie', '4710': 'Hotel & horeca', '4800': 'Bankkosten', '4850': 'Afschrijvingen', '4950': 'Managementvergoeding' };

export function classifyCost(meta, desc = '', account = '') {
  const vendor = String(meta?.vendor || '');
  const text = `${vendor} ${meta?.file || ''} ${meta?.inv || ''} ${desc}`.toLowerCase();
  const v = VENDORS.find((x) => x.re.test(text));
  if (!v) {
    const g = cap(vendor || desc.split(/[ ,]/)[0]).replace(/\s+\d+$/, '').replace(/\s+(nld agent|investeringen)$/i, '');
    return { cluster: ACCT_CLUSTER[account] || 'Overige kosten', group: g, type: 'Overig' };
  }
  const group = v.group || cap(vendor || desc.split(/[ ,]/)[0]);
  let type = v.dflt;
  if (v.ai) {
    const pre = text.match(/\b([0-9a-z]{8})-\d{3,}/i) || text.match(/invoice-([0-9a-z]{8})/i);
    const key = pre ? pre[1].toUpperCase() : '';
    if (PREFIX_TYPE[key]) type = PREFIX_TYPE[key];
    else if (/\bapi\b|credit/.test(text)) type = 'API';
    else if (/\bmax\b|\bpro\b|\bplus\b|\bteam\b|subscription|abonnement/.test(text)) type = 'Abonnement';
  } else if (v.types) {
    const t = v.types.find(([re]) => re.test(text));
    if (t) type = t[1];
  }
  return { cluster: v.cluster, group, type };
}
