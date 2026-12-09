import { parseAmministratori, parseSoci, parseVisuraCompleta } from '@/lib/parseVisura';

describe('parseAmministratori: nominativo e dati anagrafici separati', () => {
  it.each(['Rossi Mario', 'ROSSI MARIO'])('non scambia Nocera Inferiore con %s', nome => {
    const administrators = parseAmministratori(`
      Organo amministrativo
      Amministratore Unico ${nome}
      Nato a NOCERA INFERIORE
      Codice fiscale RSSMRA80A01H501Z
    `);
    expect(administrators).toEqual([
      { nome, codice_fiscale: 'RSSMRA80A01H501Z', carica: 'Amministratore Unico' },
    ]);
  });

  it('non presenta una località come persona quando manca il nome', () => {
    expect(parseAmministratori('Organo amministrativo Amministratore Unico Nato a NOCERA INFERIORE Codice fiscale RSSMRA80A01H501Z'))
      .toEqual([expect.objectContaining({ nome: 'N/D' })]);
  });

  it('rifiuta un nome non compatibile con il codice fiscale', () => {
    expect(parseAmministratori('Organo amministrativo Amministratore Unico NOCERA INFERIORE Codice fiscale RSSMRA80A01H501Z'))
      .toEqual([expect.objectContaining({ nome: 'N/D' })]);
  });

  it('separa anche domicilio e residenza dal nome', () => {
    expect(parseAmministratori('Organo amministrativo Amministratore Unico ROSSI MARIO domicilio NOCERA INFERIORE Codice fiscale RSSMRA80A01H501Z'))
      .toEqual([expect.objectContaining({ nome: 'ROSSI MARIO' })]);
  });

  it('conserva i nomi composti e l’ordine nome/cognome', () => {
    expect(parseAmministratori('Organo amministrativo Amministratore Unico DE LUCA ANNA MARIA Codice fiscale DLCNMR79D41F205Q'))
      .toEqual([expect.objectContaining({ nome: 'DE LUCA ANNA MARIA' })]);
    expect(parseAmministratori('Organo amministrativo Amministratore Unico Mario Rossi Codice fiscale RSSMRA80A01H501Z'))
      .toEqual([expect.objectContaining({ nome: 'Mario Rossi' })]);
  });

  it('legge il nome prima della carica anche senza codice fiscale', () => {
    expect(parseAmministratori('Organo amministrativo ROSSI MARIO Amministratore Unico'))
      .toEqual([expect.objectContaining({ nome: 'ROSSI MARIO' })]);
  });

  it('non inventa un amministratore senza CF usando il domicilio', () => {
    expect(parseAmministratori('Organo amministrativo Amministratore Unico domicilio NOCERA INFERIORE')).toEqual([]);
  });

  it('mantiene separate due persone con cariche e codici fiscali diversi', () => {
    const administrators = parseAmministratori(`
      Organo amministrativo
      Amministratore Unico Rossi Mario Nato a NOCERA INFERIORE Codice fiscale RSSMRA80A01H501Z
      Consigliere VERDI PAOLO Nato a ROMA Codice fiscale VRDPLA75C03H501X
    `);
    expect(administrators.map(person => person.nome)).toEqual(['Rossi Mario', 'VERDI PAOLO']);
    expect(administrators.map(person => person.carica)).toEqual(['Amministratore Unico', 'Consigliere']);
  });

  it('recupera il nome da un’occorrenza successiva dello stesso CF senza duplicare la persona', () => {
    expect(parseAmministratori(`
      Organo amministrativo
      Amministratore Unico Nato a NOCERA INFERIORE Codice fiscale RSSMRA80A01H501Z
      Amministratore Unico ROSSI MARIO Codice fiscale RSSMRA80A01H501Z
    `)).toEqual([{ nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', carica: 'Amministratore Unico' }]);
  });
});

describe('parseSoci', () => {
  it('estrae più soci da una tabella con nome, quota, percentuale e codice fiscale', () => {
    const soci = parseSoci(`
      4. SOCI E TITOLARI DI QUOTE
      Cognome e nome Valore quota Percentuale Codice fiscale
      ROSSI MARIO 6.000,00 60,00% RSSMRA80A01H501Z
      BIANCHI LUCA 4.000,00 40,00% BNCLCU82B02H501Y
      5. ORGANO AMMINISTRATIVO
      AMMINISTRATORE UNICO VERDI PAOLO VRDPLA75C03H501X
    `);

    expect(soci).toEqual([
      expect.objectContaining({ nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', percentuale: '60,00%' }),
      expect.objectContaining({ nome: 'BIANCHI LUCA', codice_fiscale: 'BNCLCU82B02H501Y', percentuale: '40,00%' }),
    ]);
  });

  it('riconosce soci società con P.IVA e ordine colonne variabile', () => {
    const soci = parseSoci(`
      ELENCO SOCI
      ALFA HOLDING SRL 01234567890 25.000,00 75%
      BETA INVESTIMENTI S.P.A. 09876543210 8.333,33 25%
      CARICHE SOCIALI
      PRESIDENTE ROSSI MARIO RSSMRA80A01H501Z
    `);

    expect(soci).toHaveLength(2);
    expect(soci.map(s => s.codice_fiscale)).toEqual(['01234567890', '09876543210']);
  });

  it('mantiene i soci con etichette su righe separate', () => {
    const soci = parseSoci(`
      COMPOSIZIONE SOCIETARIA
      Socio: DE LUCA ANNA MARIA
      Codice fiscale: DLCNMR79D41F205Q
      Quota: EUR 10.000,00
      Percentuale: 100%
      ORGANI SOCIALI
      Amministratore unico: NERI GIORGIO
    `);

    expect(soci).toEqual([
      expect.objectContaining({ nome: 'DE LUCA ANNA MARIA', codice_fiscale: 'DLCNMR79D41F205Q', valore: '10.000,00', percentuale: '100%' }),
    ]);
  });

  it('non interpreta il piè pagina CCIAA come socio e non trasferisce la quota precedente', () => {
    const soci = parseSoci(`
      ELENCO SOCI
      ROSSI MARIO
      RSSMRA80A01H501Z
      PROPRIETA' AMMONTARE 1.000,00 EURO 10%
      Registro Imprese
      Archivio ufficiale della CCIAA
      Documento n. T 123 estratto il 01/10/2026
      ALFA SRL
      Codice Fiscale 01234567890
      Visura ordinaria societa' di capitale
      4 di 8
      BETA HOLDING SRL
      Codice fiscale
      09876543210
      PROPRIETA' AMMONTARE 9.000,00 EURO 90%
      ORGANI SOCIALI
    `);
    expect(soci).toEqual([
      expect.objectContaining({ nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', percentuale: '10%' }),
      expect.objectContaining({ nome: 'BETA HOLDING SRL', codice_fiscale: '09876543210', percentuale: '90%' }),
    ]);
  });

  it('non prende la percentuale dal socio successivo quando manca la quota', () => {
    const soci = parseSoci(`
      ELENCO SOCI
      ROSSI MARIO
      RSSMRA80A01H501Z
      BIANCHI LUCA
      BNCLCU82B02H501Y
      PROPRIETA' 40%
      ORGANI SOCIALI
    `);
    expect(soci.map(socio => socio.percentuale)).toEqual(['', '40%']);
  });

  it('mantiene il nome corretto quando la quota è tra nominativo e CF', () => {
    const soci = parseSoci(`
      ELENCO SOCI
      ROSSI MARIO
      3.475,00 34,75% proprieta'
      RSSMRA80A01H501Z
      BIANCHI LUCA
      3.475,00 34,75% proprieta'
      BNCLCU82B02H501Y
      VERDI PAOLO
      3.050,00 30,5% proprieta'
      VRDPLA75C03H501X
      ORGANI SOCIALI
    `);
    expect(soci.map(socio => socio.nome)).toEqual(['ROSSI MARIO', 'BIANCHI LUCA', 'VERDI PAOLO']);
    expect(soci.map(socio => socio.percentuale)).toEqual(['34,75%', '34,75%', '30,5%']);
  });

  it('ricongiunge nome e CF separati da un cambio pagina CCIAA e intestazioni ripetute', () => {
    const soci = parseSoci(`
      4 Soci e titolari di diritti su azioni e quote
      Socio Valore % Tipo diritto
      ROSSI MARIO 3.475,00 34,75 % proprieta'
      Visura ordinaria societa' di capitale • 5 di 9
      Registro Imprese ALFA SRL
      Archivio ufficiale della CCIAA
      Codice Fiscale 01234567890
      Documento n . T 123456789
      estratto dal Registro Imprese in data 01/09/2026
      Socio Valore % Tipo diritto
      RSSMRA80A01H501Z
      BIANCHI LUCA 6.525,00 65,25 % proprieta'
      BNCLCU82B02H501Y
      5 Amministratori
    `);
    expect(soci).toEqual([
      expect.objectContaining({ nome: 'ROSSI MARIO', codice_fiscale: 'RSSMRA80A01H501Z', percentuale: '34,75%' }),
      expect.objectContaining({ nome: 'BIANCHI LUCA', codice_fiscale: 'BNCLCU82B02H501Y', percentuale: '65,25%' }),
    ]);
  });

  it('salta riepilogo e indice InfoCamere e legge la sezione soci effettiva', () => {
    const soci = parseSoci(`
      L'IMPRESA IN CIFRE
      Soci e titolari di diritti su
      azioni e quote
      1
      Amministratori 1

      Indice
      4 Soci e titolari di diritti su azioni e quote ..... 6
      5 Amministratori ..... 7

      4 Soci e titolari di diritti su azioni e quote
      Sintesi della composizione societaria e degli altri titolari di diritti su azioni o quote sociali al 17/09/2025
      Socio Valore % Tipo diritto
      SCARSELLA LUCA 20.000,00 100 % proprieta'
      SCRLCU93T02A269D

      Elenco dei soci e degli altri titolari di diritti su azioni o quote sociali al 17/09/2025
      capitale sociale Capitale sociale dichiarato: 20.000,00 Euro
      Quota di nominali: 20.000,00 Euro
      Proprieta'
      Di cui versati: 20.000,00
      SCARSELLA LUCA Codice fiscale: SCRLCU93T02A269D
      Tipo di diritto: proprieta'
      Domicilio del titolare o rappresentante comune
      FERENTINO (FR) VIA CASILINA NORD 188 CAP 03013

      5 Amministratori
      Amministratore Unico SCARSELLA LUCA
      Codice fiscale: SCRLCU93T02A269D
    `);

    expect(soci).toEqual([
      expect.objectContaining({
        nome: 'SCARSELLA LUCA',
        codice_fiscale: 'SCRLCU93T02A269D',
        valore: '20.000,00',
        percentuale: '100%',
      }),
    ]);
  });
});

it('separa soci e amministratori nel parsing completo', () => {
  const parsed = parseVisuraCompleta(`
    Denominazione/Ragione Sociale: ACME COSTRUZIONI SRL
    Partita IVA: 12345678901
    4. SOCI E TITOLARI DI QUOTE
    ROSSI MARIO 6.000,00 60% RSSMRA80A01H501Z
    BIANCHI LUCA 4.000,00 40% BNCLCU82B02H501Y
    5. ORGANO AMMINISTRATIVO
    Amministratore unico VERDI PAOLO VRDPLA75C03H501X
    Codice ATECO: 41.20.00
  `);

  expect(parsed.soci.map(s => s.codice_fiscale)).toEqual(['RSSMRA80A01H501Z', 'BNCLCU82B02H501Y']);
  expect(parsed.amministratori.map(a => a.codice_fiscale)).toContain('VRDPLA75C03H501X');
});

it('legge il formato Report Impresa BPER/CRIF', () => {
  const parsed = parseVisuraCompleta(`
    ANAGRAFICA IMPRESA
    INTENT S.P.A.
    INFORMAZIONI GENERALI
    Sede dell'impresa
    VIA PRENESTINA NUOVA, 301/C - 00036 PALESTRINA (RM)
    Forma giuridica
    SOCIETA' PER AZIONI
    Codice fiscale
    12326171001
    Partita IVA
    12326171001
    CLASSIFICAZIONE ATTIVITA'
    Ateco 2025
    62.20.10 - ATTIVITÀ DI CONSULENZA INFORMATICA
    Ateco 2007
    62.02 - CONSULENZA NEL SETTORE DELLE TECNOLOGIE DELL'INFORMATICA

    ELENCO SOCI
    ELENCO SOCI E DEGLI ALTRI TITOLARI DI DIRITTI SU AZIONI E QUOTE SOCIALI
    Dettaglio quote e azioni
    Tipo di Diritto Capitale Posseduto Quota
    PRIMERANO FRANCESCO MARIA
    PRMFNC71H18M208A
    PROPRIETA' AMMONTARE 2.850.000,00 EURO 57.00 %
    PRIMERANO ANNA
    PRMNNA70L62F537L
    PROPRIETA' AMMONTARE 1.050.000,00 EURO 21.00 %
    PETRASSI PIETRO
    PTRPTR88T08H501A
    PROPRIETA' AMMONTARE 550.000,00 EURO 11.00 %
    LUCIBELLO GIUSEPPE
    LCBGPP73R24H703W
    PROPRIETA' AMMONTARE 550.000,00 EURO 11.00 %
    PARTECIPAZIONI

    ESPONENTI, CONSIGLIO DI AMMINISTRAZIONE
    PRIMERANO FRANCESCO MARIA
    CODICE FISCALE
    PRMFNC71H18M208A
    AMMINISTRATORE UNICO
  `);

  expect(parsed.ragione_sociale).toBe('INTENT S.P.A.');
  expect(parsed.piva).toBe('12326171001');
  expect(parsed.indirizzo).toBe('VIA PRENESTINA NUOVA, 301/C - 00036 PALESTRINA (RM)');
  expect(parsed.codice_ateco).toBe('62.20.10');
  expect(parsed.ateco_descrizione).toContain('ATTIVITÀ DI CONSULENZA INFORMATICA');
  expect(parsed.soci).toHaveLength(4);
  expect(parsed.soci.map(socio => socio.nome)).toEqual([
    'PRIMERANO FRANCESCO MARIA',
    'PRIMERANO ANNA',
    'PETRASSI PIETRO',
    'LUCIBELLO GIUSEPPE',
  ]);
  expect(parsed.soci.map(socio => socio.codice_fiscale)).toEqual([
    'PRMFNC71H18M208A',
    'PRMNNA70L62F537L',
    'PTRPTR88T08H501A',
    'LCBGPP73R24H703W',
  ]);
  expect(parsed.amministratori).toEqual(expect.arrayContaining([
    expect.objectContaining({
      nome: 'PRIMERANO FRANCESCO MARIA',
      carica: expect.stringMatching(/AMMINISTRATORE UNICO/i),
      codice_fiscale: 'PRMFNC71H18M208A',
    }),
  ]));
});
