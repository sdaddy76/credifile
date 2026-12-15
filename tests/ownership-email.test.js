import assert from 'node:assert/strict';
import test from 'node:test';
import { renderOwnershipEmail, validateOwnershipEmail } from '../src/lib/ownershipEmail.js';

export const ownershipSnapshot = {
  version: 1, client_id: 'client-test', generated_at: '2026-12-15T10:00:00Z',
  companies: [
    {
      name: 'Società principale', identifier: '11111111111', is_client: true,
      source_name: 'Visura principale.pdf', source_date: '2026-11-01',
      shareholders: [{ name: 'Holding di prova', identifier: '22222222222', percentage: '100%', calculated: false }],
      administrators: [{ name: 'Amministratrice Uno', role: 'Presidente CdA' }, { name: 'Amministratore Due', role: 'Consigliere' }],
    },
    {
      name: 'Holding di prova', identifier: '22222222222', is_client: false,
      source_name: 'Visura holding.pdf', source_date: '2026-11-02',
      shareholders: [{ name: 'Persona di prova', identifier: '', percentage: '80', calculated: true }],
      administrators: [{ name: 'Persona di prova', role: 'Socio Amministratore' }],
    },
  ],
  warnings: ['Partecipazione storica: verificare la fusione.'],
};

test('email: società collegate, tutti gli amministratori, quote e provenienza', () => {
  const html = renderOwnershipEmail(validateOwnershipEmail(ownershipSnapshot, 'client-test'));
  for (const content of ['Società principale', 'Holding di prova', 'Persona di prova',
    'Amministratrice Uno', 'Amministratore Due', 'Presidente CdA', 'Consigliere',
    'Socio Amministratore', '100%', '80%*', 'Visura holding.pdf', '02/11/2026', 'fusione']) {
    assert.ok(html.includes(content), content);
  }
  assert.match(html, /non attestano lo stato societario attuale/);
});

test('email: escape di nomi, fonti, cariche e avvisi', () => {
  const snapshot = structuredClone(ownershipSnapshot);
  snapshot.companies[0].name = '<img src=x onerror=alert(1)>';
  snapshot.companies[0].source_name = '<script>test</script>';
  snapshot.companies[0].administrators[0].role = '<svg onload=alert(1)>';
  snapshot.warnings = ['<a href="javascript:alert(1)">avviso</a>'];
  const html = renderOwnershipEmail(validateOwnershipEmail(snapshot, 'client-test'));
  assert.doesNotMatch(html, /<img|<script|<svg/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script/);
});

test('email: percentuali mancanti non diventano zero o quote inventate', () => {
  const snapshot = structuredClone(ownershipSnapshot);
  snapshot.companies[0].source_name = '';
  snapshot.companies[0].shareholders[0].percentage = '';
  snapshot.companies[1].shareholders[0].percentage = '-10';
  const html = renderOwnershipEmail(validateOwnershipEmail(snapshot, 'client-test'));
  assert.match(html, /Quota n.d./);
  assert.match(html, /compagine non verificata/);
  assert.doesNotMatch(html, /-10%|>0%/);
});

test('email: rifiuta cliente differente, schema malformato e dimensioni eccessive', () => {
  assert.throws(() => validateOwnershipEmail(ownershipSnapshot, 'other-client'));
  for (const change of [
    { version: 2 }, { companies: [] }, { companies: [null] }, { warnings: [null] },
    { generated_at: 'invalid' }, { companies: Array(101).fill(ownershipSnapshot.companies[0]) },
    { warnings: ['x'.repeat(2001)] },
  ]) assert.throws(() => validateOwnershipEmail({ ...ownershipSnapshot, ...change }, 'client-test'));
});
