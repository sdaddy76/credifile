import {
  formatInstallmentCurrency,
  sumInstallmentBalances,
  toInstallmentDraft,
  type PracticeInstallment,
} from '@/lib/practiceInstallments';

describe('practice installments', () => {
  it('maps nullable database values into editable strings', () => {
    const record: PracticeInstallment = {
      id: 'installment-1',
      practice_id: 'practice-1',
      ente: 'INPS',
      riferimento: null,
      importo_originario: 1200,
      debito_residuo: null,
      importo_rata: 100,
      periodicita: 'mensile',
      rate_totali: 12,
      rate_pagate: 3,
      prossima_scadenza: '2027-01-16',
      stato: 'attiva',
      note: null,
      ordinamento: 0,
    };

    expect(toInstallmentDraft(record)).toMatchObject({
      id: 'installment-1',
      ente: 'INPS',
      riferimento: '',
      importo_originario: '1200',
      debito_residuo: '',
      importo_rata: '100',
      rate_totali: '12',
      rate_pagate: '3',
      note: '',
    });
  });

  it('totals original and remaining amounts without treating blank values as NaN', () => {
    expect(sumInstallmentBalances([
      { importo_originario: '1000', debito_residuo: '600' },
      { importo_originario: '', debito_residuo: '200.50' },
      { importo_originario: '500', debito_residuo: '' },
    ])).toEqual({ original: 1500, residual: 800.5 });
  });

  it('formats the currency using Italian conventions', () => {
    expect(formatInstallmentCurrency(1234.5)).toBe('1234,50 €');
  });
});
