export interface PracticeInstallment {
  id: string;
  practice_id: string;
  ente: string;
  riferimento: string | null;
  importo_originario: number | null;
  debito_residuo: number | null;
  importo_rata: number | null;
  periodicita: 'mensile' | 'bimestrale' | 'trimestrale' | 'semestrale' | 'annuale' | 'altra';
  rate_totali: number | null;
  rate_pagate: number | null;
  prossima_scadenza: string | null;
  stato: 'attiva' | 'saldata' | 'sospesa' | 'decaduta';
  note: string | null;
  ordinamento: number;
  created_at?: string;
  updated_at?: string;
}

export interface PracticeInstallmentDraft {
  id?: string;
  ente: string;
  riferimento: string;
  importo_originario: string;
  debito_residuo: string;
  importo_rata: string;
  periodicita: PracticeInstallment['periodicita'];
  rate_totali: string;
  rate_pagate: string;
  prossima_scadenza: string;
  stato: PracticeInstallment['stato'];
  note: string;
  ordinamento: number;
  _new?: boolean;
  _dirty?: boolean;
}

export function toInstallmentDraft(row: PracticeInstallment): PracticeInstallmentDraft {
  return {
    id: row.id,
    ente: row.ente ?? '',
    riferimento: row.riferimento ?? '',
    importo_originario: row.importo_originario?.toString() ?? '',
    debito_residuo: row.debito_residuo?.toString() ?? '',
    importo_rata: row.importo_rata?.toString() ?? '',
    periodicita: row.periodicita ?? 'mensile',
    rate_totali: row.rate_totali?.toString() ?? '',
    rate_pagate: row.rate_pagate?.toString() ?? '',
    prossima_scadenza: row.prossima_scadenza ?? '',
    stato: row.stato ?? 'attiva',
    note: row.note ?? '',
    ordinamento: row.ordinamento ?? 0,
  };
}

export function sumInstallmentBalances(rows: Array<Pick<PracticeInstallmentDraft, 'debito_residuo' | 'importo_originario'>>) {
  return rows.reduce((totals, row) => ({
    original: totals.original + (Number(row.importo_originario) || 0),
    residual: totals.residual + (Number(row.debito_residuo) || 0),
  }), { original: 0, residual: 0 });
}

export function formatInstallmentCurrency(value: number): string {
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
  }).format(value);
}
