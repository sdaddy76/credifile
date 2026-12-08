export interface FolderDocumentCandidate {
  id: string;
  nome: string;
}

const IGNORED_TOKENS = new Set([
  'al', 'alla', 'alle', 'allo', 'ai', 'agli', 'del', 'della', 'delle', 'dello', 'dei',
  'degli', 'di', 'da', 'dal', 'dalla', 'dalle', 'dello', 'in', 'il', 'lo', 'la', 'le',
  'gli', 'i', 'e', 'ed', 'per', 'su', 'un', 'una', 'uno', 'con', 'copia', 'documento',
  'documenti', 'doc', 'scan', 'scansione', 'firmato', 'firmata', 'firmati', 'firmate',
  'aggiornato', 'aggiornata', 'ultimo', 'ultima', 'ultimi', 'ultime',
]);

const TOKEN_ALIASES: Record<string, string> = {
  bilanci: 'bilancio',
  camerali: 'camerale',
  dichiarazioni: 'dichiarazione',
  estratti: 'estratto',
  finanziamenti: 'finanziamento',
  fiscali: 'fiscale',
  visure: 'visura',
};

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('it-IT')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\b20\d{2}\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function tokens(value: string): string[] {
  return [...new Set(
    normalize(value)
      .split(' ')
      .filter(token => token.length > 1 && !IGNORED_TOKENS.has(token))
      .map(token => TOKEN_ALIASES[token] ?? token),
  )];
}

/**
 * Suggerisce la richiesta più simile anche se la corrispondenza è parziale:
 * la schermata d'importazione la mostra come proposta modificabile prima
 * dell'upload, così i nomi diversi da quelli della checklist non restano vuoti.
 */
export function suggestFolderDocumentMatch(
  fileName: string,
  candidates: FolderDocumentCandidate[],
): string | null {
  if (!candidates.length) return null;

  const fileTokens = tokens(fileName);
  const normalizedFile = normalize(fileName);
  if (!fileTokens.length || !normalizedFile) return null;

  const candidateTokens = candidates.map(candidate => tokens(candidate.nome));
  const frequencies = new Map<string, number>();
  candidateTokens.flat().forEach(token => frequencies.set(token, (frequencies.get(token) ?? 0) + 1));

  const weight = (token: string) => 1 + Math.log((candidates.length + 1) / ((frequencies.get(token) ?? 0) + 1));
  const scored = candidates.map((candidate, index) => {
    const docTokens = candidateTokens[index];
    if (!docTokens.length) return { id: candidate.id, score: 0, shared: 0, exact: false };

    const sharedTokens = docTokens.filter(token => fileTokens.includes(token));
    const docWeight = docTokens.reduce((sum, token) => sum + weight(token), 0);
    const sharedWeight = sharedTokens.reduce((sum, token) => sum + weight(token), 0);
    const normalizedDoc = normalize(candidate.nome);
    const exact = normalizedDoc.length >= 5
      && (normalizedFile.includes(normalizedDoc) || normalizedDoc.includes(normalizedFile));

    return {
      id: candidate.id,
      score: docWeight ? sharedWeight / docWeight : 0,
      shared: sharedTokens.length,
      exact,
    };
  }).sort((left, right) => right.score - left.score || Number(right.exact) - Number(left.exact));

  const best = scored[0];
  if (!best || best.score === 0) return null;
  return best.id;
}

export function suggestNewFolderDocumentName(fileName: string): string {
  return fileName
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeFolderDocumentLabel(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('it-IT')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
