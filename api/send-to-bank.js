import crypto from 'node:crypto';
import { renderOwnershipEmail, validateOwnershipEmail } from '../src/lib/ownershipEmail.js';

// Vercel Serverless Function — Invia pratica alla banca via Resend
// Sostituisce la Supabase Edge Function send-to-bank (BOOT_ERROR sul progetto fhieppjqlefdlanvrpik)

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fhieppjqlefdlanvrpik.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const RESEND_KEY   = process.env.RESEND_API_KEY;
// Il mittente documentale è separato da quello delle altre notifiche.
// Non riutilizzare un vecchio FROM_EMAIL su stedasrls.it o un dominio Gmail.
export function resolveDocumentSender(environment = process.env) {
  for (const candidate of [environment.DOCUMENT_FROM_EMAIL, environment.FROM_EMAIL]) {
    const value = typeof candidate === 'string' ? candidate.trim() : '';
    if (/[\r\n]/.test(value)) continue;
    if (/^(?:[^<>\r\n]+<)?[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@daddino\.com>?$/i.test(value)
      && (value.includes('<') === value.endsWith('>'))) {
      return value;
    }
  }
  return 'Credifile <docflow@daddino.com>';
}
const FROM = resolveDocumentSender();
const APP          = process.env.APP_URL      || 'https://credifile-eosin.vercel.app';
// Casella archivio obbligatoria per ogni comunicazione documentale.
// È configurabile lato server, senza esporre l'indirizzo nel frontend.
const ARCHIVE_CC   = (process.env.DOCUMENT_ARCHIVE_EMAIL || 'pratiche.credifile@gmail.com').trim().toLowerCase();

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, apikey, x-client-info',
  'Content-Type': 'application/json',
};

function normalizeReplyEmail(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null;
  const email = value.trim();
  return email.length <= 254
    && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(email)
    ? email
    : null;
}

const DEFAULT_DOCUMENT_REPLY_CONTACT = {
  id: null,
  nome: "Stefano D'Addino",
  email: 'stefano@daddino.com',
  ruolo: 'super_admin',
};

// La scelta avviene solo lato server: agente assegnato → Stefano D'Addino.
// Non si sceglie una segreteria generica né il superadmin che sta inviando.
async function resolveDocumentReplyContact(practice, headers) {
  const agentEmail = normalizeReplyEmail(practice.agent?.email);
  if (agentEmail) {
    return { ...practice.agent, email: agentEmail, ruolo: 'agente' };
  }

  const profilesResponse = await fetch(
    `${SUPABASE_URL}/rest/v1/admin_profiles?ruolo=eq.super_admin&select=id,nome,email,ruolo&order=created_at.asc,id.asc`,
    { headers },
  );
  if (!profilesResponse.ok) throw new Error('Lettura referenti non riuscita');
  const profiles = await profilesResponse.json();
  if (!Array.isArray(profiles)) throw new Error('Risposta referenti non valida');
  const validProfiles = profiles
    .map(profile => ({ ...profile, email: normalizeReplyEmail(profile.email) }))
    .filter(profile => profile.email);
  const stefanoEmail = normalizeReplyEmail(DEFAULT_DOCUMENT_REPLY_CONTACT.email);
  const stefanoProfile = validProfiles.find(profile => profile.email.toLowerCase() === stefanoEmail);
  return stefanoProfile ?? { ...DEFAULT_DOCUMENT_REPLY_CONTACT, email: stefanoEmail };
}

// ── helper colore score ────────────────────────────────────────────────────
function scoreColor(s) {
  if (s == null) return '#888';
  if (s >= 70) return '#16a34a';
  if (s >= 40) return '#d97706';
  return '#dc2626';
}
function scoreLabel(s) {
  if (s == null) return 'N/D';
  if (s >= 70) return 'Buono';
  if (s >= 40) return 'Medio';
  return 'Basso';
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && !Number.isNaN(v);
}

function safeNum(v) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && !Number.isNaN(n) ? n.toFixed(2) : 'N/D';
}

function safeFmt(n) {
  const num = typeof n === 'number' ? n : Number(n);
  return Number.isFinite(num) && !Number.isNaN(num) ? num.toLocaleString('it-IT') : '—';
}

function formatRomeDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });
}

function safeSection(content) {
  if (content == null) return '';
  const str = String(content).trim();
  if (!str) return '';
  if (/\b(?:NaN|Invalid Date|undefined)\b/i.test(str)) return '';
  const textOnly = str.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!textOnly) return '';
  if (/^(?:null|Non calcolato|N\/D)$/i.test(textOnly)) return '';
  return str;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function safeAttachmentName(value) {
  return String(value ?? 'cliente')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'cliente';
}

function getStructuralSignalId(signal) {
  return [signal?.tipo, signal?.categoria, signal?.titolo, signal?.descrizione]
    .map(value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('it-IT').trim())
    .join('|');
}

function formatPercentage(value) {
  if (value == null || String(value).trim() === '') return 'n.d.';
  const normalized = String(value).trim().replace(',', '.').replace(/%/g, '');
  const number = Number(normalized);
  return Number.isFinite(number)
    ? `${number.toLocaleString('it-IT', { maximumFractionDigits: 4 })}%`
    : `${String(value).trim()}%`;
}

function buildOwnershipEmailSection(client, clientDetails = {}) {
  const source = { ...(clientDetails ?? {}), ...(client ?? {}) };
  const soci = Array.isArray(source.soci) ? source.soci : [];
  const amministratori = Array.isArray(source.amministratori) ? source.amministratori : [];
  if (soci.length === 0 && amministratori.length === 0) return '';

  const administratorRows = amministratori
    .filter(administrator => administrator && (administrator.nome || administrator.carica))
    .map((administrator, index) => `
      <tr style="background:${index % 2 === 0 ? '#fff' : '#f8fafc'};">
        <td style="padding:6px 10px;color:#64748b;width:38%;">${escapeHtml(administrator.carica || 'Amministratore')}</td>
        <td style="padding:6px 10px;font-weight:600;color:#1e293b;">${escapeHtml(administrator.nome || 'Non indicato')}</td>
      </tr>`)
    .join('');

  const shareholderRows = soci
    .filter(shareholder => shareholder && shareholder.nome)
    .map((shareholder, index) => `
      <tr style="background:${index % 2 === 0 ? '#fff' : '#f8fafc'};">
        <td style="padding:6px 10px;color:#374151;font-weight:600;">${escapeHtml(shareholder.nome)}</td>
        <td style="padding:6px 10px;text-align:right;color:#1e3a5f;font-weight:700;white-space:nowrap;">${escapeHtml(formatPercentage(shareholder.percentuale))}</td>
      </tr>`)
    .join('');

  const companyName = source.ragione_sociale || 'Società';
  const companyIdentifier = source.piva || source.codice_fiscale;
  const companyMeta = [
    companyIdentifier ? `P.IVA/C.F. ${escapeHtml(companyIdentifier)}` : '',
    source.capitale_sociale != null ? `Capitale sociale € ${safeFmt(source.capitale_sociale)}` : '',
  ].filter(Boolean).join(' · ');

  return `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  🧩 Partecipogramma societario
</h3>
<div style="margin-top:8px;border:1px solid #dbe4ee;border-radius:8px;overflow:hidden;">
  <div style="background:#f8fafc;padding:10px 12px;border-bottom:1px solid #e2e8f0;">
    <strong style="color:#1e293b;">${escapeHtml(companyName)}</strong>
    ${companyMeta ? `<div style="margin-top:3px;font-size:11px;color:#64748b;">${companyMeta}</div>` : ''}
  </div>
  ${administratorRows ? `
  <div style="padding:9px 12px 4px;font-size:12px;font-weight:700;color:#475569;">👤 Amministratori</div>
  <table style="width:100%;border-collapse:collapse;font-size:12px;">
    <tbody>${administratorRows}</tbody>
  </table>` : ''}
  ${shareholderRows ? `
  <div style="padding:12px 12px 4px;font-size:12px;font-weight:700;color:#475569;">📊 Soci e quote</div>
  <table style="width:100%;border-collapse:collapse;font-size:12px;">
    <thead><tr style="background:#eff6ff;">
      <th style="padding:6px 10px;text-align:left;color:#1e3a5f;font-weight:700;">Socio</th>
      <th style="padding:6px 10px;text-align:right;color:#1e3a5f;font-weight:700;">Quota</th>
    </tr></thead>
    <tbody>${shareholderRows}</tbody>
  </table>` : ''}
</div>`;
}

// ── calcolaScore (replica IndiceBancabilita.tsx) ───────────────────────────
function calcolaScoreNode(valore, ottimo, suff, critica, inverso) {
  if (ottimo === null || suff === null || critica === null) return 50;
  if (!inverso) {
    if (valore >= ottimo) return 100;
    if (valore <= critica) return 0;
    if (valore >= suff) return 55 + ((valore - suff) / (ottimo - suff)) * 45;
    return ((valore - critica) / (suff - critica)) * 55;
  } else {
    if (valore <= ottimo) return 100;
    if (valore >= critica) return 0;
    if (valore <= suff) return 55 + ((suff - valore) / (suff - ottimo)) * 45;
    return ((critica - valore) / (critica - suff)) * 55;
  }
}

// ── helper: estrae KPI "piatti" dal JSON annidato ──────────────────────────
function flattenKpi(kpiJson) {
  if (!kpiJson) return [];
  const rows = [];
  for (const area of Object.values(kpiJson)) {
    if (typeof area !== 'object' || !area) continue;
    for (const entry of Object.values(area)) {
      // Supporta sia entry.value (vecchio) sia entry.valore (nuovo)
      const valoreNum = entry?.valore ?? entry?.value ?? null;
      if (valoreNum == null) continue;
      const formatted = entry?.formatted
        ?? (typeof valoreNum === 'number'
            ? (Number.isInteger(valoreNum) ? String(valoreNum) : safeNum(valoreNum))
            : String(valoreNum));
      rows.push({
        label:    entry?.label ?? '—',
        value:    formatted,
        valore:   typeof valoreNum === 'number' ? valoreNum : parseFloat(valoreNum) || null,
        semaforo: entry?.semaforo ?? 'nd',
      });
    }
  }
  return rows; // nessun limite: tutti i KPI
}

