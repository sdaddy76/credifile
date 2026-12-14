// Il bundle legacy include le compatibilità anche nel worker (es. Map.getOrInsertComputed).
// Il bundle moderno può fallire con "Invalid Root reference" su browser ancora supportati.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Socio, Amministratore } from './types';
import { pdfTextItemsToLines } from './pdfTextLines';
import pdfWorkerSrc from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;

export type SocioResult = Socio;
export type AmministratoreResult = Amministratore;

export interface VisuraResult {
  ragione_sociale?: string;
  codice_fiscale?: string;
  piva?: string;
  data_costituzione?: string;
  forma_giuridica?: string;
  capitale_sociale?: number;
  capitale_versato?: string;
  codice_ateco?: string;
  ateco_descrizione?: string;
  indirizzo?: string;
  email?: string;
  telefono?: string;
  soci: SocioResult[];
  amministratori: AmministratoreResult[];
  qualita: QualitaImportazione;
}

export interface QualitaImportazione {
  data_costituzione_trovata: boolean;
  soci_trovati: number;
  amministratori_trovati: number;
  capitale_trovato: boolean;
  ateco_trovato: boolean;
  piva_trovata: boolean;
  warnings: string[];
}

const CF_PF_RE = /\b([A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z])\b/g;

function cleanup(s: string): string {
  return s.trim().replace(/\s{2,}/g, ' ').replace(/[,|/\\]+$/, '').trim();
}

function parseItalianNumber(value?: string): number | undefined {
  if (!value) return undefined;
  const normalized = value.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? n : undefined;
}

export async function extractPdfText(arrayBuffer: ArrayBuffer): Promise<string> {
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const ct = await pg.getTextContent();
    // Conserva le righe ricostruite dalle coordinate PDF: la compagine
    // societaria è spesso una tabella e l'ordine dei campi è significativo.
    pages.push(pdfTextItemsToLines(ct.items).join('\n'));
  }
  return pages.join('\n');
}

export function isolaSezione(text: string, startPatterns: RegExp[], endPattern: RegExp): string {
  let bestIndex = -1;
  for (const pattern of startPatterns) {
    const idx = text.search(pattern);
    if (idx === -1) continue;
    if (bestIndex === -1 || idx < bestIndex) bestIndex = idx;
  }
  if (bestIndex === -1) return '';
  const sub = text.substring(bestIndex);
  const ei = sub.search(endPattern);
  return ei !== -1 ? sub.substring(0, ei) : sub;
}

export function parseDataCostituzione(text: string): string | undefined {
  const flat = text.replace(/\s+/g, ' ');
  const date = String.raw`(\d{1,2}[\/\.\-]\d{1,2}[\/\.\-]\d{2,4})`;
  const patterns = [
    new RegExp(String.raw`Data\s+atto\s+di\s+costituzione\s*[:\-]?\s*${date}`, 'i'),
    new RegExp(String.raw`Data\s+(?:di\s+)?costituzione\s*[:\-]?\s*${date}`, 'i'),
    new RegExp(String.raw`Data\s+iscrizione\s*[:\-]?\s*${date}`, 'i'),
    new RegExp(String.raw`(?:costituita|costituito)\s+il\s*${date}`, 'i'),
    new RegExp(String.raw`(?:Atto\s+costitutivo|Costituzione)\s*[:\-]?\s*${date}`, 'i'),
    /\b(\d{4}-\d{2}-\d{2})\b/i,
  ];
  for (const re of patterns) {
    const m = flat.match(re);
    if (m?.[1]) return cleanup(m[1]);
  }
  const anno = flat.match(/anno\s+di\s+costituzione\s*[:-]?\s*(\d{4})/i)?.[1];
  return anno ? `01/01/${anno}` : undefined;
}

