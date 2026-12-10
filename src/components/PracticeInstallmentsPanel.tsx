import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import {
  formatInstallmentCurrency,
  sumInstallmentBalances,
  toInstallmentDraft,
  type PracticeInstallment,
  type PracticeInstallmentDraft,
} from '@/lib/practiceInstallments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  AlertCircle, CalendarDays, Loader2, PlusCircle, Save, Trash2,
} from 'lucide-react';
import { toast } from 'sonner';

interface PracticeInstallmentsPanelProps {
  practiceId: string;
  canEdit: boolean;
  clientAccess?: { accessCode: string; email: string };
  onSaved?: () => void | Promise<void>;
}

const PERIODICITA: Array<[PracticeInstallmentDraft['periodicita'], string]> = [
  ['mensile', 'Mensile'],
  ['bimestrale', 'Bimestrale'],
  ['trimestrale', 'Trimestrale'],
  ['semestrale', 'Semestrale'],
  ['annuale', 'Annuale'],
  ['altra', 'Altra'],
];

const STATI: Array<[PracticeInstallmentDraft['stato'], string]> = [
  ['attiva', 'Attiva'],
  ['saldata', 'Saldata'],
  ['sospesa', 'Sospesa'],
  ['decaduta', 'Decaduta'],
];

const STATE_STYLE: Record<PracticeInstallmentDraft['stato'], string> = {
  attiva: 'border-blue-200 bg-blue-50 text-blue-700',
  saldata: 'border-green-200 bg-green-50 text-green-700',
  sospesa: 'border-amber-200 bg-amber-50 text-amber-700',
  decaduta: 'border-red-200 bg-red-50 text-red-700',
};

function toDraft(row: PracticeInstallment): PracticeInstallmentDraft {
  return toInstallmentDraft(row);
}

function errorMessage(data: { error?: string }, fallback: string) {
  return data.error || fallback;
}