// ── commento testuale per singolo KPI ─────────────────────────────────────
function kpiComment(label, valore, semaforo) {
  if (valore === null || semaforo === 'nd') return 'Dato non disponibile.';
  const v = valore;
  switch (label) {
    case 'Current Ratio':
      if (semaforo === 'verde') return v >= 2 ? 'Ottima liquidità a breve termine.' : 'Buona copertura delle passività a breve.';
      if (semaforo === 'giallo') return 'Liquidità sufficiente ma da monitorare.';
      return 'Rischio liquidità: attivo corrente insufficiente.';
    case 'Quick Ratio':
      if (semaforo === 'verde') return 'Buona liquidità senza dipendenza dal magazzino.';
      if (semaforo === 'giallo') return 'Dipendenza dal magazzino per la liquidità.';
      return 'Liquidità immediata critica.';
    case 'Acid Test':
      if (semaforo === 'verde') return 'Eccellente disponibilità di cassa e crediti.';
      if (semaforo === 'giallo') return 'Riserve liquide nel limite minimo.';
      return 'Scarsa liquidità immediata, rischio insolvenza.';
    case 'Debt/Equity':
      if (semaforo === 'verde') return v < 1 ? 'Eccellente indipendenza finanziaria.' : 'Rapporto debito/PN nella norma.';
      if (semaforo === 'giallo') return 'Indebitamento elevato rispetto al patrimonio, monitorare.';
      return 'Eccessivo ricorso al capitale di debito, struttura fragile.';
    case 'Leverage':
      if (semaforo === 'verde') return 'Struttura finanziaria equilibrata, leva contenuta.';
      if (semaforo === 'giallo') return 'Leva finanziaria elevata, prudenza nell\'assumere nuovi debiti.';
      return 'Leva eccessiva, rischio finanziario significativo.';
    case 'PN / Totale Attivo':
      if (semaforo === 'verde') return v > 50 ? 'Solida capitalizzazione aziendale, basso rischio.' : 'Buona autonomia finanziaria.';
      if (semaforo === 'giallo') return 'Autonomia finanziaria da rafforzare con nuovi apporti.';
      return 'Capitalizzazione insufficiente, alta dipendenza da terzi.';
    case 'Grado Indebitamento':
      if (semaforo === 'verde') return 'Bassa esposizione bancaria a breve, situazione fisiologica.';
      if (semaforo === 'giallo') return 'Esposizione bancaria a breve da monitorare.';
      return 'Elevata dipendenza dal credito bancario a breve termine.';
    case 'ROE':
      if (semaforo === 'verde') return v > 15 ? 'Ottima redditività per gli azionisti.' : 'Buona remunerazione del capitale proprio.';
      if (semaforo === 'giallo') return 'Redditività del capitale proprio modesta ma positiva.';
      return 'Rendimento insufficiente per gli investitori.';
    case 'ROI':
      if (semaforo === 'verde') return 'Buon rendimento degli investimenti effettuati.';
      if (semaforo === 'giallo') return 'Rendimento degli asset da migliorare.';
      return 'Scarsa efficienza nell\'utilizzo degli investimenti.';
    case 'ROS':
      if (semaforo === 'verde') return v > 10 ? 'Ottimi margini operativi sulle vendite.' : 'Margine operativo sulle vendite positivo.';
      if (semaforo === 'giallo') return 'Margine di vendita ridotto, pricing o costi da rivedere.';
      return 'Marginalità operativa critica, pressione sui costi elevata.';
    case 'EBITDA Margin':
      if (semaforo === 'verde') return v > 20 ? 'Eccellente capacità di generare cassa operativa.' : 'Buona generazione di cassa dalla gestione corrente.';
      if (semaforo === 'giallo') return 'Capacità di generare cassa al limite minimo accettabile.';
      return 'Cassa operativa insufficiente per sostenere gli investimenti.';
    case 'PFN / EBITDA':
      if (semaforo === 'verde') return v < 1.5 ? 'Debito finanziario netto ripagabile in meno di 2 anni.' : 'Posizione debitoria sostenibile rispetto ai flussi.';
      if (semaforo === 'giallo') return 'Debito elevato rispetto alla capacità di rimborso.';
      return `Debito netto critico (${safeNum(v)}× EBITDA), sostenibilità a rischio.`;
    case 'DSO (giorni crediti)':
      if (semaforo === 'verde') return 'Incassi rapidi, ottima gestione del credito commerciale.';
      if (semaforo === 'giallo') return `Tempi di incasso da ridurre (${Math.round(v)} gg medi).`;
      return `Incassi lenti (${Math.round(v)} gg), rischio crediti inesigibili.`;
    case 'Interest Coverage':
      if (semaforo === 'verde') return v > 5 ? 'Eccellente copertura degli oneri finanziari.' : 'Buona capacità di coprire gli interessi passivi.';
      if (semaforo === 'giallo') return 'Copertura interessi nel limite minimo, monitorare.';
      return 'Difficoltà a sostenere il costo del debito finanziario.';
    default:
      if (label.startsWith('DSCR')) {
        if (semaforo === 'verde') return 'Adeguata copertura del servizio del debito (rate + interessi).';
        if (semaforo === 'giallo') return 'Copertura rata finanziamenti al limite, margine ridotto.';
        return 'Copertura rata insufficiente, rischio default su finanziamenti.';
      }
      if (semaforo === 'verde') return 'Valore nella norma, nessuna criticità rilevata.';
      if (semaforo === 'giallo') return 'Valore richiede attenzione e monitoraggio periodico.';
      return 'Valore critico, intervento correttivo raccomandato.';
  }
}

// ── valutazione complessiva testuale ──────────────────────────────────────
function buildGeneralComment(kpiRows, ragioneSociale, annoBilancio) {
  if (!kpiRows || kpiRows.length === 0) return null;
  let verde = 0, giallo = 0, rosso = 0;
  const positivi = [];
  // Descrizioni estese per punti di forza principali
  const FORZA_DESC = {
    'Current Ratio':      'un\'ottima copertura delle obbligazioni a breve termine',
    'Quick Ratio':        'una solida liquidità immediata, indipendente dal magazzino',
    'Acid Test':          'un\'eccellente disponibilità di liquidità pronta',
    'Debt/Equity':        'un\'indipendenza finanziaria dal debito di rilievo',
    'Leverage':           'una leva finanziaria equilibrata e sostenibile',
    'PN / Totale Attivo': 'un\'elevata capitalizzazione patrimoniale',
    'Grado Indebitamento':'una contenuta esposizione bancaria a breve',
    'ROE':                'un\'ottima remunerazione del capitale proprio',
    'ROI':                'un buon rendimento degli investimenti aziendali',
    'ROS':                'solidi margini operativi sulle vendite',
    'EBITDA Margin':      'un\'elevata capacità di generare cassa operativa',
    'PFN / EBITDA':       'un debito finanziario netto ampiamente sostenibile',
    'DSO (giorni crediti)':'tempi di incasso rapidi e una gestione efficiente del credito',
    'Interest Coverage':  'un\'ampia copertura degli oneri finanziari',
  };
  for (const k of kpiRows) {
    if (k.semaforo === 'verde') { verde++; positivi.push(k.label); }
    else if (k.semaforo === 'giallo') giallo++;
    else if (k.semaforo === 'rosso') rosso++;
  }
  const total = verde + giallo + rosso;
  const pct = total > 0 ? Math.round((verde / total) * 100) : 0;
  const nome = ragioneSociale ?? 'L\'azienda';
  const anno = annoBilancio ?? '';

  // Apertura positiva sempre
  let text = `${nome} presenta${anno ? `, con riferimento all\'esercizio ${anno},` : ''} `;

  if (pct >= 70) {
    text += `un profilo finanziario solido e ben strutturato, con ${verde} indicatori su ${total} (${pct}%) in area positiva. `;
    text += `La società dimostra una gestione finanziaria efficace e una struttura patrimoniale robusta, `;
    text += `elementi che la collocano in una posizione favorevole per l\'accesso al credito bancario. `;
  } else if (pct >= 50) {
    text += `un profilo finanziario equilibrato, con ${verde} indicatori su ${total} (${pct}%) in area positiva. `;
    text += `La società mostra una base finanziaria stabile con diversi elementi di solidità `;
    text += `che supportano la fiducia nella sua capacità di far fronte agli impegni finanziari. `;
  } else if (verde > 0) {
    text += `aree di forza significative dal punto di vista finanziario, con ${verde} indicatore${verde > 1 ? 'i' : 'e'} in area positiva su ${total} analizzati. `;
    text += `Nonostante il contesto competitivo, la società esprime punti di solidità rilevanti `;
    text += `che sostengono la valutazione complessiva della pratica. `;
  } else {
    text += `una struttura in fase di consolidamento. La società ha avviato un percorso di rafforzamento `;
    text += `patrimoniale e finanziario che si prevede porterà a miglioramenti progressivi degli indicatori. `;
  }

  // Punti di forza specifici (max 4, con descrizione estesa)
  if (positivi.length > 0) {
    const top = positivi.slice(0, 4);
    const descrList = top.map(l => FORZA_DESC[l] ? `${l} (${FORZA_DESC[l]})` : l);
    text += `In particolare, si evidenziano: ${descrList.join('; ')}. `;
  }

  // Chiusura sempre orientata al credito
  if (pct >= 70) {
    text += `Il posizionamento complessivo della società è pienamente coerente con un\'operazione di finanziamento, con rischio contenuto e buone prospettive di rimborso.`;
  } else if (pct >= 50) {
    text += `La valutazione complessiva è positiva e supporta la presentazione della pratica di finanziamento.`;
  } else if (verde > 0) {
    text += `Gli elementi positivi rilevati sostengono la valutazione della pratica e la disponibilità al dialogo con l\'istituto bancario.`;
  } else {
    text += `Si rimanda alla documentazione allegata per un quadro completo della situazione aziendale e delle prospettive di sviluppo.`;
  }

  return text;
}