export function parseSoci(raw: string): SocioResult[] {
  // Le visure PDF non hanno un formato unico: a seconda del gestore le
  // colonne possono essere nell'ordine nome/CF/valore/% oppure CF/nome/%.
  // Manteniamo le righe e delimitiamo ciascun record sul suo CF/P.IVA,
  // senza condividere le quote tra identificativi adiacenti.
  const normalized = stripVisuraPageFurniture(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n')
    .trim();
  const END_S5 = /(?:sezione\s+(?:V|5)\b|\b\d+[\s.)]\s*(?:Amministrat|Organ|Organi)|organi\s+sociali|organi\s+amministrativi|rappresentanza|persone\s+che\s+esercitano|cariche\s+sociali|partecipazioni\b)/i;
  const sectionStarts = [
    /(?:^|\n)\s*(?:sezione\s+)?(?:IV|4)[\s.\-)]*soci\s+e\s+titolari/gi,
    /(?:^|\n)\s*elenco\s+dei\s+soci\s+e\s+degli\s+altri\s+titolari/gi,
    /(?:^|\n)\s*elenco\s+soci\s*(?:e\s+degli\s+altri\s+titolari)?/gi,
    /(?:^|\n)\s*sintesi\s+della\s+composizione\s+societaria/gi,
    /(?:^|\n)\s*composizione\s+societaria/gi,
    /(?:^|\n)\s*compagine\s+societaria/gi,
    /(?:^|\n)\s*assetto\s+proprietario/gi,
  ];
  const startIndexes = new Set<number>();
  for (const pattern of sectionStarts) {
    for (const match of normalized.matchAll(pattern)) {
      startIndexes.add((match.index ?? 0) + (match[0].startsWith('\n') ? 1 : 0));
    }
  }
  const scoredSections = [...startIndexes].map(startIndex => {
    const tail = normalized.substring(startIndex);
    const endIndex = tail.search(END_S5);
    const section = endIndex > 0 ? tail.substring(0, endIndex) : tail;
    const personalIds = section.match(/\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gi)?.length ?? 0;
    const companyIds = section.match(/\b\d{11}\b/g)?.length ?? 0;
    const percentages = section.match(/\d{1,3}(?:[.,]\d+)?\s*%/g)?.length ?? 0;
    const ownershipLabels = section.match(/(?:codice\s+fiscale|quota\s+di\s+nominali|tipo\s+di\s+diritto|propriet[aà]|usufrutto)/gi)?.length ?? 0;
    const indexPenalty = /\.{5,}\s*\d+\s*$/m.test(section) && personalIds + companyIds === 0 ? 30 : 0;
    return {
      section,
      score: personalIds * 20 + companyIds * 15 + percentages * 8 + ownershipLabels * 3 - indexPenalty,
    };
  });
  scoredSections.sort((a, b) => b.score - a.score || b.section.length - a.section.length);

  const s4 = (scoredSections[0]?.score > 0 ? scoredSections[0].section : '')
    || isolaSezione(normalized, [
      /composizione\s+societaria/i,
      /compagine\s+societaria/i,
      /assetto\s+proprietario/i,
      /elenco\s+soci/i,
      /soci\s+e\s+titolari/i,
      /titolari\s+(?:di\s+)?(?:quote|diritti)/i,
    ], END_S5)
    || isolaSezione(normalized, [
      /(?:sezione\s+(?:IV|4)\b|\b4[\s.)]\s*Soci|quote\s+sociali|partecipazioni\s+sociali)/i,
    ], END_S5)
    || normalized;

  const lines = s4.split('\n').map(line => line.trim()).filter(Boolean);
  const results: SocioResult[] = [];
  const seen = new Map<string, number>();
  const STOP_WORDS = new Set([
    'SOCIO', 'SOCI', 'TITOLARE', 'TITOLARI', 'QUOTA', 'QUOTE', 'SOCIALE',
    'PARTECIPAZIONE', 'PARTECIPAZIONI', 'CODICE', 'FISCALE', 'NOME',
    'COGNOME', 'VALORE', 'PERCENTUALE', 'TIPO', 'DIRITTI', 'SEZIONE',
    'CAPITALE', 'NATO', 'NATA', 'RESIDENTE', 'DOMICILIO', 'AMMINISTRATORE',
    'PRESIDENTE', 'CONSIGLIERE', 'RAPPRESENTANTE', 'CARICA', 'E',
    'AMMINISTRAZIONE', 'ORGANO', 'ESPONENTI',
    'COMPOSIZIONE', 'SOCIETARIA', 'EUR', 'EURO', 'PROPRIETA', 'PROPRIETÀ',
    'USUFRUTTO', 'DIRITTO', 'NUDA',
    'POSSEDUTO', 'POSSEDUTA', 'DETTAGLIO', 'AZIONI', 'AMMONTARE',
  ]);
  const CF_RE = /\b([A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z])\b/gi;
  const PIVA_RE = /\b(\d{11})\b/g;
  const VALUE_RE = /(?:€|euro|eur)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2}))\s*(?:€|euro|eur)?/i;
  const PCT_RE = /(\d{1,3}(?:[.,]\d{1,4})?)\s*%/i;
  const normalizeKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9ÀÈÉÌÒÙ]/g, '');
  const cleanName = (value: string): string => value.split(ADMIN_PERSON_DETAILS)[0]
    .replace(/\bRappresentante\s+dell['’]impresa\b/gi, '')
    .replace(/\b(?:CODICE|FISCALE|CF|P\.?\s*IVA|NOME|COGNOME|SOCIO|SOCI|TITOLARE|TITOLARI|QUOTA|QUOTE|VALORE|PERCENTUALE|DIRITTO|DIRITTI|PROPRIET[AÀ]|USUFRUTTO|NUDA|AMMONTARE|EURO|EUR)\b/gi, ' ')
    .replace(/\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gi, ' ')
    .replace(/\b\d{11}\b/g, ' ')
    .replace(/\b\d{1,3}(?:[.\s]\d{3})*(?:,\d+)?\b/g, ' ')
    .replace(/[%€|:;()[\]{}]/g, ' ')
    .replace(/(^|\s)['’](?=\s|$)/g, '$1')
    .replace(/(^|\s)\.(?=\s|$)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const nameFrom = (value: string): string => {
    const cleaned = cleanName(value);
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return '';
    // Prendi l'ultimo gruppo di parole utile prima dell'identificativo:
    // le intestazioni del PDF ("composizione societaria", "cognome e nome")
    // vengono così escluse senza imporre che il nominativo sia tutto maiuscolo.
    let end = tokens.length;
    while (end > 0 && STOP_WORDS.has(tokens[end - 1].toUpperCase())) end--;
    let start = Math.max(0, end - 6);
    for (let i = end - 2; i >= start; i--) {
      if (STOP_WORDS.has(tokens[i].toUpperCase())) {
        start = i + 1;
        break;
      }
    }
    let candidate = tokens.slice(start, end).join(' ');
    // Evita l'artefatto frequente "E DI ROSSI MARIO" prodotto da colonne
    // estratte in ordine diverso, senza eliminare un cognome "DI ...".
    candidate = candidate.replace(/^E\s+DI\s+/i, '').trim();
    return candidate.split(/\s+/).length >= 2 ? candidate : '';
  };
  const add = (nome: string, id: string, valore = '', percentuale = '') => {
    const clean = nameFrom(nome);
    if (!clean || clean.length < 3 || STOP_WORDS.has(clean.toUpperCase())) return;
    const key = normalizeKey(id) || normalizeKey(clean);
    const existing = seen.get(key);
    if (existing !== undefined) {
      // Se la stessa riga è stata ricostruita da due pattern, conserviamo
      // la versione con più dati invece di creare un doppione.
      if (!results[existing].valore && valore) results[existing].valore = valore;
      if (!results[existing].percentuale && percentuale) results[existing].percentuale = percentuale;
      const previousKey = normalizeKey(results[existing].nome);
      const cleanKey = normalizeKey(clean);
      const cleanWords = clean.split(/\s+/).length;
      const isCleanerContainedName = cleanWords >= 2
        && cleanWords <= 5
        && previousKey !== cleanKey
        && (previousKey.endsWith(cleanKey) || previousKey.includes(cleanKey));
      const narrativeWords = /\b(?:NON|CORRETTO|ABBINAMENTO|COSTANTEMENTE|REVISIONI|POSIZIONI|ELENCO|SOCI|INFOCAMERE|CODICE|FISCALE)\b/i;
      const previousLooksNarrative = narrativeWords.test(results[existing].nome);
      const candidateLooksNarrative = narrativeWords.test(clean);
      if (isCleanerContainedName || (previousLooksNarrative && !candidateLooksNarrative)) {
        results[existing].nome = clean;
      }
      return;
    }
    seen.set(key, results.length);
    results.push({ nome: clean, codice_fiscale: id, valore, percentuale });
  };

  const idMatches = (value: string): string[] => [
    ...Array.from(value.matchAll(CF_RE), m => m[1]),
    ...Array.from(value.matchAll(PIVA_RE), m => m[1]),
  ];
  const recordName = (value: string, id: string) =>
    id.length === 16 ? administratorNameFromText(cleanName(value), id) : nameFrom(value);
  const rightFrom = (value: string) => {
    const right = value.match(/(?:tipo\s+(?:di\s+)?diritto)\s*:\s*([^\n]+)/i)?.[1]?.trim();
    return right && /^propriet[aà]['’]?\s*$/i.test(right) ? 'proprieta' : right;
  };
  // CCIAA riporta la quota PRIMA del titolare nelle società di capitali,
  // e DOPO domicilio/nomina (con CF ripetuto) nelle società di persone.
  // Delimitare i record espliciti evita di spostare importi tra due soci.
  const nominalStarts = [...s4.matchAll(/^[ \t]*Quota\s+di\s+nominali\s*:[^\n]*/gim)];
  const partnerStarts = [...s4.matchAll(/^[ \t]*Socio(?:[ \t]+Amministratore)?[ \t]*$/gim)];
  const readRecords = (starts: RegExpMatchArray[], personal: boolean) => {
    starts.forEach((start, index) => {
      const block = s4.slice(start.index!, starts[index + 1]?.index ?? s4.length);
      const ids = [...new Set(idMatches(block))];
      if (ids.length !== 1) return;
      const id = ids[0];
      const taxOffset = block.indexOf(id);
      const before = block.slice(0, taxOffset);
      const name = personal
        ? administratorNameFromText(before, id)
        : recordName(before.split('\n').pop() || '', id)
          || recordName(before.split('\n').slice(-2).join(' '), id);
      if (!name) return;
      const value = personal
        ? block.match(/^[ \t]*(?:quota[ \t]+)?quota\s*:\s*([\d.,]+)/im)?.[1]
        : start[0].match(/:\s*([\d.,]+)/)?.[1];
      add(name, id, value ?? '');
      const resultIndex = seen.get(normalizeKey(id));
      if (resultIndex !== undefined) results[resultIndex].tipo_diritto = rightFrom(block);
    });
  };
  readRecords(nominalStarts, false);
  readRecords(partnerStarts, true);
  // Un solo record per identificativo: le finestre sovrapposte prendevano
  // la quota della riga precedente e trasformavano il CF del piè di pagina
  // in un socio della stessa società. Non attraversare mai un altro socio.
  lines.forEach((line, index) => {
    const ids = idMatches(line);
    if (ids.length !== 1) return;
    const administrationOnly = /amministrator|presidente|consigliere|sindaco|revisore|liquidatore|cariche\s+sociali/i.test(line)
      && !/soci?|titolari?|quot[ae]|partecipazion/i.test(line);
    if (administrationOnly) return;
    const id = ids[0];
    const content = line.replace(id, ' ');
    const next = lines[index + 1] ?? '';
    const isData = (value: string) => /^(?:propriet[aà]['’]?|nuda\s+propriet[aà]|usufrutto|quota|valore|percentuale|tipo\s+di\s+diritto|di\s+cui|ammontare|€|eur\b|\d)/i.test(value);
    const idLabel = /^(?:codice\s+fiscale|c\.?\s*f\.?|partita\s+iva|p\.?\s*iva)\s*:?\s*$/i;
    const prefix: string[] = [];
    let previousName = '';
    // In alcune tabelle CCIAA il nome è seguito da importo/quota e SOLO
    // dopo arriva il CF. Risali nel record, ma mai oltre un altro CF.
    for (let offset = index - 1; offset >= Math.max(0, index - 4); offset--) {
      const candidate = lines[offset];
      if (idMatches(candidate).length) break;
      prefix.unshift(candidate);
      if (isData(candidate) || idLabel.test(candidate)) continue;
      previousName = recordName(candidate, id);
      if (previousName) break;
    }
    // Non chiamare il socio corrente con il nome del prossimo record.
    const nextHasOwnId = idMatches(lines[index + 2] ?? '').length > 0
      || (idLabel.test(lines[index + 2] ?? '') && idMatches(lines[index + 3] ?? '').length > 0);
    const nextName = !nextHasOwnId && !idMatches(next).length && !isData(next) ? recordName(next, id) : '';
    const inlineName = recordName(content, id);
    const nome = inlineName || previousName || nextName;
    if (!nome) return;
    const nameLine = inlineName ? content : next;
    const afterLines: string[] = [];
    const start = !inlineName && !previousName && nextName ? index + 2 : index + 1;
    for (const candidate of lines.slice(start, start + 5)) {
      if (idMatches(candidate).length) break;
      if (/^(?:socio|titolare|quotista)\s*:/i.test(candidate)) break;
      if (nameFrom(candidate) && !isData(candidate)) break;
      afterLines.push(candidate);
    }
    const source = [...(!inlineName && previousName ? prefix : [nameLine]), content, ...afterLines].join(' ');
    const valueMatch = source.match(/(?:valore|quota(?:\s+di\s+nominali)?|capitale|importo|ammontare|€|eur)\s*[:-]?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2}))/i)
      ?? source.replace(PCT_RE, '').match(VALUE_RE);
    const pctMatch = source.match(PCT_RE);
    add(nome, id, valueMatch?.[1] ?? '', pctMatch?.[1] ? `${pctMatch[1]}%` : '');
  });

  // Fallback per testi ancora appiattiti: copre il formato più comune
  // "NOME COGNOME CF VALORE PERCENTUALE" senza reintrodurre gli amministratori.
  const flat = s4.replace(/\n/g, ' ');
  const direct = /\b([A-ZÀÈÉÌÒÙ][A-ZÀÈÉÌÒÙ'’-]{1,24}(?:\s+[A-ZÀÈÉÌÒÙ][A-ZÀÈÉÌÒÙ'’-]{1,24}){1,4})\s+(?:C(?:odice)?\s*F(?:iscale)?\s*[:-]?\s*)?([A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z])\b/gi;
  for (const match of results.length ? [] : flat.matchAll(direct)) {
    const after = flat.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 180);
    const pct = after.match(PCT_RE)?.[1] ?? '';
    const value = after.match(VALUE_RE)?.[1] ?? '';
    if (pct || /soci?|titolari?|quot[ae]|partecipazion/i.test(flat.slice(Math.max(0, (match.index ?? 0) - 80), (match.index ?? 0) + 80))) {
      add(match[1], match[2], value, pct ? `${pct}%` : '');
    }
  }

  return results;
}

/** Rimuove soltanto blocchi riconoscibili di intestazione/piè di pagina CCIAA. */
export function stripVisuraPageFurniture(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const removed = new Set<number>();
  const furniture = /^(?:registro\s+imprese|archivio\s+ufficiale\s+della|documento\s+n\s*[.°]?\s|estratt[ao]\s+dal\s+registro\s+imprese\s+(?:il|in\s+data)\b|visura\s+(?:ordinaria|storica)|socio\s+valore\s*%\s*tipo\s+diritto\s*$|pagina\s+\d|page\s+\d|\d+\s*(?:di|\/)\s*\d+\s*$)/i;
  lines.forEach((line, index) => {
    if (!/^(?:registro\s+imprese|archivio\s+ufficiale\s+della|documento\s+n\s*[.°]?\s)/i.test(line.trim())) return;
    const nearby = lines.slice(index, index + 10);
    const taxLine = nearby.findIndex(value => /^\s*codice\s+fiscale\s*:?\s*\d{11}\s*$/i.test(value));
    if (taxLine < 0) return;
    for (let offset = 0; offset <= taxLine; offset++) removed.add(index + offset);
  });
  return lines.filter((line, index) => !removed.has(index) && !furniture.test(line.trim())).join('\n');
}

const LEGAL_WORDS_AMM = new Set([
  'COSTITUISCE','OGGETTO','DELIBERA','DELIBERATO','CONFERITI','CONFERIRE',
  'VENGONO','VIENE','SOCIETA','RESPONSABILITA','LIMITATA','AVENTE','ESERCIZIO',
  'IMPRESA','ATTIVITA','MEDESIMA','STESSA','QUANTO','QUANDO','OVVERO','NONCHE',
  'FATTO','CASO','SENSI','NORMA','LEGGE','DECRETO','ARTICOLO','COMMA','LETTERA',
  'PUNTO','NUMERO','CONTRATTO','STATUTO','ATTO','VERBALE','ASSEMBLEA','RIUNIONE',
  'CAPITALE','QUOTA','VALORE','IMPORTO','EURO','LIRE','CIASCUN','SEGUENTE',
  'SEGUENTI','PRESENTE','PRESENTI','PREDETTO','PREDETTI','SUDDETTO','SUDDETTI',
  'MEDESIMO','ALTRETTANTO','ALTRESI','POTERI','POTERE','FACOLTA','FIRMA',
  'FIRMARE','RAPPRESENTARE','AMMINISTRATORE','AMMINISTRATORI','AMMINISTRAZIONE','AMMINISTRATIVO',
  'UNICO','ORGANO','CONSIGLIO','PRESIDENTE','CARICA','CODICE','FISCALE','NATO',
  'NATA','DOMICILIO','RESIDENZA','INDIRIZZO',
]);

function isPersonName(s: string): boolean {
  if (!s || s.length < 4 || s.length > 70) return false;
  const words = s.trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  for (const w of words) {
    if (w.length < 2 || w.length > 25) return false;
    if (LEGAL_WORDS_AMM.has(w.toUpperCase())) return false;
    if (!/^[A-ZÀÈÉÌÒÙ][A-ZÀÈÉÌÒÙa-zàèéìòùA-Z'-]*$/i.test(w)) return false;
  }
  return true;
}

const CARICA_PATTERN = String.raw`(Socio\s+Amministratore|Amministratore\s+(?:Unico|[Dd]elegato)|AMM(?:\.RE?|INISTRATORE)?\s*(?:UNICO|[Uu]nico|DELEGATO|[Dd]elegato)|Presidente(?:\s+(?:del\s+)?C(?:onsiglio(?:\s+(?:di\s+)?Amministrazione)?|\.?D\.?A\.?))?|Consiglier[ea](?:\s+[Dd]elegato)?|Liquidatore(?:\s+[Uu]nico)?|Direttore\s+[Gg]enerale)`;

// Non cercare nomi dentro luogo di nascita, domicilio o residenza. Questi
// campi possono precedere il CF ed essere in maiuscolo come il nominativo.
const ADMIN_PERSON_DETAILS = /\b(?:nat[oa]\b|luogo\s+di\s+nascita|data\s+di\s+nascita|domicili[oa]|residen(?:te|za)|indirizzo)\b/i;

function administratorNameMatchesTaxId(name: string, taxId: string): boolean {
  const words = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/\s+/);
  const code = (value: string, firstName: boolean) => {
    const letters = value.replace(/[^A-Z]/g, '');
    const consonants = letters.replace(/[AEIOU]/g, '');
    if (firstName && consonants.length >= 4) return consonants[0] + consonants[2] + consonants[3];
    return (consonants + letters.replace(/[^AEIOU]/g, '') + 'XXX').slice(0, 3);
  };
  // Le visure possono riportare sia cognome/nome sia nome/cognome e nomi
  // composti: confrontare tutte le separazioni, non una lista di comuni.
  for (let split = 1; split < words.length; split++) {
    const left = words.slice(0, split).join('');
    const right = words.slice(split).join('');
    if (code(left, false) + code(right, true) === taxId.slice(0, 6)
      || code(right, false) + code(left, true) === taxId.slice(0, 6)) return true;
  }
  return false;
}

function administratorNameFromText(text: string, taxId?: string): string {
  const personalPart = text.split(ADMIN_PERSON_DETAILS)[0]
    .replace(/\bRappresentante\s+dell['’]impresa\b/gi, '')
    .replace(/\b(?:CODICE\s+FISCALE|C\.?\s*F\.?|COGNOME\s+E\s+NOME|NOMINATIVO)\b/gi, ' ')
    .replace(new RegExp(CARICA_PATTERN, 'gi'), '|')
    .replace(/^\s*socio\s*:?\s*/i, '')
    .split('|').pop()!
    .replace(/[\s:;,]+$/, '').trim();
  const words = personalPart.split(/\s+/);
  for (let count = Math.min(4, words.length); count >= 2; count--) {
    const candidate = words.slice(-count).join(' ');
    if (isPersonName(candidate) && (!taxId || administratorNameMatchesTaxId(candidate, taxId))) return candidate;
  }
  return '';
}

// The optional second argument remains accepted for legacy PDF callers.
export function parseAmministratori(raw: string, sociCFs?: Set<string>): AmministratoreResult[];
export function parseAmministratori(raw: string): AmministratoreResult[] {
  const clean = stripVisuraPageFurniture(raw);
  const headings = [...clean.matchAll(/^[ \t]*(?:\d+[\s.)-]+)?(?:Amministratori|Organo\s+amministrativo|Organi\s+sociali|Soci\s+e\s+titolari\s+di\s+cariche\s+o\s+qualifiche|Esponenti\s*,?\s*Consiglio\s+di\s+amministrazione)[^\n]*$/gim)]
    .filter(match => !/\.{4,}/.test(match[0]));
  const detailedSection = headings[headings.length - 1];
  if (detailedSection && /Soci\s+e\s+titolari\s+di\s+cariche/i.test(detailedSection[0])) {
    const section = clean.slice(detailedSection.index);
    const partners = [...section.matchAll(/^[ \t]*Socio(?:[ \t]+Amministratore)?[ \t]*$/gim)];
    if (partners.length) {
      const administrators: AmministratoreResult[] = [];
      partners.forEach((partner, index) => {
        if (!/amministratore/i.test(partner[0])) return;
        const block = section.slice(partner.index!, partners[index + 1]?.index ?? section.length);
        const cf = block.match(new RegExp(CF_PF_RE.source, 'i'))?.[1];
        if (!cf || administrators.some(person => person.codice_fiscale === cf)) return;
        administrators.push({
          nome: administratorNameFromText(block.slice(0, block.indexOf(cf)), cf) || 'N/D',
          codice_fiscale: cf, carica: 'Socio Amministratore',
        });
      });
      return administrators;
    }
  }
  const s5 = (detailedSection ? clean.slice(detailedSection.index) : '') || isolaSezione(clean,
    [/(?:sezione\s+(?:V|5)\b|\b5[\s.)]\s*(?:organo\s+)?amministrat|organo\s+amministrativo|organi\s+sociali|persone\s+che\s+esercitano|esponenti\s*,?\s*consiglio\s+di\s+amministrazione)/i],
    /(?:sezione\s+(?:VI|6)\b|\b6[\s.)]\s*Sindac|titolari\s+di\s+cariche|titolare\s+effettivo|societ[aà]\s+partecipate|unit[aà]\s+locali|$)/i,
  ) || clean;

  const results: AmministratoreResult[] = [];
  const seenCFs = new Set<string>();
  const seenNames = new Set<string>();

  const cfReCopy = new RegExp(CF_PF_RE.source, 'g');
  let cfm: RegExpExecArray | null;
  let previousTaxIdEnd = 0;
  while ((cfm = cfReCopy.exec(s5)) !== null) {
    const cf = cfm[1];
    const nameStart = Math.max(previousTaxIdEnd, cfm.index - 250);
    previousTaxIdEnd = cfm.index + cf.length;
    const existingIndex = results.findIndex(person => person.codice_fiscale === cf);
    if (existingIndex >= 0 && results[existingIndex].nome !== 'N/D') continue;
    const beforeCF = s5.substring(nameStart, cfm.index);
    const winStart = Math.max(0, cfm.index - 350);
    const winEnd = Math.min(s5.length, cfm.index + cf.length + 350);
    const window = s5.substring(winStart, winEnd);
    const caricaMatch = Array.from(beforeCF.matchAll(new RegExp(CARICA_PATTERN, 'gi'))).pop()
      ?? window.match(new RegExp(CARICA_PATTERN, 'i'));
    if (!caricaMatch) continue;

    seenCFs.add(cf);
    const carica = caricaMatch[1].replace(/\s+/g, ' ').trim();
    let nome = administratorNameFromText(beforeCF, cf);
    if (!nome) {
      const afterCF = s5.substring(cfm.index + cf.length, cfm.index + cf.length + 250);
      const leadingName = afterCF.match(/^\s*[,-]?\s*([A-ZÀÈÉÌÒÙ][A-ZÀÈÉÌÒÙ\s'-]{4,70}?)(?=\s+(?:nato|nata|\d{2}[/-]|\bdi\b|Rap|Carica|Cod))/i)?.[1] ?? '';
      nome = administratorNameFromText(leadingName, cf);
    }
    if (seenNames.has(nome || cf)) continue;
    seenNames.add(nome || cf);
    const person = { nome: nome || 'N/D', codice_fiscale: cf, carica };
    if (existingIndex >= 0) results[existingIndex] = person;
    else results.push(person);
  }

  if (results.length === 0) {
    const CARICA_RE = new RegExp(CARICA_PATTERN, 'gi');
    let m: RegExpExecArray | null;
    while ((m = CARICA_RE.exec(s5)) !== null) {
      const carica = m[1].replace(/\s+/g, ' ').trim();
      const after = s5.substring(m.index + m[0].length, m.index + m[0].length + 400);
      const before = s5.substring(Math.max(0, m.index - 200), m.index);
      const cfMatch = after.match(/\b([A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z])\b/);
      const cf = cfMatch?.[1];
      if (cf && seenCFs.has(cf)) continue;
      if (cf) seenCFs.add(cf);

      let rawNome = administratorNameFromText(after.split(/\b(?:Codice\s+fiscale|[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z])\b/i)[0], cf);
      if (!isPersonName(rawNome)) {
        rawNome = administratorNameFromText(before, cf);
      }
      if (!isPersonName(rawNome)) continue;
      const nome = rawNome.replace(/\b(?:CODICE|FISCALE|NATO|NATA|DEL|DELLA|CARICA|RAPPRESENTANTE|UNICO|DELEGATO)\b/gi, '').replace(/\s{2,}/g, ' ').trim();
      if (!nome || nome.length < 3 || seenNames.has(nome)) continue;
      seenNames.add(nome);
      results.push({ nome, codice_fiscale: cf, carica });
    }
  }

  return results;
}

export function parseVisuraCompleta(text: string): VisuraResult {
  const clean = text.replace(/[^\S\n]+/g, ' ').replace(/\n+/g, '\n');
  const flat = clean.replace(/\n/g, ' ');
  const get = (patterns: RegExp[]): string | undefined => {
    for (const re of patterns) {
      const m = flat.match(re);
      if (m?.[1]?.trim()) return cleanup(m[1]);
    }
  };

  const B = String.raw`(?=\s+(?:Data\s+(?:atto|cost)|Forma\s+giuridica|Natura\s+giuridica|Codice\s+[Ff]iscale|Partita\s+IVA|P\.?\s*IVA|Sede\s+legale|Indirizzo|Numero\s+REA|REA\s|Registro\s+[Ii]mprese|Iscrizione|Stato\s+dell|Capitale|Pec\b|PEC\b|Attivit|Oggetto\s+sociale|Sistema\s+di|Durata\s+della|Poteri\b|Archivio\s+ufficiale))`;
  const LABEL_RS = String.raw`(?:Denominazione(?:\s*[\/eo]\s*[Rr]agione\s+[Ss]ociale)?|Ragione\s+[Ss]ociale)\s*[:\-]?\s*`;
  const ragione_sociale = (() => {
    // Nei report BPER/CRIF il nome è nella sezione anagrafica, mentre
    // l'indice iniziale contiene riferimenti omonimi e numeri di pagina.
    // Risolviamo prima il formato riconoscibile e solo dopo applichiamo i
    // fallback generici delle visure camerali tradizionali.
    const lines = clean.split('\n').map(line => line.trim());
    const legalSuffix = /(?:S\.?\s*P\.?\s*A\.?|S\.?\s*R\.?\s*L\.?|S\.?\s*N\.?\s*C\.?|S\.?\s*A\.?\s*S\.?|S\.?\s*S\.?|SOCIETA['’]?\s+(?:PER\s+AZIONI|A\s+RESPONSABILITA['’]?\s+LIMITATA))\b/i;
    const anagraficaCandidates: Array<{ name: string; score: number }> = [];
    lines.forEach((line, index) => {
      if (!/^ANAGRAFICA\s+IMPRESA$/i.test(line)) return;
      const window = lines.slice(index + 1, index + 32);
      const hasAddress = window.some(value => /Sede\s+dell['’]impresa/i.test(value));
      const hasGeneralInfo = window.some(value => /INFORMAZIONI\s+GENERALI/i.test(value));
      const name = window.find(value => {
        if (!value || /^(?:INFORMAZIONI|GENERALI|DATI|FISCALI|REGISTRAZIONE)$/i.test(value)) return false;
        if (/^(?:Sede\s+dell['’]impresa|Forma\s+giuridica|Stato\s+dell['’]impresa|Codice\s+fiscale|Partita\s+IVA)$/i.test(value)) return false;
        return legalSuffix.test(value) && !/^(?:Report|Full\s+Impresa|Codice\s+fiscale)/i.test(value);
      });
      if (name) {
        anagraficaCandidates.push({
          name: cleanup(name),
          score: (hasAddress ? 100 : 0) + (hasGeneralInfo ? 20 : 0) + (index > 0 ? 1 : 0),
        });
      }
    });
    anagraficaCandidates.sort((a, b) => b.score - a.score);
    if (anagraficaCandidates[0]?.name) return anagraficaCandidates[0].name;

    const m1 = flat.match(new RegExp(LABEL_RS + String.raw`(.{2,}?)` + B, 'i'));
    if (m1?.[1]?.trim()) return cleanup(m1[1]);
    const m2 = flat.match(new RegExp(LABEL_RS + String.raw`([^\:]{2,80}?(?:S\.?\s*R\.?\s*L\.?|S\.?\s*P\.?\s*A\.?|S\.?\s*N\.?\s*C\.?|S\.?\s*A\.?\s*S\.?|SRL|SPA|SNC|SAS|S\.?\s*S\.?|Soc\.?\s*Coop\.?|ONLUS|ETS|APS|ODV|IMPRESA\s+INDIVIDUALE)\.?)`, 'i'));
    if (m2?.[1]?.trim()) return cleanup(m2[1]);
    return undefined;
  })();

  const piva = get([/Partita\s*IVA\s*[:-]?\s*(\d{11})/i, /P\.?\s*IVA\s*[:-]?\s*(\d{11})/i]) ?? flat.match(/\b(\d{11})\b/)?.[1];
  const codice_fiscale_raw = get([/Codice\s+[Ff]iscale\s*[:-]?\s*([A-Z0-9]{11,16})/i, /C\.?\s*F\.?\s*[:-]?\s*([A-Z0-9]{11,16})/i, /\bCF\b\s*[:-]?\s*([A-Z0-9]{11,16})/i]);
  const codice_fiscale = codice_fiscale_raw && codice_fiscale_raw !== piva ? codice_fiscale_raw : piva;

  const forma_giuridica = get([/Forma\s+giuridica\s*[:-]?\s*([^:]{3,80}?)(?=\s+(?:Capitale|Sede|Data|Codice|Partita|Registro|REA|Attivit))/i, /Natura\s+giuridica\s*[:-]?\s*([^:]{3,80}?)(?=\s+(?:Capitale|Sede|Data|Codice|Partita|Registro|REA|Attivit))/i]);
  const ADDR_B = String.raw`(?=\s+(?:Partita\s+IVA|P\.?\s*IVA|Codice\s+[Ff]iscale|Pec\b|PEC\b|REA\s|Registro|Telefono|Tel\b|Email|Attivit|Stato\s+dell|Forma\s+giuridica))`;
  const indirizzo = (() => {
    const addressLines = clean.split('\n').map(line => line.trim()).filter(Boolean);
    const addressLabelIndex = addressLines.findIndex(line => /^(?:Sede\s+legale|Sede\s+dell['’]impresa)\s*:?\s*$/i.test(line));
    if (addressLabelIndex >= 0) {
      const parts: string[] = [];
      for (const line of addressLines.slice(addressLabelIndex + 1, addressLabelIndex + 6)) {
        if (/^(?:Forma\s+giuridica|Stato\s+dell['’]impresa|Data\s+iscrizione|Codice\s+fiscale|Partita\s+IVA|Numero\s+REA|E-?mail|PEC|Ateco\b|CLASSIFICAZIONE)/i.test(line)) break;
        parts.push(line);
      }
      if (parts.length > 0) return cleanup(parts.join(' '));
    }
    const m = flat.match(new RegExp(String.raw`(?:Sede\s+legale|Sede\s+dell['’]impresa)\s*[:\-]?\s*(.{5,})` + ADDR_B, 'i'));
    if (m?.[1]?.trim()) return cleanup(m[1]);
    return get([
      /(?:Sede\s+legale|Sede\s+dell['’]impresa)\s*[:-]?\s*([^:]{5,160}?)(?=\s+(?:Forma\s+giuridica|Partita\s+IVA|Codice\s+[Ff]iscale|PEC|Email|Attivit))/i,
      /Indirizzo\s*[:-]?\s*([^:]{5,120})/i,
    ]);
  })();

  const atecoMatch = flat.match(/Ateco\s+2025\s*[:-]?\s*(\d{2}\.\d{2}(?:\.\d{1,2})?)\s*(?:-\s*)?(.{5,120}?)(?=\s+Ateco\s+2007|\s+RAE\/SAE|\s+SIC\s+2007|$)/i)
    ?? flat.match(/(?:Attivit[àa]\s+(?:prevalente|principale|esercitata)|codice\s+ATECO|ATECO)\s*[:-]?\s*[^\d]*(\d{2}\.\d{2}(?:\.\d{1,2})?)(?:\s+([^.;]{5,120}))?/i)
    ?? flat.match(/\bATECO\b[^\d]*(\d{2}\.\d{2}(?:\.\d{1,2})?)(?:\s+([^.;]{5,120}))?/i);
  const codice_ateco = atecoMatch?.[1];
  const ateco_descrizione = atecoMatch?.[2] ? cleanup(atecoMatch[2]) : undefined;
  const email = flat.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/)?.[1];
  const telMatch = flat.match(/\b((?:\+39\s?|0039\s?)?(?:0\d{1,4}[\s-]?\d{5,10}|3\d{2}[\s-]?\d{6,7}))\b/);
  const telefonoRaw = telMatch?.[1]?.replace(/\s+/g, ' ').trim();
  const telefono = (telefonoRaw && piva && telefonoRaw.replace(/[\s-]/g, '') === piva) ? undefined : telefonoRaw;
  const data_costituzione = parseDataCostituzione(flat);
  const capitale_versato = get([/[Cc]apitale\s+sociale\s+in\s+[Ee]uro\s+versato\s*[:-]?\s*(?:€\s*)?([\d.,]+)/i, /[Cc]apitale\s+(?:sociale\s+)?(?:interamente\s+)?versato\s*[:-]?\s*(?:€\s*)?([\d.,]+)/i, /[Cc]apitale\s+versato\s*[:-]?\s*(?:€\s*)?([\d.,]+)/i, /versato\s*[:-]?\s*(?:€\s*)?([\d.,]+)/i]);
  const capitaleSocialeRaw = get([
    /Capitale\s+sociale\s+dichiarato[^:]*:\s*([\d.,]+)/i,
    /capitale\s+sociale\s+in\s+Euro\s+Deliberato\s*:\s*[\d.,]+\s+Sottoscritto\s*:\s*([\d.,]+)/i,
    /capitale\s+sociale\s+in\s+Euro\s+Sottoscritto\s*:\s*([\d.,]+)/i,
    /Valore\s+nominale\s+dei\s+conferimenti\s+in\s+Euro\s*:?[\s]*([\d.,]+)/i,
    /capitale\s+sociale\s*[:-]?\s*(?:€\s*)?(\d[\d.,]*)/i,
  ]);
  // Il parser soci usa le righe per ricostruire correttamente le colonne del
  // PDF; non passare il testo appiattito, altrimenti due righe adiacenti
  // possono essere deduplicate come se fossero lo stesso socio.
  const soci = parseSoci(clean);
  const sociCFs = new Set(soci.map(s => s.codice_fiscale).filter(Boolean));
  const amministratori = parseAmministratori(clean, sociCFs);

  const warnings: string[] = [];
  if (!data_costituzione) warnings.push('Data costituzione assente');
  if (soci.length === 0) warnings.push('Soci non trovati');
  if (amministratori.length === 0) warnings.push('Amministratori non trovati');
  if (!codice_ateco) warnings.push('ATECO assente');
  if (!piva) warnings.push('P.IVA assente');

  return {
    ragione_sociale,
    codice_fiscale,
    piva,
    data_costituzione,
    forma_giuridica,
    capitale_sociale: parseItalianNumber(capitaleSocialeRaw),
    capitale_versato,
    codice_ateco,
    ateco_descrizione,
    indirizzo,
    email,
    telefono,
    soci,
    amministratori,
    qualita: {
      data_costituzione_trovata: Boolean(data_costituzione),
      soci_trovati: soci.length,
      amministratori_trovati: amministratori.length,
      capitale_trovato: Boolean(capitale_versato || capitaleSocialeRaw),
      ateco_trovato: Boolean(codice_ateco),
      piva_trovata: Boolean(piva),
      warnings,
    },
  };
}
