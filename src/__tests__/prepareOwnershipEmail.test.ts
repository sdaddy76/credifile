import { supabase } from '@/lib/supabase';
import { loadOwnershipDocuments } from '@/lib/loadOwnershipDocuments';
import { prepareOwnershipEmail } from '@/lib/prepareOwnershipEmail';
import type { Client } from '@/lib/types';

jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/loadOwnershipDocuments', () => ({ loadOwnershipDocuments: jest.fn() }));

const fromMock = supabase.from as jest.Mock;
const loadMock = loadOwnershipDocuments as jest.Mock;
const shareholder = { nome: 'Holding', codice_fiscale: '22222222222', valore: '', percentuale: '' };
const client: Client = { id: 'client-1', email: '', created_at: '', updated_at: '', ragione_sociale: 'Principale', piva: '11111111111', soci: [shareholder],
  amministratori: [], visura_json: { partecipogramma_quote_overrides: { '11111111111:22222222222': '75' } } };
const document = { id: 'private/path.pdf', name: 'Visura.pdf', uploadedAt: '2026-11-01',
  companyName: 'Principale', identifiers: ['11111111111'], sourceText: 'TESTO PRIVATO NON TRASMETTERE', soci: [shareholder] };

beforeEach(() => {
  jest.clearAllMocks();
  fromMock.mockImplementation((table: string) => ({
    select: () => ({ eq: () => ({ single: async () => ({
      data: table === 'practices' ? { client_id: 'client-1' } : client, error: null as Error | null,
    }) }) }),
  }));
  loadMock.mockResolvedValue({ documents: [document], warnings: ['Fonte incompleta'], fileCount: 1 });
});

it('usa il cliente della pratica, applica quote salvate e non trasmette file o testo integrale', async () => {
  const result = await prepareOwnershipEmail('practice-1');
  expect(result.client_id).toBe('client-1');
  expect(loadMock).toHaveBeenCalledWith(client, expect.any(Function), expect.any(AbortSignal));
  expect(result.companies.find(company => company.is_client)?.shareholders[0].percentage).toBe('75%');
  expect(result.companies.map(company => company.name)).toContain('Holding');
  expect(result.warnings).toContain('Fonte incompleta');
  expect(JSON.stringify(result)).not.toMatch(/private\/path|TESTO PRIVATO/);
});

it('non costruisce un partecipogramma se la pratica non è leggibile', async () => {
  fromMock.mockReturnValue({ select: () => ({ eq: () => ({ single: async () => ({ data: null as Client | null, error: new Error('RLS') }) }) }) });
  await expect(prepareOwnershipEmail('forbidden')).rejects.toThrow('Nessuna email inviata');
  expect(loadMock).not.toHaveBeenCalled();
});

it('propaga gli errori di lettura delle visure senza inventare dati', async () => {
  loadMock.mockRejectedValue(new Error('Lettura non disponibile'));
  await expect(prepareOwnershipEmail('practice-1')).rejects.toThrow('Lettura non disponibile');
});