// PostgREST limita le risposte: leggere solo la prima pagina può produrre
// un pacchetto apparentemente riuscito ma incompleto.
export async function readAllPackageRows(url, headers) {
  const rows = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const pageUrl = new URL(url);
    pageUrl.searchParams.set('limit', String(pageSize));
    pageUrl.searchParams.set('offset', String(offset));
    const response = await fetch(pageUrl.toString(), { headers });
    if (!response.ok) throw new Error('Lettura pacchetto non disponibile');
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error('Elenco pacchetto non valido');
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  // Imposta header CORS su ogni risposta
  Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  try {
    if (!SUPABASE_KEY || !RESEND_KEY) {
      return res.status(500).json({ success: false, error: 'Configurazione server incompleta' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'Autenticazione richiesta' });
    }

    const authResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': authHeader,
      },
    });
    if (!authResponse.ok) {
      return res.status(401).json({ success: false, error: 'Sessione non valida o scaduta' });
    }
    const actorUser = await authResponse.json();

    const {
      practice_id,
      bank_id,
      note,
      integration_request_id,
      copy_to,
      copy_only = false,
      include_report,
      force_without_relation = false,
      ownership_snapshot,
    } = req.body;
    if (!practice_id || !bank_id) {
      return res.status(400).json({ success: false, error: 'practice_id e bank_id obbligatori' });
    }
    const copyEmail = typeof copy_to === 'string' ? copy_to.trim().toLowerCase() : '';
    if (copyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(copyEmail)) {
      return res.status(400).json({ success: false, error: 'Indirizzo email copia non valido' });
    }
    if (copy_only && !copyEmail) {
      return res.status(400).json({ success: false, error: 'copy_to obbligatorio per inviare una copia separata' });
    }
    const integrationMode = Boolean(integration_request_id);
    const copyOnlyMode = Boolean(copy_only);
    // L'invio forzato vale solo per l'invio ordinario della pratica.
    const includeReport = !integrationMode && (typeof include_report === 'boolean'
      ? include_report
      : !Boolean(force_without_relation));
    const forceWithoutRelation = !includeReport && !integrationMode && !copyOnlyMode;
    // La scelta del report è indipendente dai documenti e dai finanziamenti.
    // La copia collaboratore include tutte le checklist della pratica;
    // l'invio banca conserva il filtro sui documenti specifici del destinatario.
    const requiresCommercialRelation = includeReport;

    const H = {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Prefer': 'return=representation',
    };
    const HUser = {
      ...H,
      'Authorization': authHeader,
    };

    const [actorProfileArr, accessiblePracticeArr] = await Promise.all([
      fetch(
        `${SUPABASE_URL}/rest/v1/admin_profiles?id=eq.${encodeURIComponent(actorUser.id)}&select=id,nome,email,ruolo&limit=1`,
        { headers: H },
      ).then(r => r.json()),
      fetch(
        `${SUPABASE_URL}/rest/v1/practices?id=eq.${encodeURIComponent(practice_id)}&select=id&limit=1`,
        { headers: HUser },
      ).then(r => r.json()),
    ]);
    const actorProfile = Array.isArray(actorProfileArr) ? actorProfileArr[0] : null;
    const allowedRoles = new Set(['super_admin', 'agente', 'supervisore_segreteria']);
    if (!actorProfile || !allowedRoles.has(actorProfile.ruolo)) {
      return res.status(403).json({ success: false, error: 'Ruolo non autorizzato all’invio banca' });
    }
    if (!Array.isArray(accessiblePracticeArr) || accessiblePracticeArr.length === 0) {
      return res.status(403).json({ success: false, error: 'Non hai accesso a questa pratica' });
    }
    if (forceWithoutRelation && !allowedRoles.has(actorProfile.ruolo)) {
      return res.status(403).json({ success: false, error: 'Ruolo non autorizzato all’invio forzato' });
    }

    const filesUrl = integrationMode
      ? `${SUPABASE_URL}/rest/v1/practice_documents?practice_id=eq.${encodeURIComponent(practice_id)}&integration_request_id=eq.${encodeURIComponent(integration_request_id)}&select=id,nome,status,uploaded_files(id,nome_file,storage_path)&order=created_at.asc`
      : `${SUPABASE_URL}/rest/v1/uploaded_files?practice_id=eq.${encodeURIComponent(practice_id)}&select=id,nome_file,storage_path,practice_documents(id,nome,status,bank_requirement_id,bank_document_requirements(bank_id))&order=created_at.asc`;

    // 1+2+3a. Pratica, banca, ciclo di approfondimento, file e risposte in parallelo
    const [
      praticaArr,
      pbArr,
      integrationArr,
      filesRaw,
      questionsRaw,
      relazioniRaw,
      structuredRequirementsRaw,
    ] = await Promise.all([
      fetch(
        `${SUPABASE_URL}/rest/v1/practices?id=eq.${encodeURIComponent(practice_id)}&select=*,clients(id,ragione_sociale,codice_fiscale,piva,soci,amministratori,capitale_sociale),agent:admin_profiles!practices_assigned_to_fkey(id,nome,email)&limit=1`,
        { headers: H },
      ).then(r => r.json()),
      fetch(
        `${SUPABASE_URL}/rest/v1/practice_banks?practice_id=eq.${encodeURIComponent(practice_id)}&bank_id=eq.${encodeURIComponent(bank_id)}&select=*,banks(nome,email,email_invio_banca,email_cc,email_bcc)&limit=1`,
        { headers: H },
      ).then(r => r.json()),
      integrationMode
        ? fetch(
            `${SUPABASE_URL}/rest/v1/practice_integration_requests?id=eq.${encodeURIComponent(integration_request_id)}&practice_id=eq.${encodeURIComponent(practice_id)}&select=id,practice_bank_id,note,bank_sent_at,bank_delivery_count&limit=1`,
            { headers: H },
          ).then(r => r.json())
        : Promise.resolve([]),
      readAllPackageRows(filesUrl, H).catch(() => null),
      integrationMode
        ? fetch(
            `${SUPABASE_URL}/rest/v1/practice_client_questions?practice_id=eq.${encodeURIComponent(practice_id)}&integration_request_id=eq.${encodeURIComponent(integration_request_id)}&select=id,domanda,risposta,stato&order=created_at.asc`,
            { headers: H },
          ).then(r => r.json()).catch(() => [])
        : Promise.resolve([]),
      !integrationMode
        ? fetch(
            `${SUPABASE_URL}/rest/v1/relazioni_commerciali?practice_id=eq.${encodeURIComponent(practice_id)}&status=eq.generata&select=id,bank_id,pdf_url,docx_url,risposte,updated_at&order=updated_at.desc&limit=20`,
            { headers: H },
          ).then(r => r.ok ? r.json() : []).catch(() => [])
        : Promise.resolve([]),
      !integrationMode
        ? fetch(
            `${SUPABASE_URL}/rest/v1/practice_documents?practice_id=eq.${encodeURIComponent(practice_id)}&input_type=in.(text,contacts)&status=in.(caricato,approvato)&select=id,nome,input_type,client_response,response_updated_at&order=created_at.asc`,
            { headers: H },
          ).then(r => r.ok ? r.json() : []).catch(() => [])
        : Promise.resolve([]),
    ]);

    const pratica = Array.isArray(praticaArr) ? praticaArr[0] : null;
    if (!pratica) return res.status(404).json({ success: false, error: 'Pratica non trovata' });

    const clientId = pratica.clients?.id;

    const pb = Array.isArray(pbArr) ? pbArr[0] : null;
    if (!pb) return res.status(404).json({ success: false, error: 'Assegnazione banca non trovata' });

    const generatedRelations = Array.isArray(relazioniRaw) ? relazioniRaw : [];
    const commercialRelation = requiresCommercialRelation
      ? generatedRelations.find(relation => relation.bank_id === bank_id)
        ?? generatedRelations.find(relation => relation.bank_id === null)
        ?? null
      : null;
    if (requiresCommercialRelation && !commercialRelation) {
      return res.status(422).json({
        success: false,
        error: 'Prima di inviare la pratica alla banca devi generare la Relazione Commerciale con AI.',
      });
    }
    if (requiresCommercialRelation && !commercialRelation?.pdf_url) {
      return res.status(422).json({
        success: false,
        error: 'La Relazione Commerciale non dispone del PDF. Rigenera DOCX e PDF prima dell’invio alla banca.',
      });
    }
    if (requiresCommercialRelation) {
      const savedSelection = commercialRelation?.risposte?.__selected_kpi_keys;
      const positiveOnly = commercialRelation?.risposte?.__bank_positive_only === 'true';
      if (!positiveOnly || !Array.isArray(savedSelection)) {
        return res.status(409).json({
          success: false,
          error: 'Rigenera la Relazione Commerciale: il documento per la banca deve contenere esclusivamente gli indicatori positivi.',
        });
      }
    }

    const integrationRequest = integrationMode && Array.isArray(integrationArr) ? integrationArr[0] : null;
    if (integrationMode && !integrationRequest) {
      return res.status(404).json({ success: false, error: 'Richiesta di approfondimento non trovata' });
    }
    if (integrationMode && integrationRequest.practice_bank_id !== pb.id) {
      return res.status(409).json({
        success: false,
        error: 'La richiesta di approfondimento non appartiene alla banca selezionata',
      });
    }

    const bankEmail = pb.banks?.email_invio_banca || pb.banks?.email;
    // Per una copia separata al collaboratore non è necessario che la
    // casella principale della banca sia valorizzata: il destinatario è
    // esclusivamente copy_to. L'invio ordinario continua invece a richiederla.
    if (!bankEmail && !copyOnlyMode) {
      return res.status(422).json({ success: false, error: 'Email banca non configurata' });
    }

    let replyContact;
    try {
      replyContact = await resolveDocumentReplyContact(pratica, H);
    } catch {
      return res.status(502).json({
        success: false,
        error: 'Impossibile verificare il destinatario delle risposte. Nessuna email inviata: riprova.',
      });
    }
    if (!replyContact) {
      return res.status(422).json({
        success: false,
        error: 'Nessun indirizzo valido per le risposte: verifica il referente della pratica o il contatto predefinito. Nessuna email inviata.',
      });
    }
    const replyEmail = replyContact.email;
    const replyRoleLabel = {
      agente: 'Agente',
      supervisore_segreteria: 'Segreteria',
      super_admin: 'Superadmin',
    }[replyContact.ruolo];
    const replyContactHtml = `Referente per le risposte (${replyRoleLabel}): <strong>${escapeHtml(replyContact.nome || replyEmail)}</strong> — <a href="mailto:${escapeHtml(replyEmail)}" style="color:#2563eb;">${escapeHtml(replyEmail)}</a><br>`;

    // Destinatari CC e BCC (salvati come stringa separata da virgola)
    const configuredCcList = (pb.banks?.email_cc || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
    const configuredBccList = (pb.banks?.email_bcc || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
    // La copia archivio viene inviata con una richiesta Resend separata.
    // In questo modo ha un proprio resend_id e un proprio evento di consegna,
    // senza confondere l'esito della banca con quello della casella Credifile.
    const primaryRecipient = (copyOnlyMode ? copyEmail : bankEmail).toLowerCase();
    const ccList = copyOnlyMode
      ? []
      : Array.from(new Set(configuredCcList)).filter(email =>
          email !== primaryRecipient && email !== ARCHIVE_CC,
        );
    const bccList = configuredBccList.filter(email =>
      email !== primaryRecipient && email !== ARCHIVE_CC,
    );
    const archiveCopyRequired = primaryRecipient !== ARCHIVE_CC;

    // 3b. Verifica in parallelo che tutti i file siano ancora presenti nello
    // Storage. Gli URL generati qui non vengono esposti nell'email: il link
    // Credifile stabile li rigenererà a ogni apertura o download.
    if (!Array.isArray(filesRaw)) {
      return res.status(502).json({
        success: false,
        error: 'Impossibile leggere tutti i documenti della pratica. Nessuna email inviata: riprova.',
      });
    }
    const files = integrationMode
      ? (Array.isArray(filesRaw) ? filesRaw : []).flatMap(document =>
          (document.uploaded_files ?? []).map(file => ({
            ...file,
            practice_documents: {
              id: document.id,
              nome: document.nome,
              status: document.status,
            },
          })),
        )
      : (Array.isArray(filesRaw) ? filesRaw : []).filter(file => {
          // Il collaboratore riceve l'intera pratica, comprese le checklist
          // delle altre banche. L'invio alla banca mantiene il suo perimetro.
          if (copyOnlyMode) return true;
          // I documenti standard sono condivisi; quelli legati a una checklist
          // specifica vengono invece inviati soltanto alla banca destinataria.
          const requirement = file.practice_documents?.bank_document_requirements;
          const requirementBankId = Array.isArray(requirement) ? requirement[0]?.bank_id : requirement?.bank_id;
          return !requirementBankId || requirementBankId === bank_id;
        });
    const answeredQuestions = integrationMode
      ? (Array.isArray(questionsRaw) ? questionsRaw : []).filter(question =>
          question.stato === 'risposta' && String(question.risposta ?? '').trim().length > 0
        )
      : [];
    const structuredRequirements = !integrationMode && Array.isArray(structuredRequirementsRaw)
      ? structuredRequirementsRaw.filter(requirement =>
          requirement.client_response && typeof requirement.client_response === 'object'
        )
      : [];
    if (files.some(file => !file.storage_path)) {
      return res.status(502).json({
        success: false,
        error: 'Un documento della pratica non ha un percorso di archiviazione valido. Nessuna email inviata: verifica i documenti prima di riprovare.',
      });
    }
    const signResults = await Promise.all(
      files
        .filter(f => !!f.storage_path)
        .map(async f => {
          const encodedPath = f.storage_path.split('/').map(s => encodeURIComponent(s)).join('/');
          try {
            const signRes = await fetch(
              `${SUPABASE_URL}/storage/v1/object/sign/practice-files/${encodedPath}`,
              { method: 'POST', headers: H, body: JSON.stringify({ expiresIn: 600 }) },
            );
            if (!signRes.ok) return null;
            const signData = await signRes.json();
            let url = signData?.signedUrl ?? null;
            if (!url && signData?.signedURL) url = signData.signedURL;
            if (!url) return null;
            if (!/^https:\/\//i.test(url)) {
              url = `${SUPABASE_URL}/storage/v1${url.startsWith('/') ? url : `/${url}`}`;
            }
            return {
              uploadedFileId: f.id,
              practiceDocumentId: f.practice_documents?.id ?? null,
              nomeDoc: f.practice_documents?.nome ?? f.nome_file,
              nomeFile: f.nome_file,
              url,
            };
          } catch { return null; }
        }),
    );
    if (signResults.some(result => !result)) {
      return res.status(502).json({
        success: false,
        error: 'Impossibile preparare tutti i documenti della pratica. Nessuna email inviata: uno o più file non sono accessibili. Verifica i documenti e riprova.',
      });
    }
    let docLinks = signResults.filter(Boolean);
    let commercialReportAttachment = null;
    if (!integrationMode && commercialRelation?.pdf_url) {
      try {
        const relationPath = String(commercialRelation.pdf_url);
        let relationUrl = /^https:\/\//i.test(relationPath) ? relationPath : null;
        if (!relationUrl) {
          const encodedPath = relationPath.split('/').map(segment => encodeURIComponent(segment)).join('/');
          const signRes = await fetch(
            `${SUPABASE_URL}/storage/v1/object/sign/practice-files/${encodedPath}`,
            { method: 'POST', headers: H, body: JSON.stringify({ expiresIn: 600 }) },
          );
          if (!signRes.ok) throw new Error('Impossibile firmare il PDF della relazione');
          const signData = await signRes.json();
          const signedUrl = signData?.signedUrl;
          relationUrl = typeof signedUrl === 'string'
            ? (/^https:\/\//i.test(signedUrl) ? signedUrl : `${SUPABASE_URL}/storage/v1${signedUrl.startsWith('/') ? signedUrl : `/${signedUrl}`}`)
            : null;
          if (!relationUrl && signData?.signedURL) relationUrl = `${SUPABASE_URL}/storage/v1${signData.signedURL}`;
        }
        if (!relationUrl) throw new Error('URL PDF relazione non disponibile');

        const relationFilename = `Relazione_Commerciale_${safeAttachmentName(pratica.clients?.ragione_sociale)}.pdf`;
        commercialReportAttachment = { filename: relationFilename, path: relationUrl };
        docLinks.push({
          uploadedFileId: null,
          relationId: commercialRelation.id,
          nomeDoc: 'Relazione Commerciale',
          nomeFile: relationFilename,
          url: relationUrl,
        });
      } catch (relationError) {
        return res.status(502).json({
          success: false,
          error: `Impossibile preparare il link della Relazione Commerciale: ${relationError instanceof Error ? relationError.message : String(relationError)}`,
        });
      }
    }

    // Avvolge ogni signed URL con un link Credifile permanente e tracciato.
    // Il tracker non riutilizza questo URL temporaneo: verifica il documento
    // e ne genera uno nuovo a ogni clic. Apertura e download restano distinti
    // e associati alla pratica e alla singola banca destinataria.
    if (docLinks.length > 0) {
      const accessRows = [];
      const accessByKey = new Map();
      // Colonna legacy NOT NULL: il tracker non usa più questa data per
      // invalidare il token. Il link può essere revocato cancellando la riga.
      const expiresAt = '9999-12-31T23:59:59.999Z';
      for (const document of docLinks) {
        for (const eventType of ['opened', 'downloaded']) {
          const token = crypto.randomBytes(24).toString('hex');
          accessRows.push({
            token,
            practice_id,
            bank_id,
            practice_document_id: document.practiceDocumentId ?? null,
            uploaded_file_id: document.uploadedFileId ?? null,
            relation_id: document.relationId ?? null,
            event_type: eventType,
            target_url: document.url,
            expires_at: expiresAt,
          });
          accessByKey.set(`${document.uploadedFileId ?? ''}:${document.relationId ?? ''}:${eventType}`, token);
        }
      }
      const accessResponse = await fetch(`${SUPABASE_URL}/rest/v1/bank_document_access_links`, {
        method: 'POST',
        headers: { ...H, Prefer: 'return=minimal' },
        body: JSON.stringify(accessRows),
      });
      if (!accessResponse.ok) {
        return res.status(502).json({ success: false, error: 'Impossibile preparare il tracciamento dei documenti' });
      }
      docLinks = docLinks.map(document => {
        const key = (eventType) => `${document.uploadedFileId ?? ''}:${document.relationId ?? ''}:${eventType}`;
        return {
          ...document,
          openedUrl: `${APP.replace(/\/$/, '')}/api/track-bank-document?token=${accessByKey.get(key('opened'))}`,
          downloadedUrl: `${APP.replace(/\/$/, '')}/api/track-bank-document?token=${accessByKey.get(key('downloaded'))}`,
        };
      });
    }
    if (integrationMode && docLinks.length === 0 && answeredQuestions.length === 0) {
      return res.status(422).json({
        success: false,
        error: 'Non ci sono documenti caricati o risposte disponibili per questo approfondimento',
      });
    }

    // 4. KPI finanziari (ultimi 2 bilanci per confronto)
    let kpiRows = [];
    let annoBilancio = null;
    let bilanciMulti = [];
    if (!integrationMode) {
      const kpiArr = await fetch(
        `${SUPABASE_URL}/rest/v1/bilanci_kpi?practice_id=eq.${encodeURIComponent(practice_id)}&select=anno_esercizio,kpi,ricavi_vendite,utile_netto&order=anno_esercizio.desc&limit=2`,
        { headers: H },
      ).then(r => r.json()).catch(() => []);
      bilanciMulti = Array.isArray(kpiArr) ? kpiArr : [];
      if (bilanciMulti[0]) {
        annoBilancio = bilanciMulti[0].anno_esercizio;
        kpiRows = flattenKpi(bilanciMulti[0].kpi);
      }
    }

    // 4b. Dati anagrafici estesi del cliente (storicità, forma giuridica, visura)
    let clienteExt = {};
    if (clientId) {
      const cExt = await fetch(
        `${SUPABASE_URL}/rest/v1/clients?id=eq.${encodeURIComponent(clientId)}&select=ragione_sociale,codice_fiscale,piva,soci,amministratori,data_costituzione,forma_giuridica,capitale_sociale,codice_ateco,ateco_descrizione,visura_json,indirizzo`,
        { headers: H },
      ).then(r => r.json()).catch(() => []);
      clienteExt = Array.isArray(cExt) && cExt[0] ? cExt[0] : {};
    }

    // 5. Score reputazione (analisi più recente per pratica)
    let rep = null;
    if (!integrationMode) {
      const repArr = await fetch(
        `${SUPABASE_URL}/rest/v1/reputational_analyses?practice_id=eq.${encodeURIComponent(practice_id)}&select=score_globale,score_societa,score_amm,score_soci&order=created_at.desc&limit=1`,
        { headers: H },
      ).then(r => r.json()).catch(() => []);
      if (Array.isArray(repArr) && repArr[0]) rep = repArr[0];
    }

    // 6. Indice bancabilità — pesi default (banca_id IS NULL) + override banca specifica + KPI pratica
    let bancabScore = null;
    let bancabDetails = [];
    if (!integrationMode) {
      try {
        const [pesiDefault, pesiOverride, kpiLatest] = await Promise.all([
          fetch(`${SUPABASE_URL}/rest/v1/bancabilita_pesi?banca_id=is.null&attivo=eq.true&select=*`, { headers: H }).then(r => r.json()),
          fetch(`${SUPABASE_URL}/rest/v1/bancabilita_pesi?banca_id=eq.${encodeURIComponent(bank_id)}&attivo=eq.true&select=*`, { headers: H }).then(r => r.json()),
          fetch(`${SUPABASE_URL}/rest/v1/bilanci_kpi?practice_id=eq.${encodeURIComponent(practice_id)}&select=kpi&order=anno_esercizio.desc&limit=1`, { headers: H }).then(r => r.json()),
        ]);
        // Merge: override banca ha priorità sui default per lo stesso kpi_key
        const defaults  = Array.isArray(pesiDefault)  ? pesiDefault  : [];
        const overrides = Array.isArray(pesiOverride) ? pesiOverride : [];
        const merged = defaults.map(d => overrides.find(o => o.kpi_key === d.kpi_key) ?? d);
        for (const o of overrides) { if (!merged.find(m => m.kpi_key === o.kpi_key)) merged.push(o); }
        const pesi   = merged.filter(p => (p.peso ?? 0) > 0);
        const kpiObj = (Array.isArray(kpiLatest) && kpiLatest[0]?.kpi) ? kpiLatest[0].kpi : null;
        if (pesi.length > 0 && kpiObj) {
          let pesoPonderato = 0, sommaScore = 0;
          for (const p of pesi) {
            const entry  = kpiObj[p.kpi_area]?.[p.kpi_key];
            const valore = entry?.valore ?? entry?.value ?? null;
            const num = valore == null ? null : (typeof valore === 'number' ? valore : parseFloat(valore));
            const soglie = p.soglie && typeof p.soglie === 'object' ? p.soglie : {};
            const sogliaOttimo  = p.soglia_ottimo  ?? soglie.ottimo  ?? soglie.best   ?? null;
            const sogliaSuff    = p.soglia_suff    ?? soglie.suff    ?? soglie.minima ?? soglie.minimo ?? soglie.pass ?? null;
            const sogliaCritica = p.soglia_critica ?? soglie.critica ?? soglie.worst  ?? null;
            const formatted = entry?.formatted ?? (num != null && Number.isFinite(num) ? safeNum(num) : 'N/D');
            const s = num != null && Number.isFinite(num) && !Number.isNaN(num)
              ? calcolaScoreNode(num, sogliaOttimo, sogliaSuff, sogliaCritica, !!p.inverso)
              : null;
            if (s != null) {
              sommaScore    += s * (p.peso ?? 1);
              pesoPonderato += (p.peso ?? 1);
            }
            bancabDetails.push({
              label: p.kpi_label || entry?.label || p.kpi_key,
              value: formatted,
              soglia: sogliaSuff,
              peso: p.peso ?? 0,
              inverso: !!p.inverso,
              score: s,
            });
          }
          if (pesoPonderato > 0) bancabScore = Math.round(sommaScore / pesoPonderato);
        }
      } catch (error) {
        console.warn('Calcolo bancabilità non disponibile:', error instanceof Error ? error.message : String(error));
      }
    }

    // 6b. Situazione finanziamenti: obbligatoria in ogni invio documentale,
    // comprese copie e integrazioni. Un errore di lettura non equivale a
    // nessun finanziamento: impedisce l'invio di un pacchetto incompleto.
    const financing = await readAllPackageRows(
      `${SUPABASE_URL}/rest/v1/client_financing?practice_id=eq.${encodeURIComponent(practice_id)}&select=tipologia,banca_finanziaria,importo_iniziale,rata,durata_mesi,debito_residuo,tipo_garanzia,stato_rapporto,fonte,accordato,accordato_operativo,utilizzato,saldo_medio,data_riferimento&order=ordinamento.asc`,
      H,
    ).catch(() => null);
    if (!Array.isArray(financing)) {
      return res.status(502).json({
        success: false,
        error: 'Impossibile leggere la situazione finanziamenti. Nessuna email inviata: riprova dopo aver verificato i dati della pratica.',
      });
    }

    // 6c. Centrale Rischi — se importata nei finanziamenti, aggiunge una riga spiegabile
    const crFinancing = financing.filter(f => f.fonte === 'centrale_rischi');
    if (crFinancing.length > 0) {
      const accordato = crFinancing.reduce((s, f) => s + (Number(f.accordato_operativo ?? f.accordato) || 0), 0);
      const utilizzato = crFinancing.reduce((s, f) => s + (Number(f.utilizzato ?? f.debito_residuo) || 0), 0);
      const ratio = accordato > 0 ? (utilizzato / accordato) * 100 : null;
      let crScore = null;
      if (ratio != null) crScore = ratio <= 70 ? 100 : ratio <= 90 ? 70 : 35;
      bancabDetails.push({
        label: 'Centrale Rischi — utilizzo affidamenti',
        value: ratio != null ? `${safeNum(ratio)}% (${safeFmt(utilizzato)} / ${safeFmt(accordato)} €)` : `${crFinancing.length} rapporti importati`,
        soglia: '≤ 90% utilizzo',
        peso: 'informativo',
        inverso: true,
        score: crScore,
      });
    }

    // ── 7. Componi HTML email ─────────────────────────────────────────────
    const cliente  = pratica.clients?.ragione_sociale ?? pratica.clients?.codice_fiscale ?? 'N/D';
    const bankRequestAmount = pb.importo_richiesto ?? pratica.importo_richiesto ?? null;
    const bankRequestReason = pb.motivazione ?? pratica.motivazione ?? null;
    const bankNoteHtml = note && !integrationMode
      ? `<div style="margin:0 0 20px;padding:16px 18px;background:#fff7ed;border:1px solid #fdba74;border-left:5px solid #f97316;border-radius:7px;">
  <p style="margin:0 0 6px;color:#9a3412;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;">Nota del consulente</p>
  <p style="margin:0;color:#431407;font-size:14px;line-height:1.55;white-space:pre-wrap;">${escapeHtml(String(note))}</p>
</div>`
      : '';
    const bankRequestSection = (bankRequestAmount != null || bankRequestReason)
      ? `<div style="margin-top:18px;padding:14px;background:#eff6ff;border:1px solid #bfdbfe;border-left:4px solid #2563eb;border-radius:6px;">
  <h3 style="color:#1e3a8a;margin:0 0 8px;font-size:15px;">Richiesta per ${escapeHtml(pb.banks?.nome ?? 'questa banca')}</h3>
  ${bankRequestAmount != null ? `<p style="margin:4px 0;font-size:13px;"><strong>Importo richiesto:</strong> € ${safeFmt(bankRequestAmount)}</p>` : ''}
  ${bankRequestReason ? `<p style="margin:4px 0;font-size:13px;white-space:pre-wrap;"><strong>Motivazione:</strong> ${escapeHtml(String(bankRequestReason))}</p>` : ''}
</div>`
      : '';
    let partecipogrammaSection;
    if (ownership_snapshot !== undefined) {
      try {
        partecipogrammaSection = renderOwnershipEmail(validateOwnershipEmail(ownership_snapshot, clientId));
      } catch (error) {
        return res.status(400).json({ success: false, error: error.message });
      }
    } else if (Array.isArray(clienteExt.visura_json?.partecipogramma_visure)
      && clienteExt.visura_json.partecipogramma_visure.length) {
      return res.status(409).json({ success: false, error: 'Aggiorna la pagina per includere il partecipogramma completo delle società collegate. Nessuna email inviata.' });
    } else {
      partecipogrammaSection = safeSection(buildOwnershipEmailSection(pratica.clients, clienteExt));
    }

    const docsHtml = docLinks.length > 0
      ? docLinks.map(d =>
          `<li style="margin:8px 0;">` +
          `<strong style="color:#374151;">${escapeHtml(d.nomeDoc)}</strong>` +
          ` <span style="color:#888;font-size:11px;">(${d.nomeFile})</span>` +
          ` — <a href="${escapeHtml(d.openedUrl)}" style="color:#2563eb;font-weight:600;">Apri</a>` +
          ` · <a href="${escapeHtml(d.downloadedUrl)}" style="color:#2563eb;font-weight:600;">Scarica</a>` +
          `</li>`,
        ).join('')
      : '<li style="color:#888;">Nessun documento disponibile al momento</li>';

    // Solo KPI verdi (positivi) per l'email alla banca
    const kpiVerdi = kpiRows.filter(k => k.semaforo === 'verde');

    const kpiSection = safeSection(kpiVerdi.length > 0 ? `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  ✅ Punti di Forza — Indicatori Positivi${annoBilancio ? ` (Bilancio ${annoBilancio})` : ''}
</h3>
<table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:8px;">
  <thead>
    <tr style="background:#f0fdf4;">
      <th style="text-align:left;padding:7px 10px;color:#166534;font-weight:600;border-bottom:1px solid #bbf7d0;">Indicatore</th>
      <th style="text-align:right;padding:7px 10px;color:#166534;font-weight:600;border-bottom:1px solid #bbf7d0;white-space:nowrap;">Valore</th>
      <th style="text-align:left;padding:7px 10px;color:#166534;font-weight:600;border-bottom:1px solid #bbf7d0;">Commento</th>
    </tr>
  </thead>
  <tbody>
    ${kpiVerdi.map((k, i) => {
      const comment = kpiComment(k.label, k.valore, k.semaforo);
      return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f0fdf4'};">` +
        `<td style="padding:6px 10px;color:#374151;font-weight:500;">${k.label}</td>` +
        `<td style="padding:6px 10px;text-align:right;font-weight:700;color:#16a34a;white-space:nowrap;">● ${k.value}</td>` +
        `<td style="padding:6px 10px;color:#4b5563;font-style:italic;font-size:12px;">${comment}</td>` +
        `</tr>`;
    }).join('')}
  </tbody>
</table>` : '');

    const generalComment = buildGeneralComment(
      kpiRows.filter(k => k.semaforo === 'verde'),
      pratica.clients?.ragione_sociale,
      annoBilancio,
    );
    const generalSection = safeSection(generalComment ? `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  📝 Valutazione Complessiva
</h3>
<div style="background:#f8fafc;border-left:4px solid #1e3a5f;border-radius:4px;padding:14px 16px;margin-top:8px;font-size:13px;color:#374151;line-height:1.6;">
  ${generalComment}
</div>` : '');


    // Sezione finanziamenti
    const finSection = financing.length > 0 ? `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  Situazione finanziamenti (${financing.length} rapporti registrati)
</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:8px;">
  <thead>
    <tr style="background:#f1f5f9;">
      <th style="text-align:left;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Tipologia</th>
      <th style="text-align:left;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Banca/Istituto</th>
      <th style="text-align:right;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Importo €</th>
      <th style="text-align:right;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Rata €</th>
      <th style="text-align:right;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Debito Res. €</th>
      <th style="text-align:left;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Garanzia</th>
      <th style="text-align:left;padding:6px 8px;color:#475569;font-weight:600;border-bottom:1px solid #e2e8f0;">Stato / Data riferimento</th>
    </tr>
  </thead>
  <tbody>
    ${financing.map((f, i) =>
      `<tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'};">` +
      `<td style="padding:5px 8px;color:#374151;">${escapeHtml(f.tipologia || '—')}</td>` +
      `<td style="padding:5px 8px;color:#374151;">${escapeHtml(f.banca_finanziaria || '—')}</td>` +
      `<td style="padding:5px 8px;text-align:right;font-weight:600;color:#1e3a5f;">${f.importo_iniziale == null ? '—' : safeFmt(f.importo_iniziale)}</td>` +
      `<td style="padding:5px 8px;text-align:right;color:#374151;">${f.rata == null ? '—' : safeFmt(f.rata)}</td>` +
      `<td style="padding:5px 8px;text-align:right;color:#374151;">${f.debito_residuo == null ? '—' : safeFmt(f.debito_residuo)}</td>` +
      `<td style="padding:5px 8px;color:#374151;">${escapeHtml(f.tipo_garanzia || '—')}</td>` +
      `<td style="padding:5px 8px;color:#374151;">${escapeHtml(f.stato_rapporto || 'Non indicato')} / ${f.data_riferimento ? formatRomeDate(f.data_riferimento) : 'Non indicata'}</td>` +
      `</tr>`
    ).join('')}
  </tbody>
</table>
<p style="font-size:11px;color:#64748b;">Dati registrati nella pratica al momento dell’invio; l’assenza di un valore non equivale a zero.</p>`
      : '<h3>Situazione finanziamenti</h3><p>Nessun rapporto registrato nella pratica. Questo non attesta l’assenza di finanziamenti.</p>';

    // Bancabilità: includi nell'email solo se score >= 80
    const bancabSection = safeSection((bancabScore != null && bancabScore >= 80) ? `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  🏦 Indice di Bancabilità
</h3>
<div style="display:inline-block;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 24px;margin-top:8px;text-align:center;">
  <div style="font-size:36px;font-weight:800;color:${scoreColor(bancabScore)};">${Math.round(bancabScore)}<span style="font-size:16px;color:#64748b;">/100</span></div>
  <div style="font-size:13px;font-weight:600;color:${scoreColor(bancabScore)};margin-top:2px;">${scoreLabel(bancabScore)}</div>
</div>` : '');

    const positiveBancabDetails = bancabDetails.filter(detail =>
      detail.score != null && Number.isFinite(Number(detail.score)) && Number(detail.score) >= 70
    );
    const bancabDetailSection = safeSection((bancabScore != null && bancabScore >= 80 && positiveBancabDetails.length > 0) ? `
<h3 style="color:#1e3a5f;margin-top:18px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  📌 Dettaglio Bancabilità
</h3>
<table style="width:100%;border-collapse:collapse;font-size:11px;margin-top:8px;border:1px solid #e2e8f0;">
  <thead>
    <tr style="background:#f1f5f9;">
      <th style="text-align:left;padding:6px 7px;color:#475569;font-weight:700;border:1px solid #e2e8f0;">KPI</th>
      <th style="text-align:right;padding:6px 7px;color:#475569;font-weight:700;border:1px solid #e2e8f0;white-space:nowrap;">Valore azienda</th>
      <th style="text-align:right;padding:6px 7px;color:#475569;font-weight:700;border:1px solid #e2e8f0;white-space:nowrap;">Soglia minima</th>
      <th style="text-align:center;padding:6px 7px;color:#475569;font-weight:700;border:1px solid #e2e8f0;white-space:nowrap;">Peso</th>
      <th style="text-align:center;padding:6px 7px;color:#475569;font-weight:700;border:1px solid #e2e8f0;white-space:nowrap;">Esito</th>
    </tr>
  </thead>
  <tbody>
    ${positiveBancabDetails.map((d, i) => {
      const score = d.score != null && Number.isFinite(Number(d.score)) ? Number(d.score) : null;
      const esito = score == null || score >= 55
        ? (score != null && score >= 70 ? '✅ Soddisfatto' : '⚠️ Limite')
        : '❌ Non soddisfatto';
      const bg = esito.startsWith('✅') ? '#f0fdf4' : esito.startsWith('⚠️') ? '#fffbeb' : '#fef2f2';
      const color = esito.startsWith('✅') ? '#166534' : esito.startsWith('⚠️') ? '#92400e' : '#991b1b';
      const soglia = d.soglia == null
        ? 'N/D'
        : (typeof d.soglia === 'string' ? d.soglia : `${d.inverso ? '≤' : '≥'} ${safeFmt(d.soglia)}`);
      const peso = typeof d.peso === 'number' ? `${safeNum(d.peso)}%` : d.peso;
      return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'};">` +
        `<td style="padding:5px 7px;color:#374151;border:1px solid #e2e8f0;font-weight:600;">${d.label}</td>` +
        `<td style="padding:5px 7px;text-align:right;color:#1e293b;border:1px solid #e2e8f0;white-space:nowrap;">${d.value}</td>` +
        `<td style="padding:5px 7px;text-align:right;color:#475569;border:1px solid #e2e8f0;white-space:nowrap;">${soglia}</td>` +
        `<td style="padding:5px 7px;text-align:center;color:#475569;border:1px solid #e2e8f0;white-space:nowrap;">${peso}</td>` +
        `<td style="padding:5px 7px;text-align:center;border:1px solid #e2e8f0;background:${bg};color:${color};font-weight:700;white-space:nowrap;">${esito}</td>` +
        `</tr>`;
    }).join('')}
  </tbody>
</table>` : '');

    const repScores = rep ? [rep.score_globale, rep.score_societa, rep.score_amm, rep.score_soci] : [];
    const hasRepScores = repScores.some(s => s != null && Number.isFinite(Number(s)));
    const repSection = safeSection(hasRepScores ? `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  🔎 Score Reputazione
</h3>
<table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:8px;">
  <thead>
    <tr style="background:#f1f5f9;">
      <th style="text-align:left;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">Dimensione</th>
      <th style="text-align:center;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">Score</th>
      <th style="text-align:center;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">Giudizio</th>
    </tr>
  </thead>
  <tbody>
    ${[
      { label: 'Score Globale',  s: rep.score_globale },
      { label: 'Società',        s: rep.score_societa },
      { label: 'Amministratori', s: rep.score_amm },
      { label: 'Soci',           s: rep.score_soci },
    ].map((r, i) =>
      `<tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'};">` +
      `<td style="padding:6px 10px;color:#374151;">${r.label}</td>` +
      `<td style="padding:6px 10px;text-align:center;font-weight:700;color:${scoreColor(r.s)};">${r.s != null && Number.isFinite(Number(r.s)) ? Math.round(Number(r.s)) + '/100' : 'N/D'}</td>` +
      `<td style="padding:6px 10px;text-align:center;font-size:12px;color:${scoreColor(r.s)};">${scoreLabel(r.s)}</td>` +
      `</tr>`,
    ).join('')}
  </tbody>
</table>` : '');

    // ── Profilo aziendale ─────────────────────────────────────────────────
    const anniAttivita = (() => {
      if (!clienteExt.data_costituzione) return null;
      // Supporta sia ISO (yyyy-mm-dd) sia formato italiano (gg/mm/aaaa o gg-mm-aaaa)
      let founded;
      const raw = String(clienteExt.data_costituzione).trim();
      const mIT = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(raw);
      const mISO = /^(\d{4})[\/\-](\d{2})[\/\-](\d{2})/.exec(raw);
      if (mIT) {
        // gg/mm/aaaa → costruisce Date con anno, mese(0-based), giorno
        founded = new Date(parseInt(mIT[3]), parseInt(mIT[2]) - 1, parseInt(mIT[1]));
      } else if (mISO) {
        founded = new Date(parseInt(mISO[1]), parseInt(mISO[2]) - 1, parseInt(mISO[3]));
      } else {
        founded = new Date(raw);
      }
      if (isNaN(founded.getTime())) return null;
      const years = Math.floor((Date.now() - founded.getTime()) / (365.25 * 24 * 3600 * 1000));
      return years >= 0 ? years : null;
    })();
    const profiloSection = safeSection((clienteExt.data_costituzione || clienteExt.forma_giuridica || clienteExt.codice_ateco) ? (() => {
      // Formatta la data costituzione in modo sicuro (supporta gg/mm/aaaa e ISO)
      let dataCostituzioneFmt = '';
      if (clienteExt.data_costituzione) {
        const raw = String(clienteExt.data_costituzione).trim();
        const mIT = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(raw);
        const mISO = /^(\d{4})[\/\-](\d{2})[\/\-](\d{2})/.exec(raw);
        if (mIT) {
          dataCostituzioneFmt = `${mIT[1].padStart(2,'0')}/${mIT[2].padStart(2,'0')}/${mIT[3]}`;
        } else if (mISO) {
          dataCostituzioneFmt = `${mISO[3]}/${mISO[2]}/${mISO[1]}`;
        } else {
          const d = new Date(raw);
          dataCostituzioneFmt = isNaN(d.getTime()) ? '' : formatRomeDate(d);
        }
      }
      const showDataCostituzione = !!dataCostituzioneFmt && dataCostituzioneFmt !== 'Invalid Date';
      return `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  🏢 Profilo Aziendale
</h3>
<table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:8px;">
  <tbody>
    ${clienteExt.forma_giuridica ? `<tr><td style="padding:5px 10px;color:#64748b;width:38%;">Forma giuridica</td><td style="padding:5px 10px;font-weight:600;color:#1e293b;">${clienteExt.forma_giuridica}</td></tr>` : ''}
    ${showDataCostituzione ? `<tr style="background:#f8fafc;"><td style="padding:5px 10px;color:#64748b;">Data costituzione</td><td style="padding:5px 10px;font-weight:600;color:#1e293b;">${dataCostituzioneFmt}${anniAttivita != null ? ` <span style="color:#059669;font-size:12px;">(${anniAttivita} anni di attività)</span>` : ''}</td></tr>` : ''}
    ${clienteExt.capitale_sociale ? `<tr><td style="padding:5px 10px;color:#64748b;">Capitale sociale</td><td style="padding:5px 10px;font-weight:600;color:#1e293b;">€ ${safeFmt(clienteExt.capitale_sociale)}</td></tr>` : ''}
    ${clienteExt.codice_ateco ? `<tr style="background:#f8fafc;"><td style="padding:5px 10px;color:#64748b;">Codice ATECO</td><td style="padding:5px 10px;font-weight:600;color:#1e293b;">${clienteExt.codice_ateco}${clienteExt.ateco_descrizione ? ` — <span style="font-weight:400;color:#475569;">${clienteExt.ateco_descrizione.substring(0,100)}</span>` : ''}</td></tr>` : ''}
    ${showDataCostituzione && anniAttivita != null ? (anniAttivita >= 5 ? `<tr><td style="padding:5px 10px;color:#64748b;">Storicità</td><td style="padding:5px 10px;"><span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600;">✅ Azienda consolidata (${anniAttivita} anni)</span></td></tr>` : `<tr><td style="padding:5px 10px;color:#64748b;">Storicità</td><td style="padding:5px 10px;"><span style="background:#fef9c3;color:#854d0e;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600;">⚠️ Azienda giovane (${anniAttivita} anni)</span></td></tr>`) : ''}
  </tbody>
</table>`;
    })() : '');

    // ── Confronto bilanci YoY ─────────────────────────────────────────────
    const confrontoSection = safeSection((() => {
      if (bilanciMulti.length < 2) return '';
      const b0 = bilanciMulti[0]; // più recente
      const b1 = bilanciMulti[1]; // precedente
      const kpi0 = flattenKpi(b0.kpi);
      const kpi1 = flattenKpi(b1.kpi);
      const rows = kpi0.map(k0 => {
        const k1 = kpi1.find(k => k.label === k0.label);
        if (!k1 || k0.valore == null || k1.valore == null) return null;
        const v0 = Number(k0.valore);
        const v1 = Number(k1.valore);
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || Number.isNaN(v0) || Number.isNaN(v1)) return null;
        const delta = v0 - v1;
        const pct = v1 !== 0 ? ((delta / Math.abs(v1)) * 100) : null;
        return { label: k0.label, v0: k0.value, v1: k1.value, delta, pct, semaforo0: k0.semaforo };
      }).filter(Boolean).slice(0, 10);
      if (rows.length === 0) return '';
      return `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  📊 Evoluzione Finanziaria — ${b1.anno_esercizio} → ${b0.anno_esercizio}
</h3>
<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:8px;">
  <thead><tr style="background:#f1f5f9;">
    <th style="text-align:left;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">Indicatore</th>
    <th style="text-align:right;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">${b1.anno_esercizio}</th>
    <th style="text-align:right;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">${b0.anno_esercizio}</th>
    <th style="text-align:center;padding:7px 10px;color:#475569;border-bottom:1px solid #e2e8f0;">Variazione</th>
  </tr></thead>
  <tbody>
    ${rows.map((r, i) => {
      const trendColor = r.delta > 0 ? '#16a34a' : r.delta < 0 ? '#dc2626' : '#64748b';
      const trendIcon = r.delta > 0 ? '▲' : r.delta < 0 ? '▼' : '━';
      const pctStr = r.pct != null && Number.isFinite(r.pct) ? `${r.pct > 0 ? '+' : ''}${safeNum(r.pct)}%` : '';
      return `<tr style="background:${i%2===0?'#fff':'#f8fafc'};">` +
        `<td style="padding:5px 10px;color:#374151;">${r.label}</td>` +
        `<td style="padding:5px 10px;text-align:right;color:#64748b;">${r.v1}</td>` +
        `<td style="padding:5px 10px;text-align:right;font-weight:600;color:#1e293b;">${r.v0}</td>` +
        `<td style="padding:5px 10px;text-align:center;font-weight:700;color:${trendColor};">${trendIcon} ${pctStr}</td>` +
        `</tr>`;
    }).join('')}
  </tbody>
</table>`;
    })());

    // ── Segnali strutturali da visura ─────────────────────────────────────
    const visuraSection = safeSection((() => {
      const vj = clienteExt.visura_json;
      const allSegnali = Array.isArray(vj?.segnali_strutturali) ? vj.segnali_strutturali : [];
      const excludedFromBankEmail = new Set(
        Array.isArray(vj?.excluded_from_bank_email)
          ? vj.excluded_from_bank_email.filter(value => typeof value === 'string')
          : [],
      );
      const segnali = allSegnali.filter(signal => !excludedFromBankEmail.has(getStructuralSignalId(signal)));
      if (!vj || segnali.length === 0) return '';
      const warnings = segnali.filter(s => s.tipo === 'warning');
      const attenzione = segnali.filter(s => s.tipo === 'attenzione');
      const positivi = segnali.filter(s => s.tipo === 'positivo');
      const amm = vj.storico_amministratori ?? [];
      const sedi = vj.storico_sedi ?? [];
      const trasferimentiSede = Number.isInteger(vj.trasferimenti_sede)
        ? vj.trasferimenti_sede
        : sedi.filter(s => s.tipo === 'variazione').length;
      const rami = vj.passaggi_rami ?? [];
      return `
<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  🔍 Analisi Strutturale da Visura Camerale
</h3>
<div style="display:flex;gap:12px;margin-top:8px;flex-wrap:wrap;">
  <div style="flex:1;min-width:140px;background:#f8fafc;border-radius:8px;padding:10px 14px;border:1px solid #e2e8f0;text-align:center;">
    <div style="font-size:22px;font-weight:800;color:#1e293b;">${amm.length}</div>
    <div style="font-size:11px;color:#64748b;margin-top:2px;">Cariche analizzate</div>
    <div style="font-size:11px;font-weight:600;color:${amm.filter(a=>a.cessato).length>2?'#dc2626':'#374151'};">${amm.filter(a=>a.cessato).length} cessazioni</div>
  </div>
  <div style="flex:1;min-width:140px;background:#f8fafc;border-radius:8px;padding:10px 14px;border:1px solid #e2e8f0;text-align:center;">
    <div style="font-size:22px;font-weight:800;color:#1e293b;">${sedi.length}</div>
    <div style="font-size:11px;color:#64748b;margin-top:2px;">Sedi rilevate</div>
    <div style="font-size:11px;font-weight:600;color:${trasferimentiSede>1?'#d97706':'#374151'};">${trasferimentiSede} trasferimenti</div>
  </div>
  <div style="flex:1;min-width:140px;background:#f8fafc;border-radius:8px;padding:10px 14px;border:1px solid #e2e8f0;text-align:center;">
    <div style="font-size:22px;font-weight:800;color:${rami.length>0?'#d97706':'#1e293b'};">${rami.length}</div>
    <div style="font-size:11px;color:#64748b;margin-top:2px;">Rami d'azienda</div>
    <div style="font-size:11px;font-weight:600;color:#374151;">${rami.length>0?'Presenti':'Nessuno'}</div>
  </div>
</div>
${[...warnings, ...attenzione, ...positivi].map(s => {
  const bg = s.tipo==='warning'?'#fef2f2' : s.tipo==='positivo'?'#f0fdf4' : '#fffbeb';
  const border = s.tipo==='warning'?'#fca5a5' : s.tipo==='positivo'?'#86efac' : '#fde68a';
  const icon = s.tipo==='warning'?'⚠️' : s.tipo==='positivo'?'✅' : '💡';
  return `<div style="background:${bg};border-left:4px solid ${border};border-radius:4px;padding:10px 14px;margin-top:8px;">
  <strong style="font-size:13px;">${icon} ${s.titolo}</strong>
  <p style="margin:4px 0 0;font-size:12px;color:#374151;">${s.descrizione}</p>
</div>`;
}).join('')}
${vj.data_analisi ? (() => { const d = new Date(vj.data_analisi); return isNaN(d.getTime()) ? '' : `<p style="font-size:10px;color:#94a3b8;margin-top:8px;text-align:right;">Visura analizzata il ${formatRomeDate(d)}</p>`; })() : ''}`;
    })());

    const structuredRequirementsSection = structuredRequirements.length > 0
      ? `
<h3 style="color:#1e3a5f;margin-top:24px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  Informazioni compilate dal cliente
</h3>
${structuredRequirements.map(requirement => {
  if (requirement.input_type === 'text') {
    const textResponse = String(requirement.client_response?.text ?? '').trim();
    if (!textResponse) return '';
    return `<div style="margin:10px 0;padding:12px;background:#faf5ff;border-left:3px solid #7c3aed;border-radius:4px;">
      <p style="margin:0 0 5px;font-size:13px;font-weight:700;color:#4c1d95;">${escapeHtml(requirement.nome)}</p>
      <p style="margin:0;font-size:13px;color:#475569;white-space:pre-wrap;">${escapeHtml(textResponse)}</p>
    </div>`;
  }

  const contacts = requirement.client_response ?? {};
  const contactRoleLabels = {
    legal_representative: 'Legale rappresentante',
    administrator: 'Amministratore',
    beneficial_owner: 'Titolare effettivo',
  };
  const rows = Array.isArray(contacts.subjects) && contacts.subjects.length > 0
    ? contacts.subjects.map((subject, index) => {
        const roles = Array.isArray(subject?.roles)
          ? subject.roles.map(role => contactRoleLabels[role]).filter(Boolean)
          : [];
        return [roles.join(', ') || `Soggetto ${index + 1}`, subject];
      })
    : [
        ['Legale rappresentante', contacts.legal_representative],
        ['Amministratore', contacts.administrator],
        ...(Array.isArray(contacts.beneficial_owners)
          ? contacts.beneficial_owners.map((owner, index) => [`Titolare effettivo ${index + 1}`, owner])
          : []),
      ];
  const rowsHtml = rows.filter(([, rawContact]) => {
    const contact = rawContact && typeof rawContact === 'object' ? rawContact : {};
    return contact.subject_type === 'societa'
      ? [
          contact.denominazione_societa,
          contact.partita_iva,
          contact.legale_rappresentante_nome,
          contact.legale_rappresentante_cognome,
          contact.legale_rappresentante_email,
          contact.legale_rappresentante_cellulare,
        ].some(value => String(value ?? '').trim())
      : [contact.nome, contact.cognome, contact.email, contact.cellulare]
          .some(value => String(value ?? '').trim());
  }).map(([label, rawContact]) => {
    const contact = rawContact && typeof rawContact === 'object' ? rawContact : {};
    const isCompanyOwner = contact.subject_type === 'societa';
    const fullName = isCompanyOwner
      ? String(contact.denominazione_societa || 'Denominazione non indicata')
      : [contact.nome, contact.cognome].filter(Boolean).join(' ') || 'Nome non indicato';
    const representativeName = [
      contact.legale_rappresentante_nome,
      contact.legale_rappresentante_cognome,
    ].filter(Boolean).join(' ') || 'Non indicato';
    const subjectCell = isCompanyOwner
      ? `${escapeHtml(fullName)}<br><span style="font-size:11px;color:#64748b;">Legale rappresentante: ${escapeHtml(representativeName)}</span>`
      : escapeHtml(fullName);
    const email = isCompanyOwner ? contact.legale_rappresentante_email : contact.email;
    const mobile = isCompanyOwner ? contact.legale_rappresentante_cellulare : contact.cellulare;
    return `<tr>
      <td style="padding:7px;border:1px solid #cbd5e1;font-weight:700;">${escapeHtml(label)}</td>
      <td style="padding:7px;border:1px solid #cbd5e1;">${isCompanyOwner ? 'Società' : 'Persona fisica'}</td>
      <td style="padding:7px;border:1px solid #cbd5e1;">${subjectCell}</td>
      <td style="padding:7px;border:1px solid #cbd5e1;">${escapeHtml(isCompanyOwner ? contact.partita_iva || '—' : '—')}</td>
      <td style="padding:7px;border:1px solid #cbd5e1;">${escapeHtml(email || '—')}</td>
      <td style="padding:7px;border:1px solid #cbd5e1;">${escapeHtml(mobile || '—')}</td>
    </tr>`;
  }).join('');
  if (!rowsHtml) return '';
  return `<div style="margin:10px 0;">
    <p style="margin:0 0 7px;font-size:13px;font-weight:700;color:#312e81;">${escapeHtml(requirement.nome)}</p>
    <table style="width:100%;border-collapse:collapse;font-size:12px;">
      <thead><tr style="background:#eef2ff;">
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">Ruolo</th>
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">Tipo</th>
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">Soggetto</th>
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">P.IVA</th>
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">E-mail</th>
        <th style="padding:7px;border:1px solid #cbd5e1;text-align:left;">Cellulare</th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>`;
}).join('')}`
      : '';

    const standardHtmlBody = `<!DOCTYPE html>
<html><body style="font-family:sans-serif;max-width:650px;margin:auto;padding:24px;color:#1e293b;">
<div style="border-bottom:3px solid #1e3a5f;padding-bottom:12px;margin-bottom:20px;">
  <h2 style="color:#1e3a5f;margin:0;">Credifile — Pratica inviata</h2>
</div>
${bankNoteHtml}
<p>Gentile <strong>${pb.banks?.nome}</strong>,</p>
<p>Le trasmettiamo la documentazione relativa alla pratica di <strong>${cliente}</strong>
(rif. <code>${pratica.numero_pratica}</code>).</p>
${bankRequestSection}
<h3 style="color:#1e3a5f;margin-top:24px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  📎 Documenti allegati (${docLinks.length})
</h3>
<ul style="padding-left:20px;">${docsHtml}</ul>
${structuredRequirementsSection}
${profiloSection}
${visuraSection}
${partecipogrammaSection}
${kpiSection}
${generalSection}
${confrontoSection}
${finSection}
${bancabSection}
${bancabDetailSection}
${repSection}
<div style="margin-top:32px;padding:14px;background:#f8fafc;border-radius:8px;font-size:12px;color:#64748b;border-left:3px solid #1e3a5f;">
  ${replyContactHtml}
  Per rispondere a questa comunicazione utilizzare il pulsante "Rispondi" — la risposta verrà recapitata direttamente al referente della pratica.
</div>
<p style="margin-top:16px;font-size:11px;color:#94a3b8;">
  Questo messaggio è stato inviato automaticamente da <a href="${APP}" style="color:#64748b;">Credifile</a>.
</p>
</body></html>`;

    const integrationDocumentsHtml = docLinks.length > 0
      ? docLinks.map(document =>
          `<li style="margin:10px 0;">` +
          `<strong style="color:#374151;">${escapeHtml(document.nomeDoc)}</strong>` +
          ` — <a href="${escapeHtml(document.openedUrl)}" style="color:#2563eb;font-weight:600;">Apri</a>` +
          ` · <a href="${escapeHtml(document.downloadedUrl)}" style="color:#2563eb;font-weight:600;">Scarica</a>` +
          ` <span style="color:#888;font-size:11px;">(${escapeHtml(document.nomeFile)})</span>` +
          ` <span style="color:#888;font-size:11px;">(link valido 7 giorni)</span>` +
          `</li>`
        ).join('')
      : '<li style="color:#888;">Nessun nuovo file allegato</li>';

    const integrationAnswersHtml = answeredQuestions.length > 0
      ? `
<h3 style="color:#1e3a5f;margin-top:24px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  Risposte agli approfondimenti (${answeredQuestions.length})
</h3>
${answeredQuestions.map((question, index) => `
<div style="margin:10px 0;padding:12px;background:#f8fafc;border-left:3px solid #6366f1;border-radius:4px;">
  <p style="margin:0 0 5px;font-size:13px;font-weight:700;color:#374151;">${index + 1}. ${escapeHtml(question.domanda)}</p>
  <p style="margin:0;font-size:13px;color:#475569;white-space:pre-wrap;">${escapeHtml(question.risposta)}</p>
</div>`).join('')}`
      : '';

    const integrationHtmlBody = `<!DOCTYPE html>
<html><body style="font-family:sans-serif;max-width:650px;margin:auto;padding:24px;color:#1e293b;">
<div style="border-bottom:3px solid #4f46e5;padding-bottom:12px;margin-bottom:20px;">
  <h2 style="color:#312e81;margin:0;">Credifile — Invio approfondimenti</h2>
</div>
<p>Gentile <strong>${escapeHtml(pb.banks?.nome)}</strong>,</p>
<p>trasmettiamo i nuovi documenti e le eventuali risposte relativi agli approfondimenti richiesti per
<strong>${escapeHtml(cliente)}</strong> (rif. <code>${escapeHtml(pratica.numero_pratica)}</code>).</p>
${note ? `<p style="color:#555;margin-top:12px;"><strong>Riferimento richiesta:</strong> ${escapeHtml(note)}</p>` : ''}
<h3 style="color:#1e3a5f;margin-top:24px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">
  Documenti integrativi (${docLinks.length})
</h3>
<ul style="padding-left:20px;">${integrationDocumentsHtml}</ul>
${integrationAnswersHtml}
${partecipogrammaSection}
${finSection}
<div style="margin-top:32px;padding:14px;background:#f8fafc;border-radius:8px;font-size:12px;color:#64748b;border-left:3px solid #4f46e5;">
  ${replyContactHtml}
  Rispondendo a questa email, il messaggio verrà recapitato direttamente al referente della pratica.
</div>
<p style="margin-top:16px;font-size:11px;color:#94a3b8;">
  Comunicazione automatica inviata da <a href="${escapeHtml(APP)}" style="color:#64748b;">Credifile</a>.
</p>
</body></html>`;

    const emailSubject = integrationMode
      ? `Approfondimenti pratica ${cliente} (${pratica.numero_pratica}) — Credifile`
      : `Pratica ${cliente} (${pratica.numero_pratica}) — Credifile`;

    // 8. Invia via Resend. La mail principale e la copia archivio sono
    // richieste separate, così la casella di sistema è verificabile in modo
    // indipendente anche quando la banca è in TO.
    const emailPayload = {
      from: FROM,
      to: copyOnlyMode ? [copyEmail] : [bankEmail],
      subject: copyOnlyMode ? `Copia — ${emailSubject}` : emailSubject,
      html: integrationMode ? integrationHtmlBody : standardHtmlBody,
    };
    emailPayload.reply_to = replyEmail;
    if (commercialReportAttachment) emailPayload.attachments = [commercialReportAttachment];
    if (ccList.length > 0) emailPayload.cc = ccList;
    if (!copyOnlyMode && bccList.length > 0) emailPayload.bcc = bccList;

    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(emailPayload),
    });
    const emailBody = await emailRes.json();
    if (!emailRes.ok) {
      return res.status(502).json({ success: false, error: emailBody?.message ?? 'Errore Resend' });
    }

    let archiveEmailBody = null;
    let archiveError = null;
    if (archiveCopyRequired) {
      const archivePayload = {
        from: FROM,
        to: [ARCHIVE_CC],
        subject: `Copia archivio — ${copyOnlyMode ? `Copia — ${emailSubject}` : emailSubject}`,
        html: emailPayload.html,
      };
      archivePayload.reply_to = replyEmail;
      if (commercialReportAttachment) archivePayload.attachments = [commercialReportAttachment];
      try {
        const archiveResponse = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(archivePayload),
        });
        archiveEmailBody = await archiveResponse.json();
        if (!archiveResponse.ok) {
          archiveError = archiveEmailBody?.message ?? 'Errore invio copia archivio';
        }
      } catch (error) {
        archiveError = error instanceof Error ? error.message : String(error);
      }
    }

    const sentAt = new Date().toISOString();
    if (copyOnlyMode) {
      // Una copia separata è solo una comunicazione di archivio: non modifica
      // né lo stato della banca né il ciclo di approfondimento.
    } else if (integrationMode) {
      // Un approfondimento non deve riportare indietro lo stato della banca:
      // può essere richiesto durante istruttoria o delibera.
      await fetch(
        `${SUPABASE_URL}/rest/v1/practice_integration_requests?id=eq.${encodeURIComponent(integration_request_id)}`,
        {
          method: 'PATCH',
          headers: H,
          body: JSON.stringify({
            bank_sent_at: sentAt,
            bank_sent_by: actorProfile.id,
            bank_delivery_count: Number(integrationRequest.bank_delivery_count ?? 0) + 1,
          }),
        },
      );

    } else {
      // L'invio iniziale della pratica aggiorna soltanto la banca destinataria.
      await fetch(
        `${SUPABASE_URL}/rest/v1/practice_banks?practice_id=eq.${encodeURIComponent(practice_id)}&bank_id=eq.${encodeURIComponent(bank_id)}`,
        {
          method: 'PATCH',
          headers: H,
          body: JSON.stringify({ status: 'inviata', data_invio: sentAt, note: note ?? null }),
        },
      );
    }

    const deliveryType = copyOnlyMode ? 'copia' : integrationMode ? 'approfondimento' : 'pratica';
    const activityAction = copyOnlyMode
      ? 'documenti_banca_copia_inviati'
      : integrationMode
        ? 'approfondimenti_banca_inviati'
        : 'documenti_banca_inviati';
    const activityMetadata = {
      integration_request_id: integrationMode ? integration_request_id : null,
      practice_bank_id: pb.id,
      bank_id,
      banca: pb.banks?.nome ?? null,
      destinatari: copyOnlyMode ? [copyEmail] : [bankEmail],
      cc: ccList,
      uploaded_file_ids: docLinks.map(document => document.uploadedFileId).filter(Boolean),
      documenti: docLinks.map(document => document.nomeFile),
      risposte: answeredQuestions.map(question => question.id),
      delivery_type: deliveryType,
      resend_id: emailBody?.id ?? null,
      stato: 'inviata',
      nota_banca: !integrationMode && note ? String(note) : null,
      copia_archivio: archiveCopyRequired || primaryRecipient === ARCHIVE_CC,
      archive_resend_id: archiveEmailBody?.id ?? null,
      archive_error: archiveError,
      report_allegato: Boolean(commercialReportAttachment),
      relazione_forzatamente_esclusa: !includeReport,
      situazione_finanziamenti_inclusa: true,
      finanziamenti_inclusi: financing.length,
      reply_to: replyEmail,
      reply_to_role: replyContact.ruolo,
      reply_to_profile_id: replyContact.id,
    };

    // 10. Log storico email_send_log
    await fetch(`${SUPABASE_URL}/rest/v1/email_send_log`, {
      method: 'POST',
      headers: { ...H, Prefer: 'return=minimal' },
      body: JSON.stringify({
        practice_id,
        bank_id,
        bank_nome: pb.banks?.nome ?? null,
        destinatari: copyOnlyMode ? [copyEmail] : [bankEmail],
        cc: ccList.length > 0 ? ccList : null,
        bcc: !copyOnlyMode && bccList.length > 0 ? bccList : null,
        oggetto: copyOnlyMode ? `Copia — ${emailSubject}` : emailSubject,
        stato: 'inviata',
        sent_by: actorProfile.id,
        sent_by_nome: actorProfile.nome ?? actorProfile.email ?? null,
        resend_id: emailBody?.id ?? null,
        integration_request_id: integrationMode ? integration_request_id : null,
        delivery_type: deliveryType,
        uploaded_file_ids: docLinks.map(document => document.uploadedFileId).filter(Boolean),
      }),
    }).catch(() => null); // Non blocca se il log fallisce

    if (archiveCopyRequired) {
      await fetch(`${SUPABASE_URL}/rest/v1/email_send_log`, {
        method: 'POST',
        headers: { ...H, Prefer: 'return=minimal' },
        body: JSON.stringify({
          practice_id,
          bank_id,
          bank_nome: pb.banks?.nome ?? null,
          destinatari: [ARCHIVE_CC],
          cc: null,
          bcc: null,
          oggetto: `Copia archivio — ${copyOnlyMode ? `Copia — ${emailSubject}` : emailSubject}`,
          stato: archiveError ? 'errore' : 'inviata',
          errore: archiveError,
          sent_by: actorProfile.id,
          sent_by_nome: actorProfile.nome ?? actorProfile.email ?? null,
          resend_id: archiveEmailBody?.id ?? null,
          integration_request_id: integrationMode ? integration_request_id : null,
          delivery_type: 'copia',
          uploaded_file_ids: docLinks.map(document => document.uploadedFileId).filter(Boolean),
        }),
      }).catch(() => null);
    }

    // Ogni invio documentale entra anche nella timeline, inclusa la copia
    // richiesta dal campo "collaboratore banca". In questo modo la cronologia
    // resta utile anche prima che Resend notifichi consegna/apertura.
    await fetch(`${SUPABASE_URL}/rest/v1/practice_activity_log`, {
      method: 'POST',
      headers: { ...H, Prefer: 'return=minimal' },
      body: JSON.stringify({
        practice_id,
        action: activityAction,
        actor_id: actorProfile.id,
        actor_nome: actorProfile.nome ?? actorProfile.email ?? null,
        actor_ruolo: actorProfile.ruolo,
        metadata: activityMetadata,
      }),
    }).catch(() => null);

    // Notifica centralizzata agli utenti che seguono la pratica. L'invio
    // email resta riuscito anche se la notifica in-app non fosse disponibile.
    try {
      const adminRows = await fetch(
        `${SUPABASE_URL}/rest/v1/admin_profiles?ruolo=eq.super_admin&select=id`,
        { headers: H },
      ).then(response => response.ok ? response.json() : []);
      const recipientIds = new Set(
        [
          pratica.agent?.id,
          ...(Array.isArray(adminRows) ? adminRows.map(row => row?.id) : []),
        ].filter(Boolean),
      );
      if (recipientIds.size > 0) {
        const notificationType = integrationMode ? 'integrazione_inviata_banca' : 'email_inviata';
        const notificationTitle = copyOnlyMode
          ? `Copia documenti inviata a ${copyEmail}`
          : integrationMode
          ? `Approfondimenti inviati a ${pb.banks?.nome ?? 'banca'}`
          : `Pratica inviata a ${pb.banks?.nome ?? 'banca'}`;
        const notificationText = copyOnlyMode
          ? `${cliente}: tutti i documenti della pratica e la situazione finanziamenti sono stati trasmessi al collaboratore.`
          : integrationMode
          ? `${cliente}: nuovi documenti o risposte sono stati trasmessi alla banca.`
          : `${cliente}: documenti e relazione sono stati trasmessi alla banca.`;
        await fetch(`${SUPABASE_URL}/rest/v1/notifications`, {
          method: 'POST',
          headers: { ...H, Prefer: 'return=minimal' },
          body: JSON.stringify([...recipientIds].map(userId => ({
            user_id: userId,
            tipo: notificationType,
            titolo: notificationTitle,
            testo: notificationText,
            link: `/admin/pratiche/${practice_id}`,
            practice_id,
          }))),
        });
      }
    } catch (notificationError) {
      console.warn('Notifica invio banca non registrata:', notificationError);
    }

    return res.status(archiveError ? 502 : 200).json({
      success: !archiveError,
      partial_success: Boolean(archiveError),
      error: archiveError,
      sent_to: copyOnlyMode ? copyEmail : bankEmail,
      cc: ccList,
      bcc: copyOnlyMode ? [] : bccList,
      reply_to: replyEmail,
      reply_to_role: replyContact.ruolo,
      docs_sent: docLinks.length,
      report_attached: Boolean(commercialReportAttachment),
      relation_attached: false,
      relation_linked: !integrationMode && Boolean(commercialRelation?.pdf_url),
      answers_sent: answeredQuestions.length,
      delivery_type: deliveryType,
      bank_status_changed: !integrationMode && !copyOnlyMode,
      kpi_rows: integrationMode ? 0 : kpiRows.length,
      has_rep: integrationMode ? false : !!rep,
      financing_included: true,
      financing_rows: financing.length,
      archive_copy: archiveCopyRequired || primaryRecipient === ARCHIVE_CC,
      archive_resend_id: archiveEmailBody?.id ?? null,
      archive_status: archiveError ? 'errore' : archiveCopyRequired ? 'inviata' : 'non_necessaria',
      archive_error: archiveError,
      copy_only: copyOnlyMode,
    });

  } catch (e) {
    console.error('send-to-bank error:', e);
    return res.status(500).json({ success: false, error: String(e) });
  }
}