export function PracticeInstallmentsPanel({
  practiceId,
  canEdit,
  clientAccess,
  onSaved,
}: PracticeInstallmentsPanelProps) {
  const [rows, setRows] = useState<PracticeInstallmentDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const clientAccessCode = clientAccess?.accessCode;
  const clientEmail = clientAccess?.email;

  const request = useCallback(async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    body?: Record<string, unknown>,
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const requestBody: Record<string, unknown> = {
      ...(body ?? {}),
      practice_id: practiceId,
    };
    if (clientAccessCode && clientEmail) {
      requestBody.access_code = clientAccessCode;
      requestBody.email_cliente = clientEmail;
      if (method === 'GET') {
        headers['X-Practice-Access-Code'] = clientAccessCode;
        headers['X-Client-Email'] = clientEmail;
      }
    } else {
      const { data } = await supabase.auth.getSession();
      if (!data.session?.access_token) throw new Error('Sessione consulente scaduta. Accedi di nuovo.');
      headers.Authorization = `Bearer ${data.session.access_token}`;
    }

    const url = new URL('/api/practice-installments', window.location.origin);
    if (method === 'GET') url.searchParams.set('practice_id', practiceId);
    const response = await fetch(url, {
      method,
      headers,
      ...(method === 'GET' ? {} : { body: JSON.stringify(requestBody) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(errorMessage(data, 'Operazione non riuscita'));
    return data as {
      installments?: PracticeInstallment[];
      installment?: PracticeInstallment;
      success?: boolean;
      error?: string;
    };
  }, [clientAccessCode, clientEmail, practiceId]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await request('GET');
      setRows((result.installments ?? []).map(toDraft));
    } catch (error) {
      setLoadError(String(error));
      toast.error('Impossibile caricare le rateizzazioni: ' + String(error));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateRow = (index: number, field: keyof PracticeInstallmentDraft, value: string) => {
    setRows(previous => previous.map((row, rowIndex) => (
      rowIndex === index ? { ...row, [field]: value, _dirty: true } : row
    )));
  };

  const addRow = () => setRows(previous => [...previous, {
    ente: '',
    riferimento: '',
    importo_originario: '',
    debito_residuo: '',
    importo_rata: '',
    periodicita: 'mensile',
    rate_totali: '',
    rate_pagate: '',
    prossima_scadenza: '',
    stato: 'attiva',
    note: '',
    ordinamento: previous.length,
    _new: true,
    _dirty: true,
  }]);

  const removeRow = async (index: number) => {
    const row = rows[index];
    if (row.id && !confirm(`Eliminare la rateizzazione verso ${row.ente || 'questo ente'}?`)) return;
    try {
      if (row.id) await request('DELETE', { id: row.id });
      setRows(previous => previous.filter((_, rowIndex) => rowIndex !== index));
      toast.success('Rateizzazione eliminata');
    } catch (error) {
      toast.error('Errore eliminazione: ' + String(error));
    }
  };

  const saveRows = async () => {
    if (rows.some(row => row._dirty && !row.ente.trim())) {
      toast.error('Indica l’ente per ogni rateizzazione da salvare');
      return;
    }
    setSaving(true);
    try {
      let savedAtLeastOne = false;
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        if (!row._dirty) continue;
        const installment = {
          ente: row.ente,
          riferimento: row.riferimento || null,
          importo_originario: row.importo_originario || null,
          debito_residuo: row.debito_residuo || null,
          importo_rata: row.importo_rata || null,
          periodicita: row.periodicita,
          rate_totali: row.rate_totali || null,
          rate_pagate: row.rate_pagate || null,
          prossima_scadenza: row.prossima_scadenza || null,
          stato: row.stato,
          note: row.note || null,
          ordinamento: index,
        };
        const response = row.id
          ? await request('PATCH', { id: row.id, installment })
          : await request('POST', { installment });
        const saved = response.installment;
        setRows(previous => previous.map((current, rowIndex) => rowIndex === index && saved
          ? { ...toDraft(saved), _dirty: false }
          : rowIndex === index
            ? { ...current, _dirty: false, _new: false }
            : current));
        savedAtLeastOne = true;
      }
      await load();
      await onSaved?.();
      toast.success(savedAtLeastOne
        ? 'Rateizzazioni salvate'
        : 'Situazione rateizzazioni confermata');
    } catch (error) {
      toast.error('Errore salvataggio rateizzazioni: ' + String(error));
    } finally {
      setSaving(false);
    }
  };

  const totals = sumInstallmentBalances(rows);
  const activeRows = rows.filter(row => row.stato === 'attiva');

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Caricamento rateizzazioni…
      </div>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-9 text-center">
          <AlertCircle className="h-5 w-5 text-amber-600" />
          <p className="max-w-xl text-sm text-muted-foreground">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Riprova
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">Rateizzazioni in corso</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Inserisci debiti rateizzati verso INPS, Agenzia delle Entrate-Riscossione, INAIL,
            enti locali o altri creditori pubblici/privati.
          </p>
        </div>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={addRow}>
            <PlusCircle className="mr-1.5 h-4 w-4" /> Aggiungi rateizzazione
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-9 text-center">
            <AlertCircle className="h-5 w-5 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Nessuna rateizzazione registrata{canEdit ? '. Aggiungine una oppure conferma che non ce ne sono.' : '.'}
            </p>
            {canEdit && (
              <Button size="sm" variant="outline" onClick={addRow}>
                <PlusCircle className="mr-1.5 h-4 w-4" /> Aggiungi la prima
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {rows.map((row, index) => (
            <Card key={row.id ?? `nuova-${index}`} className={row._dirty ? 'border-amber-300 bg-amber-50/20' : ''}>
              <CardContent className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Rateizzazione {index + 1}
                    </span>
                    <Badge variant="outline" className={STATE_STYLE[row.stato]}>
                      {STATI.find(([value]) => value === row.stato)?.[1] ?? row.stato}
                    </Badge>
                  </div>
                  {canEdit && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 text-destructive"
                      aria-label={`Elimina rateizzazione ${index + 1}`}
                      onClick={() => void removeRow(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="text-xs font-medium text-muted-foreground">
                    Ente / creditore *
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" list={`enti-rateizzazione-${index}`} placeholder="es. INPS"
                          value={row.ente} onChange={event => updateRow(index, 'ente', event.target.value)} />
                      : <p className="mt-1 text-sm font-semibold text-foreground">{row.ente || '—'}</p>}
                    <datalist id={`enti-rateizzazione-${index}`}>
                      <option value="INPS" />
                      <option value="Agenzia delle Entrate-Riscossione" />
                      <option value="INAIL" />
                      <option value="Comune" />
                      <option value="Altro" />
                    </datalist>
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Riferimento / numero piano
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" placeholder="Cartella, avviso, piano…"
                          value={row.riferimento} onChange={event => updateRow(index, 'riferimento', event.target.value)} />
                      : <p className="mt-1 text-sm text-foreground">{row.riferimento || '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Importo originario (€)
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" type="number" min="0" step="0.01"
                          value={row.importo_originario} onChange={event => updateRow(index, 'importo_originario', event.target.value)} />
                      : <p className="mt-1 text-sm text-foreground">{row.importo_originario ? formatInstallmentCurrency(Number(row.importo_originario)) : '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Debito residuo (€)
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" type="number" min="0" step="0.01"
                          value={row.debito_residuo} onChange={event => updateRow(index, 'debito_residuo', event.target.value)} />
                      : <p className="mt-1 text-sm font-medium text-foreground">{row.debito_residuo ? formatInstallmentCurrency(Number(row.debito_residuo)) : '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Importo rata (€)
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" type="number" min="0" step="0.01"
                          value={row.importo_rata} onChange={event => updateRow(index, 'importo_rata', event.target.value)} />
                      : <p className="mt-1 text-sm text-foreground">{row.importo_rata ? formatInstallmentCurrency(Number(row.importo_rata)) : '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Periodicità
                    {canEdit
                      ? <select className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                          value={row.periodicita} onChange={event => updateRow(index, 'periodicita', event.target.value)}>
                          {PERIODICITA.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      : <p className="mt-1 text-sm text-foreground">{PERIODICITA.find(([value]) => value === row.periodicita)?.[1] ?? '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Numero rate pagate / totali
                    <div className="mt-1 flex items-center gap-2">
                      {canEdit ? (
                        <>
                          <Input aria-label="Rate pagate" type="number" min="0" step="1" className="h-9 text-sm"
                            value={row.rate_pagate} onChange={event => updateRow(index, 'rate_pagate', event.target.value)} />
                          <span>/</span>
                          <Input aria-label="Rate totali" type="number" min="0" step="1" className="h-9 text-sm"
                            value={row.rate_totali} onChange={event => updateRow(index, 'rate_totali', event.target.value)} />
                        </>
                      ) : <p className="text-sm text-foreground">{row.rate_pagate || '—'} / {row.rate_totali || '—'}</p>}
                    </div>
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Prossima scadenza
                    {canEdit
                      ? <Input className="mt-1 h-9 text-sm" type="date"
                          value={row.prossima_scadenza} onChange={event => updateRow(index, 'prossima_scadenza', event.target.value)} />
                      : <p className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                          <CalendarDays className="h-3.5 w-3.5" />{row.prossima_scadenza || '—'}
                        </p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Stato
                    {canEdit
                      ? <select className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                          value={row.stato} onChange={event => updateRow(index, 'stato', event.target.value)}>
                          {STATI.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      : <p className="mt-1 text-sm text-foreground">{STATI.find(([value]) => value === row.stato)?.[1] ?? '—'}</p>}
                  </label>
                  <label className="text-xs font-medium text-muted-foreground sm:col-span-2 lg:col-span-3">
                    Note
                    {canEdit
                      ? <Textarea className="mt-1 min-h-16 text-sm" placeholder="Annotazioni facoltative"
                          value={row.note} onChange={event => updateRow(index, 'note', event.target.value)} />
                      : <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">{row.note || '—'}</p>}
                  </label>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-3">
        <div><span className="text-xs text-muted-foreground">Rate attive</span><p className="font-semibold">{activeRows.length}</p></div>
        <div><span className="text-xs text-muted-foreground">Totale importi originari</span><p className="font-semibold">{formatInstallmentCurrency(totals.original)}</p></div>
        <div><span className="text-xs text-muted-foreground">Debito residuo complessivo</span><p className="font-semibold">{formatInstallmentCurrency(totals.residual)}</p></div>
      </div>

      {canEdit && (
        <Button className="w-full gap-2" disabled={saving} onClick={() => void saveRows()}>
          {saving
            ? <><Loader2 className="h-4 w-4 animate-spin" /> Salvataggio…</>
            : <><Save className="h-4 w-4" /> {rows.some(row => row._dirty) ? 'Salva rateizzazioni' : 'Conferma situazione rateizzazioni'}</>}
        </Button>
      )}
    </div>
  );
}
