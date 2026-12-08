import {
  suggestFolderDocumentMatch,
  suggestNewFolderDocumentName,
} from '@/lib/practiceFolderMatching';

describe('abbinamento dei file di una cartella alle richieste pratica', () => {
  const candidates = [
    { id: 'visura', nome: 'Visura camerale aggiornata' },
    { id: 'bilancio', nome: 'Bilancio ultimi 3 esercizi' },
    { id: 'situazione', nome: 'Situazione contabile infrannuale' },
  ];

  it('riconosce una tipologia chiaramente indicata nel nome file', () => {
    expect(suggestFolderDocumentMatch('VISURA-CAMERALE-2026.pdf', candidates)).toBe('visura');
    expect(suggestFolderDocumentMatch('situazione_contabile_infrannuale.xlsx', candidates)).toBe('situazione');
    expect(suggestFolderDocumentMatch('VISURE_CAMERALI.pdf', candidates)).toBe('visura');
  });

  it('propone la richiesta più simile quando il nome è ambiguo, lasciando la modifica all’utente', () => {
    expect(suggestFolderDocumentMatch('bilancio.pdf', [
      { id: 'annuale', nome: 'Bilancio ultimi 3 esercizi' },
      { id: 'provvisorio', nome: 'Bilancio provvisorio' },
    ])).toBe('annuale');
    expect(suggestFolderDocumentMatch('documento.pdf', candidates)).toBeNull();
  });

  it('precompila un nome di nuova richiesta dal nome del file', () => {
    expect(suggestNewFolderDocumentName('Dichiarazione_IVA-2025.pdf')).toBe('Dichiarazione IVA 2025');
  });

  it('restituisce null senza candidati', () => {
    expect(suggestFolderDocumentMatch('visura.pdf', [])).toBeNull();
  });
});
