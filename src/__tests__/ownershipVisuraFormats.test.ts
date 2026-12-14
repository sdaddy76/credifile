import { parseAmministratori, parseSoci, parseVisuraCompleta } from '@/lib/parseVisura';
import { buildOwnershipGraph, layoutOwnershipCompanies, ownershipSharesFromNominals, type OwnershipDocument } from '@/lib/partecipogramma';
import type { Socio } from '@/lib/types';

// Riproduzioni ridotte dei layout CCIAA, con nominativi e identificativi fittizi.
const partnersText = `
Denominazione: ALFA SOCIETA' SEMPLICE
Partita IVA 01234567890
3 Informazioni patrimoniali
Conferimenti Valore nominale dei conferimenti in Euro 1.000,00
4 Soci e titolari di cariche o qualifiche
Socio Amministratore ROSSI MARIO Rappresentante dell'impresa
Socio BIANCHI LUCA
Socio VERDI PAOLO
Socio Amministratore
ROSSI MARIO Rappresentante dell'impresa
Nato a ROMA (RM) il 01/01/1980
Codice fiscale: RSSMRA80A01H501Z
domicilio ROMA (RM)
VIA ESEMPIO 1
carica socio amministratore
Data atto di nomina: 26/02/2021
proprietà della quota TIPO DIRITTO: PROPRIETA'
COGNOME / DENOM.: ROSSI
CODICE FISCALE: RSSMRA80A01H501Z
NOME: MARIO
quota Quota: 800,00
Valuta: Euro
Socio
BIANCHI LUCA Nato a ROMA (RM) il 02/02/1982
Codice fiscale: BNCLCU82B02H501Y
domicilio ROMA (RM)
carica socio
Data atto di nomina: 26/02/2021
proprietà della quota TIPO DIRITTO: PROPRIETA'
COGNOME / DENOM.: BIANCHI
CODICE FISCALE: BNCLCU82B02H501Y
NOME: LUCA
quota Quota: 100,00
Valuta: Euro
Socio
VERDI PAOLO Nato a ROMA (RM) il 03/03/1975
Codice fiscale: VRDPLA75C03H501X
domicilio ROMA (RM)
carica socio
proprietà della quota TIPO DIRITTO: PROPRIETA'
COGNOME / DENOM.: VERDI
CODICE FISCALE: VRDPLA75C03H501X
NOME: PAOLO
quota Quota: 100,00
Valuta: Euro
5 Attività, albi ruoli e licenze
`;

const capitalText = `
Denominazione: BETA S.R.L.
Partita IVA: 09876543210
2 Capitale e strumenti finanziari
Capitale sociale in Euro Deliberato: 20.000,00
Sottoscritto: 20.000,00
Versato: 2.500,00
3 Soci e titolari di diritti su azioni e quote
Elenco dei soci e degli altri
titolari di diritti su azioni o
quote sociali al 03/12/2025
capitale sociale Capitale sociale dichiarato sul modello con cui è stato depositato l'elenco dei soci:
20.000,00 Euro
Quota di nominali: 14.950,00 Euro
Proprieta'
Di cui versati: 14.950,00
ALFA S.R.L. Codice fiscale: 01234567890
Tipo di diritto: proprieta'
Domicilio del titolare o rappresentante comune
ROMA (RM) VIA ESEMPIO 1
Quota di nominali: 5.050,00 Euro
Proprieta'
Di cui versati: 5.050,00
GAMMA SOCIETA' SEMPLICE Codice fiscale: 11111111111
Tipo di diritto: proprieta'
Domicilio del titolare o rappresentante comune
ROMA (RM) VIA ESEMPIO 2
4 Amministratori
Amministratore Unico ROSSI MARIO Rappresentante dell'impresa
Elenco amministratori
Amministratore Unico
ROSSI MARIO Rappresentante dell'impresa
Nato a ROMA (RM) il 01/01/1980
Codice fiscale: RSSMRA80A01H501Z
carica amministratore unico
`;

