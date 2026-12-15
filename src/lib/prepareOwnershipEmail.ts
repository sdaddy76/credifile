import { supabase } from './supabase';
import { buildOwnershipGraph, parseOwnershipPercentage } from './partecipogramma';
import { loadOwnershipDocuments } from './loadOwnershipDocuments';
import type { Client } from './types';

// Stessa ricostruzione della schermata, con dati e visure letti tramite RLS.
export async function prepareOwnershipEmail(practiceId: string) {
  const { data: practice, error: practiceError } = await supabase.from('practices')
    .select('client_id').eq('id', practiceId).single();
  if (practiceError || !practice?.client_id) {
    throw new Error('Impossibile leggere il cliente della pratica. Nessuna email inviata.');
  }
  const { data, error } = await supabase.from('clients')
    .select('*').eq('id', practice.client_id).single();
  if (error || !data) throw new Error('Impossibile leggere il partecipogramma. Nessuna email inviata.');
  const client = data as Client;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    const result = await loadOwnershipDocuments(client, () => {}, controller.signal);
    const candidate = client.visura_json?.partecipogramma_quote_overrides;
    const overrides = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? Object.fromEntries(Object.entries(candidate)
        .filter(([, value]) => (typeof value === 'string' || typeof value === 'number')
          && parseOwnershipPercentage(String(value)) !== null)
        .map(([key, value]) => [key, String(value)]))
      : {};
    const graph = buildOwnershipGraph(client, result.documents, [], overrides);
    // Nessun PDF, testo integrale, URL firmato o percorso storage nel payload.
    return {
      version: 1,
      client_id: client.id,
      generated_at: new Date().toISOString(),
      companies: graph.nodes.filter(node => node.kind === 'company').map(node => ({
        name: node.name,
        identifier: node.identifier,
        is_client: node.isClient,
        source_name: node.source?.name ?? '',
        source_date: node.source?.documentDate ?? '',
        shareholders: (node.details?.soci ?? []).map(socio => ({
          name: socio.nome,
          identifier: socio.codice_fiscale ?? '',
          percentage: socio.percentuale ?? '',
          calculated: socio.percentuale_calcolata === true,
        })),
        administrators: (node.details?.amministratori ?? []).map(administrator => ({
          name: administrator.nome,
          role: administrator.carica,
        })),
      })),
      warnings: [...result.warnings, ...graph.warnings],
    };
  } finally {
    clearTimeout(timeout);
  }
}
