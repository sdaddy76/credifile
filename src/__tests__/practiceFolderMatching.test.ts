import { suggestFolderDocumentMatch } from '@/lib/practiceFolderMatching';

describe('abbinamento dei file di una cartella alle richieste pratica', () => {
  const candidates = [
    { id: 'visura', nome: 'Visura camerale aggiornata' },
    { id: 'bilancio', nome: 'Bilancio ultimi 3 esercizi' },
    { id: 'situazione', nome: 'Situazione contabile infrannuale' },
  ];

  it('riconosce una tipologia chiaramente indicata nel nome file', () => {
    expect(suggestFolderDocumentMatch('VISURA-CAMERALE-2026.pdf', candidates)).toBe('visura');
    expect(suggestFolderDocumentMatch('situazione_contabile_infrannuale.xlsx', candidates)).toBe('situazione');
  });

  it('non decide da solo quando il nome è generico o ambiguo', () => {
    expect(suggestFolderDocumentMatch('bilancio.pdf', [
      { id: 'annuale', nome: 'Bilancio ultimi 3 esercizi' },
      { id: 'provvisorio', nome: 'Bilancio provvisorio' },
    ])).toBeNull();
    expect(suggestFolderDocumentMatch('documento.pdf', candidates)).toBeNull();
  });

  it('restituisce null senza candidati', () => {
    expect(suggestFolderDocumentMatch('visura.pdf', [])).toBeNull();
  });
});