describe('visure CCIAA: soci, quote nominali e amministratori', () => {
  it('separa i nomi dalla nascita e legge i conferimenti dopo il CF ripetuto', () => {
    const parsed = parseVisuraCompleta(partnersText);
    expect(parsed.capitale_sociale).toBe(1000);
    expect(parsed.soci.map(socio => [socio.nome, socio.valore, socio.tipo_diritto])).toEqual([
      ['ROSSI MARIO', '800,00', 'proprieta'],
      ['BIANCHI LUCA', '100,00', 'proprieta'],
      ['VERDI PAOLO', '100,00', 'proprieta'],
    ]);
    expect(parsed.amministratori).toEqual([
      { nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', carica: 'Socio Amministratore' },
    ]);
    expect(ownershipSharesFromNominals(parsed.soci, parsed.capitale_sociale).map(socio => socio.percentuale)).toEqual(['80%', '10%', '10%']);
  });

  it('associa al titolare giusto la quota nominale precedente e non il capitale versato', () => {
    const parsed = parseVisuraCompleta(capitalText);
    expect(parsed.capitale_sociale).toBe(20000);
    expect(parsed.soci.map(socio => [socio.nome, socio.valore])).toEqual([
      ['ALFA S.R.L.', '14.950,00'],
      ["GAMMA SOCIETA' SEMPLICE", '5.050,00'],
    ]);
    expect(ownershipSharesFromNominals(parsed.soci, parsed.capitale_sociale).map(socio => socio.percentuale)).toEqual(['74.75%', '25.25%']);
    expect(parsed.amministratori).toEqual([
      { nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', carica: 'Amministratore Unico' },
    ]);
  });

  it('legge il presidente con carica su due righe senza includere rappresentante nel nome', () => {
    expect(parseAmministratori(`
      Indice
      5 Amministratori ....... 6
      5 Amministratori
      Presidente Consiglio
      Amministrazione
      ROSSI MARIO Rappresentante dell'impresa
      Nato a ROMA (RM) il 01/01/1980
      Codice fiscale: RSSMRA80A01H501Z
      carica presidente consiglio amministrazione
      Consigliere
      VERDI PAOLO Nato a ROMA (RM) il 03/03/1975
      Codice fiscale: VRDPLA75C03H501X
    `)).toEqual([
      { nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', carica: 'Presidente Consiglio Amministrazione' },
      { nome: 'VERDI PAOLO', codice_fiscale: 'VRDPLA75C03H501X', carica: 'Consigliere' },
    ]);
  });

  it('non trasferisce una quota incompleta al socio seguente', () => {
    const soci = parseSoci(capitalText.replace('Quota di nominali: 5.050,00 Euro', 'Quota di nominali: non disponibile'));
    expect(soci.map(socio => socio.valore)).toEqual(['14.950,00', '']);
    expect(ownershipSharesFromNominals(soci, 20000).every(socio => !socio.percentuale)).toBe(true);
  });

  it('non usa come denominatore il solo capitale versato', () => {
    expect(parseVisuraCompleta('Capitale versato: 2.500,00').capitale_sociale).toBeUndefined();
    const subscribed = capitalText
      .replace('Deliberato: 20.000,00', 'Deliberato: 30.000,00')
      .replace(/capitale sociale Capitale sociale dichiarato[^\n]*\n20.000,00 Euro/, '');
    expect(parseVisuraCompleta(subscribed).capitale_sociale).toBe(20000);
  });

  it('porta quote e amministratore nel grafico senza mutare la fonte o le rettifiche', () => {
    const parsed = parseVisuraCompleta(partnersText);
    const source: OwnershipDocument = {
      id: 'partners', name: 'partners.pdf', identifiers: ['01234567890'],
      companyName: 'ALFA SS', uploadedAt: '2026-01-01', soci: parsed.soci,
      capitaleSociale: parsed.capitale_sociale, amministratori: parsed.amministratori,
    };
    const client = { id: 'alfa', ragione_sociale: 'ALFA SS', piva: '01234567890' };
    const graph = buildOwnershipGraph(client, [source]);
    expect(graph.edges.map(edge => edge.percentage)).toEqual([80, 10, 10]);
    expect(graph.nodes.find(node => node.isClient)?.details?.amministratori).toHaveLength(1);
    expect(source.soci.every(socio => !socio.percentuale)).toBe(true);
    const manual = buildOwnershipGraph(client, [source], [], { '01234567890:RSSMRA80A01H501Z': '75' });
    expect(manual.edges.map(edge => edge.percentage)).toEqual([75, null, null]);
  });
});

describe('percentuali da nominali: condizioni conservative', () => {
  const shares = (): Socio[] => [
    { nome: 'ALFA SRL', codice_fiscale: '01234567890', valore: '600,00', percentuale: '', tipo_diritto: 'proprieta' },
    { nome: 'BETA SRL', codice_fiscale: '09876543210', valore: '400,00', percentuale: '', tipo_diritto: 'proprieta' },
  ];
  it.each([undefined, 0, -1000, 2000, NaN])('non calcola con capitale assente o incompatibile: %s', capital => {
    expect(ownershipSharesFromNominals(shares(), capital).map(socio => socio.percentuale)).toEqual(['', '']);
  });
  it.each(['usufrutto', 'nuda proprieta', undefined])('non presume proprietà piena per %s', right => {
    const soci = shares();
    soci[0].tipo_diritto = right;
    expect(ownershipSharesFromNominals(soci, 1000)).toBe(soci);
  });
  it('non normalizza percentuali esplicite contraddittorie e non modifica gli originali', () => {
    const soci = shares();
    expect(ownershipSharesFromNominals(soci, 1000).map(socio => socio.percentuale_calcolata)).toEqual([true, true]);
    expect(soci.map(socio => socio.percentuale)).toEqual(['', '']);
    soci[0].percentuale = '70%';
    expect(ownershipSharesFromNominals(soci, 1000)).toBe(soci);
  });
  it('non calcola da titolari duplicati o da importi ambigui', () => {
    const soci = shares();
    soci[1].codice_fiscale = soci[0].codice_fiscale;
    expect(ownershipSharesFromNominals(soci, 1000)).toBe(soci);
    soci[1].codice_fiscale = '09876543210';
    soci[0].valore = '600 euro circa';
    expect(ownershipSharesFromNominals(soci, 1000)).toBe(soci);
  });
});

it('conserva il CdA, dimensiona la scheda e avvisa della fusione senza cancellare società storiche', () => {
  const administrators = [
    { nome: 'ROSSI MARIO', carica: 'Presidente Consiglio Amministrazione' },
    { nome: 'VERDI PAOLO', carica: 'Consigliere' },
  ];
  const document: OwnershipDocument = {
    id: 'beta', name: 'beta.pdf', identifiers: ['09876543210'], companyName: 'BETA SRL',
    uploadedAt: '2026-01-01', documentDate: '2025-12-04', soci: [],
    sourceText: '5 Fusioni, scissioni, subentri\nFusione mediante incorporazione di ALFA SRL\nC.F. 01234567890',
    amministratori: administrators,
  };
  const client = { id: 'alfa', ragione_sociale: 'ALFA SRL', piva: '01234567890' };
  const graph = buildOwnershipGraph(client, [document]);
  expect(graph.nodes.filter(node => node.kind === 'company')).toHaveLength(2);
  expect(graph.nodes.find(node => node.identifier === '09876543210')?.details?.amministratori).toEqual(administrators);
  expect(graph.warnings.some(warning => warning.includes('fusione per incorporazione'))).toBe(true);
  const layout = layoutOwnershipCompanies(graph);
  const base = layoutOwnershipCompanies(buildOwnershipGraph(client, [{ ...document, amministratori: [administrators[0]] }]));
  expect(layout.nodes.find(node => node.node.identifier === '09876543210')!.height
    - base.nodes.find(node => node.node.identifier === '09876543210')!.height).toBe(48);
});
