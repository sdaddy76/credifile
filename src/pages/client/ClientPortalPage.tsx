import { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { uploadPracticeFile } from '@/lib/uploadFile';
import { DOCUMENT_FILE_ACCEPT } from '@/lib/documentFormats';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  FileText, Upload, CheckCircle2, Clock, AlertCircle,
  LogOut, PlusCircle, Trash2, Save, FileDown, Loader2,
  Check, MessageSquare, Building2, ShieldCheck, LockKeyhole, Phone,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatRomeDate, formatRomeDateTime } from '@/lib/dateTime';
import {
  STATUS_LABELS, STATUS_COLORS,
  type Practice, type PracticeDocument, type PracticeStatusLog,
  type PracticeIntegrationRequest,
} from '@/lib/types';
import { buildPracticeTimeline, normalizePrimaryStatus } from '@/lib/practiceTimeline';
import { generateClientSummaryPdf } from '@/lib/generateClientSummaryPdf';
import {
  buildStructuredContactsResponse,
  emptyStructuredSubject as emptySubject,
  getStructuredSubjects as getContactSubjects,
  isStructuredSubjectComplete,
  type StructuredContactRole as ContactRole,
  type StructuredSubject as FinPromoterSubject,
  type StructuredSubjectType,
} from '@/lib/structuredContacts';
import {
  buildBusinessRelationshipsResponse,
  emptyBusinessRelationshipRow,
  getBusinessRelationshipKind,
  hasBusinessRelationshipValue,
  isBusinessRelationshipComplete,
  readBusinessRelationships,
  type BusinessRelationshipKind,
  type BusinessRelationshipRow,
} from '@/lib/businessRelationships';
import { AnalisiCostiBancari } from '@/components/AnalisiCostiBancari';
import { PracticeInstallmentsPanel } from '@/components/PracticeInstallmentsPanel';

interface ClientSession {
  practiceId: string;
  codice: string;
  email: string;
}

interface AgentDocumentNotificationParams {
  practiceId: string;
  session: ClientSession;
  practiceDocumentId?: string;
  uploadedFileId?: string;
}

interface BankSearchRequest {
  id: string;
  practice_id: string;
  numero_pratica?: string | null;
  ragione_sociale: string;
  email_referente?: string | null;
  stato: 'nuova' | 'assegnata' | 'lavorazione' | 'chiusa' | 'annullata' | string;
  agente_id?: string | null;
  created_at: string;
  updated_at?: string;
  disclaimer_pagamento_accettato_at?: string | null;
  agente?: {
    id: string;
    nome?: string | null;
    nome_cognome?: string | null;
    email?: string | null;
  } | null;
}

const notifyAgentDocumentUpload = async ({
  practiceId,
  session,
  practiceDocumentId,
  uploadedFileId,
}: AgentDocumentNotificationParams) => {
  const { data, error } = await supabase.functions.invoke('notify-agent-document-upload', {
    body: {
      practice_id: practiceId,
      practice_document_id: practiceDocumentId,
      uploaded_file_id: uploadedFileId,
      access_code: session.codice,
      client_email: session.email,
    },
  });

  if (error || data?.success === false) {
    console.error(
      'Notifica caricamento documentale non inviata:',
      error?.message ?? data?.error ?? data?.errors ?? 'errore sconosciuto'
    );
  }
};

const PRIVACY_CONSENT_VERSION = '2026-09-03-v1';
const PRIVACY_CONSENT_TEXT = `Dichiaro di aver preso visione dell'informativa privacy relativa alla pratica e, in qualità di interessato e/o legale rappresentante della società, autorizzo il consulente o intermediario incaricato a raccogliere, trattare e trasmettere alle banche e agli intermediari finanziari coinvolti nella valutazione della pratica i documenti e le informazioni personali, societarie, economiche e finanziarie da me caricati, esclusivamente per l'istruttoria, la valutazione e l'eventuale perfezionamento della richiesta di finanziamento. Dichiaro inoltre di essere autorizzato a comunicare eventuali dati di terzi contenuti nei documenti. Sono informato che l'autorizzazione può essere revocata per i trattamenti basati sul consenso, senza pregiudicare la liceità dei trattamenti già effettuati, contattando il consulente che gestisce la pratica.`;
const PAYMENT_DISCLAIMER_VERSION = '2026-09-05-v1';
const PAYMENT_DISCLAIMER_TEXT = `Il servizio di analisi e ricerca di soluzioni finanziarie è a pagamento. Qualora, a seguito dell’analisi, venga richiesta assistenza per l’ottenimento di un finanziamento, l’eventuale attività di mediazione creditizia costituirà un servizio ulteriore e separato, svolto esclusivamente previa stipula di un apposito contratto di mediazione. Il relativo compenso potrà essere regolato secondo il modello success fee e sarà subordinato al buon esito dell’operazione, secondo le condizioni contrattuali sottoscritte.`;

const isFinancingRequestDocument = (doc: PracticeDocument) => {
  const normalizedName = doc.nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('it-IT');

  return normalizedName.includes('finanziament')
    && (
      normalizedName.includes('essere')
      || normalizedName.includes('attiv')
      || normalizedName.includes('situazione')
    );
};

const isBankSituationRequestDocument = (doc: PracticeDocument) => {
  const normalizedName = doc.nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('it-IT');

  return normalizedName.includes('situazione')
    && normalizedName.includes('banc');
};

const isInstallmentRequestDocument = (doc: PracticeDocument) => {
  const normalizedName = doc.nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('it-IT');
  return normalizedName.includes('rateizzazion');
};

export default function ClientPortalPage() {
  const { practiceId } = useParams<{ practiceId: string }>();
  const navigate = useNavigate();

  const [session, setSession] = useState<ClientSession | null>(null);
  const [practice, setPractice] = useState<Practice | null>(null);
  const [documents, setDocuments] = useState<PracticeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploadingDoc, setUploadingDoc] = useState<string | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [privacyConsentRecordId, setPrivacyConsentRecordId] = useState<string | null>(null);
  const [privacyConsentAcceptedAt, setPrivacyConsentAcceptedAt] = useState<string | null>(null);
  const [privacyConsentChecked, setPrivacyConsentChecked] = useState(false);
  const [savingPrivacyConsent, setSavingPrivacyConsent] = useState(false);

  // ── Storico stati pratica ────────────────────────────────────────────────
  const [statusLogs, setStatusLogs] = useState<PracticeStatusLog[]>([]);
  const [integrationRequests, setIntegrationRequests] = useState<PracticeIntegrationRequest[]>([]);
  interface ClientPracticeBank {
    id: string;
    bank_id: string;
    status: string;
    banks?: { nome?: string | null } | null;
  }
  const [practiceBanks, setPracticeBanks] = useState<ClientPracticeBank[]>([]);

  // ── Upload autonomo (free-form, non legato a un practice_document) ────────
  const [uploadingFreeDoc, setUploadingFreeDoc] = useState(false);
  const freeUploadRef = useRef<HTMLInputElement | null>(null);

  // ── Moduli banca ─────────────────────────────────────────────────────────
  interface BankModulo { id: string; bank_id: string; nome: string; descrizione: string | null; file_path: string }
  interface CompilatoRecord { id: string; modulo_id: string; file_path: string; uploaded_at: string }
  const [bankModuli,   setBankModuli]   = useState<BankModulo[]>([]);
  const [compilati,    setCompilati]    = useState<CompilatoRecord[]>([]);
  const [uploadingMod, setUploadingMod] = useState<string | null>(null);

  // ── Finanziamenti in essere ──
  interface Financing {
    id?: string;
    tipologia: string;
    banca_finanziaria: string;
    importo_iniziale: string;
    rata: string;
    durata_mesi: string;
    debito_residuo: string;
    note: string;
    _dirty?: boolean;
    _new?: boolean;
  }
  const [financing, setFinancing] = useState<Financing[]>([]);
  const [savingFin, setSavingFin] = useState(false);

  // ── Domande dell'agente ──────────────────────────────────────────────────
  interface ClientQuestion {
    id: string;
    integration_request_id?: string | null;
    domanda: string;
    risposta: string | null;
    stato: 'richiesta' | 'risposta';
    answered_at: string | null;
  }
  const [clientQuestions, setClientQuestions] = useState<ClientQuestion[]>([]);
  const [savingQuestionId, setSavingQuestionId] = useState<string | null>(null);

  // ── Situazione banche ────────────────────────────────────────────────────
  interface ClientBankPosition {
    id?: string;
    banca: string;
    tipo_rapporto: string;
    accordato: string;
    utilizzato: string;
    saldo: string;
    note: string;
    _dirty?: boolean;
    _new?: boolean;
  }
  const [clientBanks, setClientBanks] = useState<ClientBankPosition[]>([]);
  const [savingClientBanks, setSavingClientBanks] = useState(false);

  // ── Percorso Report autonomo impresa ────────────────────────────────────
  const [bankSearchRequest, setBankSearchRequest] = useState<BankSearchRequest | null>(null);
  const [loadingBankSearch, setLoadingBankSearch] = useState(false);
  const [submittingBankSearch, setSubmittingBankSearch] = useState(false);
  const [bankSearchDisclaimerChecked, setBankSearchDisclaimerChecked] = useState(false);

  const BANK_RELATIONSHIP_TYPES = [
    'Conto corrente',
    'Fido / apertura di credito',
    'Anticipo fatture / SBF',
    'Mutuo',
    'Leasing',
    'Prestito',
    'Carta di credito',
    'Altro',
  ];

  const TIPOLOGIE = [
    'Mutuo ipotecario', 'Prestito personale', 'Cessione del quinto',
    'Leasing auto', 'Leasing strumentale', 'Apertura di credito',
    'Fido bancario', 'Carta di credito revolving', 'Altro',
  ];

  const loadFinancing = useCallback(async () => {
    if (!practiceId) return;
    const { data } = await supabase
      .from('client_financing')
      .select('*')
      .eq('practice_id', practiceId)
      .order('ordinamento');
    setFinancing((data ?? []).map(r => ({
      id: r.id,
      tipologia: r.tipologia ?? '',
      banca_finanziaria: r.banca_finanziaria ?? '',
      importo_iniziale: r.importo_iniziale?.toString() ?? '',
      rata: r.rata?.toString() ?? '',
      durata_mesi: r.durata_mesi?.toString() ?? '',
      debito_residuo: r.debito_residuo?.toString() ?? '',
      note: r.note ?? '',
    })));
  }, [practiceId]);

  const updateQuestionAnswer = (questionId: string, value: string) => {
    setClientQuestions(prev => prev.map(question => (
      question.id === questionId ? { ...question, risposta: value } : question
    )));
  };

  const saveQuestionAnswer = async (question: ClientQuestion) => {
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    const answer = question.risposta?.trim() ?? '';
    if (!answer) {
      toast.error('Inserisci una risposta prima di salvare');
      return;
    }
    setSavingQuestionId(question.id);
    try {
      const { error } = await supabase
        .from('practice_client_questions')
        .update({
          risposta: answer,
          stato: 'risposta',
          answered_at: new Date().toISOString(),
        })
        .eq('id', question.id)
        .eq('practice_id', practiceId);
      if (error) throw error;
      setClientQuestions(prev => prev.map(item => (
        item.id === question.id ? { ...item, risposta: answer, stato: 'risposta' } : item
      )));
      toast.success('Risposta salvata');
    } catch (error) {
      toast.error('Errore salvataggio risposta: ' + String(error));
    } finally {
      setSavingQuestionId(null);
    }
  };

  const updateTextRequirement = (documentId: string, value: string) => {
    setDocuments(prev => prev.map(document => (
      document.id === documentId
        ? { ...document, client_response: { ...(document.client_response ?? {}), text: value } }
        : document
    )));
  };

  const updateBusinessRelationshipRow = (
    documentId: string,
    rowIndex: number,
    field: keyof BusinessRelationshipRow,
    value: string,
  ) => {
    setDocuments(prev => prev.map(document => {
      if (document.id !== documentId) return document;
      const rows = readBusinessRelationships(document.client_response);
      rows[rowIndex] = { ...rows[rowIndex], [field]: value };
      if (rowIndex === rows.length - 1 && hasBusinessRelationshipValue(rows[rowIndex])) {
        rows.push(emptyBusinessRelationshipRow());
      }
      return {
        ...document,
        client_response: { ...(document.client_response ?? {}), rows } as unknown as Record<string, unknown>,
      };
    }));
  };

  const removeBusinessRelationshipRow = (documentId: string, rowIndex: number) => {
    setDocuments(prev => prev.map(document => {
      if (document.id !== documentId) return document;
      const rows = readBusinessRelationships(document.client_response)
        .filter((_, index) => index !== rowIndex);
      return {
        ...document,
        client_response: {
          ...(document.client_response ?? {}),
          rows: rows.length > 0 ? rows : [emptyBusinessRelationshipRow()],
        } as unknown as Record<string, unknown>,
      };
    }));
  };

  const updateContactSubject = (
    documentId: string,
    subjectIndex: number,
    patch: Partial<FinPromoterSubject>,
  ) => {
    setDocuments(prev => prev.map(document => {
      if (document.id !== documentId) return document;
      const subjects = getContactSubjects(document.client_response);
      subjects[subjectIndex] = { ...subjects[subjectIndex], ...patch };
      return {
        ...document,
        client_response: { ...(document.client_response ?? {}), subjects } as unknown as Record<string, unknown>,
      };
    }));
  };

  const addContactSubject = (documentId: string) => {
    setDocuments(prev => prev.map(document => {
      if (document.id !== documentId) return document;
      const subjects = getContactSubjects(document.client_response);
      return {
        ...document,
        client_response: {
          ...(document.client_response ?? {}),
          subjects: [...subjects, emptySubject(['beneficial_owner'])],
        } as unknown as Record<string, unknown>,
      };
    }));
  };

  const removeContactSubject = (documentId: string, subjectIndex: number) => {
    setDocuments(prev => prev.map(document => {
      if (document.id !== documentId) return document;
      const subjects = getContactSubjects(document.client_response).filter((_, index) => index !== subjectIndex);
      return {
        ...document,
        client_response: {
          ...(document.client_response ?? {}),
          subjects: subjects.length > 0 ? subjects : [emptySubject()],
        } as unknown as Record<string, unknown>,
      };
    }));
  };

  const saveStructuredRequirement = async (document: PracticeDocument) => {
    if (!practiceId || !session) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }

    const relationshipKind = getBusinessRelationshipKind(
      document.input_type,
      document.client_response,
    );
    let response: Record<string, unknown>;
    if (document.input_type === 'text') {
      const text = String(document.client_response?.text ?? '').trim();
      if (!text) {
        toast.error('Inserisci la relazione sullo scopo e sulla natura dell’operazione');
        return;
      }
      response = { text };
    } else if (relationshipKind) {
      const rows = readBusinessRelationships(document.client_response)
        .filter(hasBusinessRelationshipValue);
      if (rows.length === 0) {
        toast.error('Inserisci almeno un cliente o fornitore');
        return;
      }
      if (rows.some(row => !isBusinessRelationshipComplete(row))) {
        toast.error('Completa tutte le colonne e usa percentuali tra 0 e 100');
        return;
      }
      response = buildBusinessRelationshipsResponse(
        rows,
        relationshipKind,
      ) as unknown as Record<string, unknown>;
    } else {
      const subjects = getContactSubjects(document.client_response).filter(subject => subject.roles.length > 0);
      if (subjects.length === 0) {
        toast.error('Aggiungi almeno un soggetto e assegna un ruolo');
        return;
      }
      const hasIncompleteContact = subjects.some(subject => !isStructuredSubjectComplete(subject));
      if (hasIncompleteContact) {
        toast.error('Completa tutti i dati richiesti per i soggetti aggiunti');
        return;
      }
      response = buildStructuredContactsResponse(subjects) as unknown as Record<string, unknown>;
    }

    setUploadingDoc(document.id);
    const savedAt = new Date().toISOString();
    try {
      const { error } = await supabase
        .from('practice_documents')
        .update({
          client_response: response,
          response_updated_at: savedAt,
          status: 'caricato',
          uploaded_at: savedAt,
          note_rifiuto: null,
        })
        .eq('id', document.id)
        .eq('practice_id', practiceId);
      if (error) throw error;

      setDocuments(prev => prev.map(item => (
        item.id === document.id
          ? {
              ...item,
              client_response: response,
              response_updated_at: savedAt,
              status: 'caricato',
              uploaded_at: savedAt,
              note_rifiuto: undefined,
            }
          : item
      )));
      await notifyAgentDocumentUpload({
        practiceId,
        session,
        practiceDocumentId: document.id,
      });
      toast.success(
        document.input_type === 'text'
          ? 'Relazione salvata'
          : relationshipKind === 'customers'
            ? 'Clienti principali salvati'
            : relationshipKind === 'suppliers'
              ? 'Fornitori principali salvati'
              : 'Contatti salvati'
      );
    } catch (error) {
      toast.error('Errore salvataggio: ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      setUploadingDoc(null);
    }
  };

  const updateClientBank = (index: number, field: keyof ClientBankPosition, value: string) => {
    setClientBanks(prev => prev.map((row, rowIndex) => (
      rowIndex === index ? { ...row, [field]: value, _dirty: true } : row
    )));
  };

  const addClientBank = () => {
    setClientBanks(prev => [...prev, {
      banca: '',
      tipo_rapporto: '',
      accordato: '',
      utilizzato: '',
      saldo: '',
      note: '',
      _new: true,
      _dirty: true,
    }]);
  };

  const removeClientBank = async (index: number) => {
    const row = clientBanks[index];
    try {
      if (row.id) {
        const { error } = await supabase
          .from('practice_client_banks')
          .delete()
          .eq('id', row.id)
          .eq('practice_id', practiceId);
        if (error) throw error;
      }
      setClientBanks(prev => prev.filter((_, rowIndex) => rowIndex !== index));
      toast.success('Rapporto bancario eliminato');
    } catch (error) {
      toast.error('Errore eliminazione: ' + String(error));
    }
  };

  const saveClientBankSituation = async () => {
    if (!practiceId) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    const incompleteRow = clientBanks.find(row => !row.banca.trim());
    if (incompleteRow) {
      toast.error('Indica il nome della banca in ogni riga');
      return;
    }

    setSavingClientBanks(true);
    try {
      for (let index = 0; index < clientBanks.length; index++) {
        const row = clientBanks[index];
        if (!row._dirty) continue;
        const payload = {
          practice_id: practiceId,
          banca: row.banca.trim(),
          tipo_rapporto: row.tipo_rapporto || null,
          accordato: row.accordato ? parseFloat(row.accordato) : null,
          utilizzato: row.utilizzato ? parseFloat(row.utilizzato) : null,
          saldo: row.saldo ? parseFloat(row.saldo) : null,
          note: row.note.trim() || null,
          ordinamento: index,
        };
        if (row.id) {
          const { error } = await supabase
            .from('practice_client_banks')
            .update(payload)
            .eq('id', row.id)
            .eq('practice_id', practiceId);
          if (error) throw error;
        } else {
          const { error } = await supabase.from('practice_client_banks').insert(payload);
          if (error) throw error;
        }
      }

      const pendingBankDocumentIds = documents
        .filter(isBankSituationRequestDocument)
        .filter(doc => doc.status === 'richiesto' || doc.status === 'rifiutato')
        .map(doc => doc.id);

      if (pendingBankDocumentIds.length > 0) {
        const { error } = await supabase
          .from('practice_documents')
          .update({
            status: 'caricato',
            uploaded_at: new Date().toISOString(),
            note_rifiuto: null,
          })
          .in('id', pendingBankDocumentIds);
        if (error) throw error;

        if (session) {
          await notifyAgentDocumentUpload({ practiceId, session });
        }
      }

      await load();
      toast.success(
        clientBanks.length > 0
          ? 'Situazione banche salvata'
          : 'Assenza di rapporti bancari confermata'
      );
    } catch (error) {
      toast.error('Errore salvataggio situazione banche: ' + String(error));
    } finally {
      setSavingClientBanks(false);
    }
  };

  const updateFinRow = (idx: number, field: keyof Financing, val: string) => {
    setFinancing(prev => prev.map((r, i) => i === idx ? { ...r, [field]: val, _dirty: true } : r));
  };

  const addFinRow = () => {
    setFinancing(prev => [...prev, {
      tipologia: '', banca_finanziaria: '', importo_iniziale: '', rata: '', durata_mesi: '', debito_residuo: '', note: '', _new: true, _dirty: true,
    }]);
  };

  const removeFinRow = async (idx: number) => {
    const row = financing[idx];
    if (row.id) {
      await supabase.from('client_financing').delete().eq('id', row.id);
    }
    setFinancing(prev => prev.filter((_, i) => i !== idx));
    toast.success('Riga eliminata');
  };

  const saveFinancing = async () => {
    if (!practiceId) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    setSavingFin(true);
    try {
      for (let i = 0; i < financing.length; i++) {
        const r = financing[i];
        if (!r._dirty) continue;
        const payload = {
          practice_id: practiceId,
          tipologia: r.tipologia,
          banca_finanziaria: r.banca_finanziaria || null,
          importo_iniziale: r.importo_iniziale ? parseFloat(r.importo_iniziale) : null,
          rata: r.rata ? parseFloat(r.rata) : null,
          durata_mesi: r.durata_mesi ? parseInt(r.durata_mesi) : null,
          debito_residuo: r.debito_residuo ? parseFloat(r.debito_residuo) : null,
          note: r.note || null,
          ordinamento: i,
        };
        if (r.id) {
          const { error } = await supabase.from('client_financing').update(payload).eq('id', r.id);
          if (error) throw error;
        } else {
          const { data, error } = await supabase.from('client_financing').insert(payload).select('id').single();
          if (error) throw error;
          if (data?.id) {
            setFinancing(prev => prev.map((row, idx) => idx === i ? { ...row, id: data.id, _new: false, _dirty: false } : row));
          }
        }
      }

      const pendingFinancingDocumentIds = documents
        .filter(isFinancingRequestDocument)
        .filter(doc => doc.status === 'richiesto' || doc.status === 'rifiutato')
        .map(doc => doc.id);

      if (pendingFinancingDocumentIds.length > 0) {
        const { error } = await supabase
          .from('practice_documents')
          .update({
            status: 'caricato',
            uploaded_at: new Date().toISOString(),
            note_rifiuto: null,
          })
          .in('id', pendingFinancingDocumentIds);
        if (error) throw error;

        if (session) {
          await notifyAgentDocumentUpload({ practiceId, session });
        }
      }

      setFinancing(prev => prev.map(r => ({ ...r, _dirty: false, _new: false })));
      await load();
      toast.success(
        financing.length > 0
          ? 'Finanziamenti salvati!'
          : 'Assenza di finanziamenti confermata!'
      );
    } catch (e) { toast.error('Errore salvataggio: ' + String(e)); }
    setSavingFin(false);
  };

  // Verifica sessione
  useEffect(() => {
    const raw = sessionStorage.getItem('docflow_client');
    if (!raw) { navigate('/accesso'); return; }
    const s: ClientSession = JSON.parse(raw);
    if (s.practiceId !== practiceId) { navigate('/accesso'); return; }
    setSession(s);
  }, [practiceId, navigate]);

  const loadBankSearchRequest = useCallback(async () => {
    if (!practiceId || !session) return;
    setLoadingBankSearch(true);
    try {
      const params = new URLSearchParams({
        practice_id: practiceId,
        access_code: session.codice,
        email_cliente: session.email,
      });
      const response = await fetch(`/api/richiesta-ricerca-banca?${params.toString()}`);
      const json = await response.json();
      if (response.ok && json.success) {
        setBankSearchRequest((json.request ?? null) as BankSearchRequest | null);
      }
    } catch (error) {
      console.error('Impossibile caricare lo stato della ricerca banca:', error);
    } finally {
      setLoadingBankSearch(false);
    }
  }, [practiceId, session]);

  const submitBankSearchRequest = async () => {
    if (!practiceId || !session) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    if (!bankSearchDisclaimerChecked) {
      toast.error('Prendi visione del disclaimer del servizio a pagamento');
      return;
    }

    setSubmittingBankSearch(true);
    try {
      const response = await fetch('/api/richiesta-ricerca-banca', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          practice_id: practiceId,
          access_code: session.codice,
          email_cliente: session.email,
          disclaimer_pagamento_accettato: true,
          disclaimer_pagamento_version: PAYMENT_DISCLAIMER_VERSION,
          disclaimer_pagamento_text: PAYMENT_DISCLAIMER_TEXT,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error ?? 'Errore invio richiesta');
      }
      setBankSearchRequest((json.request ?? null) as BankSearchRequest | null);
      setBankSearchDisclaimerChecked(false);
      toast.success(json.already_exists
        ? 'La richiesta di ricerca banca è già stata presa in carico'
        : 'Richiesta di ricerca banca inviata al Super Admin');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Errore invio richiesta');
    } finally {
      setSubmittingBankSearch(false);
    }
  };

  const load = useCallback(async () => {
    if (!practiceId || !session) return;
    const [p, docs, pbRes, logsRes, questionsRes, clientBanksRes, accessRes, integrationsRes] = await Promise.all([
      supabase.from('practices').select('*, clients(*), banks(nome)').eq('id', practiceId).single(),
      supabase.from('practice_documents').select('*, uploaded_files(*)').eq('practice_id', practiceId).order('tipo').order('created_at'),
      supabase.from('practice_banks').select('id,bank_id,status,banks(nome)').eq('practice_id', practiceId).order('created_at'),
      supabase.from('practice_status_log').select('*').eq('practice_id', practiceId).order('created_at', { ascending: true }),
      supabase.from('practice_client_questions').select('*').eq('practice_id', practiceId).order('created_at'),
      supabase.from('practice_client_banks').select('*').eq('practice_id', practiceId).order('ordinamento'),
      supabase
        .from('practice_access_codes')
        .select('id, privacy_consent_accepted_at, privacy_consent_version')
        .eq('practice_id', practiceId)
        .eq('codice', session.codice)
        .eq('email_cliente', session.email)
        .maybeSingle(),
      supabase
        .from('practice_integration_requests')
        .select('*')
        .eq('practice_id', practiceId)
        .order('requested_at'),
    ]);
    setPractice(p.data as Practice);
    setDocuments((docs.data ?? []) as PracticeDocument[]);
    setStatusLogs((logsRes.data ?? []) as PracticeStatusLog[]);
    setClientQuestions((questionsRes.data ?? []) as ClientQuestion[]);
    setIntegrationRequests((integrationsRes.data ?? []) as PracticeIntegrationRequest[]);
    setPracticeBanks((pbRes.data ?? []) as ClientPracticeBank[]);
    setClientBanks((clientBanksRes.data ?? []).map(row => ({
      id: row.id,
      banca: row.banca ?? '',
      tipo_rapporto: row.tipo_rapporto ?? '',
      accordato: row.accordato != null ? String(row.accordato) : '',
      utilizzato: row.utilizzato != null ? String(row.utilizzato) : '',
      saldo: row.saldo != null ? String(row.saldo) : '',
      note: row.note ?? '',
      _dirty: false,
      _new: false,
    })));
    setPrivacyConsentRecordId(accessRes.data?.id ?? null);
    setPrivacyConsentAcceptedAt(
      accessRes.data?.privacy_consent_version === PRIVACY_CONSENT_VERSION
        ? accessRes.data?.privacy_consent_accepted_at ?? null
        : null
    );
    const bankIds = (pbRes.data ?? []).map((r: { bank_id: string }) => r.bank_id);
    if (bankIds.length > 0) {
      const [modRes, compRes] = await Promise.all([
        supabase.from('bank_moduli').select('*').in('bank_id', bankIds),
        supabase.from('practice_moduli_compilati').select('*').eq('practice_id', practiceId),
      ]);
      setBankModuli((modRes.data ?? []) as BankModulo[]);
      setCompilati((compRes.data ?? []) as CompilatoRecord[]);
    }
    setLoading(false);
    loadFinancing();
    loadBankSearchRequest();
  }, [practiceId, session, loadFinancing, loadBankSearchRequest]);

  const downloadModuloTemplate = async (filePath: string, nome: string) => {
    const { data } = await supabase.storage.from('bank-moduli').createSignedUrl(filePath, 300);
    if (!data?.signedUrl) { toast.error('Impossibile scaricare il template'); return; }
    const a = document.createElement('a'); a.href = data.signedUrl; a.download = nome; a.click();
  };

  const uploadCompilatoClient = async (moduloId: string, file: File) => {
    if (!practiceId) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    setUploadingMod(moduloId);
    const ext  = file.name.split('.').pop() ?? 'pdf';
    const path = `${practiceId}/${moduloId}/${Date.now()}.${ext}`;
    const { error: upErr } = await supabase.storage
      .from('practice-files').upload(path, file, { upsert: false });
    if (upErr) { toast.error('Errore upload: ' + upErr.message); setUploadingMod(null); return; }
    await supabase.from('practice_moduli_compilati').insert({
      practice_id: practiceId, modulo_id: moduloId, file_path: path, uploaded_by: null,
    });
    toast.success('Modulo caricato con successo!');
    setUploadingMod(null);
    load();
  };

  useEffect(() => { if (session) void load(); }, [session, load]);

  const handleFileUpload = async (docId: string, file: File) => {
    if (!practiceId) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    setUploadingDoc(docId);

    try {
      const result = await uploadPracticeFile({
        practiceId,
        practiceDocumentId: docId,
        file,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        uploadedBy: 'cliente',
      });

      if (result.error || !result.path || !result.uploadedFileId) {
        toast.error(`Errore caricamento "${file.name}": ${result.error?.message ?? 'errore sconosciuto'}`);
        return;
      }

      // Aggiorna stato documento
      const { error: statusError } = await supabase
        .from('practice_documents')
        .update({
          status: 'caricato',
          uploaded_at: new Date().toISOString(),
          note_rifiuto: null,
        })
        .eq('id', docId)
        .eq('practice_id', practiceId);
      if (statusError) throw statusError;

      if (session) {
        await notifyAgentDocumentUpload({
          practiceId,
          session,
          practiceDocumentId: docId,
          uploadedFileId: result.uploadedFileId,
        });
      }

      toast.success(`"${file.name}" caricato con successo!`);
      load();
    } finally {
      setUploadingDoc(null);
    }
  };

  const handleFileSelect = (docId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 30 * 1024 * 1024) { toast.error('File troppo grande. Massimo 30 MB.'); return; }
      handleFileUpload(docId, file);
    }
    e.target.value = '';
  };

  const handleLogout = () => {
    sessionStorage.removeItem('docflow_client');
    navigate('/accesso');
  };

  // ── Upload documento libero (non legato a practice_document) ─────────────
  const handleFreeDocUpload = async (file: File) => {
    if (!practiceId) return;
    if (!privacyConsentAcceptedAt) {
      toast.error('Accetta prima l’autorizzazione privacy');
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      toast.error('File troppo grande. Massimo 30 MB.');
      return;
    }
    setUploadingFreeDoc(true);
    try {
      const result = await uploadPracticeFile({
        practiceId,
        file,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        uploadedBy: 'cliente',
        prefix: 'cliente',
      });

      if (result.error || !result.path) {
        throw result.error ?? new Error('errore sconosciuto');
      }

      toast.success(`"${file.name}" caricato con successo!`);
      load();
    } catch (e) {
      toast.error('Errore caricamento: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setUploadingFreeDoc(false);
    }
  };

  const acceptPrivacyConsent = async () => {
    if (!privacyConsentRecordId || !session || !privacyConsentChecked) {
      toast.error('Seleziona la casella di autorizzazione per continuare');
      return;
    }

    setSavingPrivacyConsent(true);
    const acceptedAt = new Date().toISOString();
    try {
      const { data, error } = await supabase
        .from('practice_access_codes')
        .update({
          privacy_consent_accepted_at: acceptedAt,
          privacy_consent_version: PRIVACY_CONSENT_VERSION,
          privacy_consent_text: PRIVACY_CONSENT_TEXT,
          privacy_consent_email: session.email,
          privacy_consent_user_agent: navigator.userAgent,
        })
        .eq('id', privacyConsentRecordId)
        .eq('practice_id', session.practiceId)
        .eq('codice', session.codice)
        .eq('email_cliente', session.email)
        .select('id')
        .single();
      if (error) throw error;
      if (!data?.id) throw new Error('Codice di accesso non trovato');

      setPrivacyConsentAcceptedAt(acceptedAt);
      setPrivacyConsentChecked(false);
      toast.success('Autorizzazione registrata. Ora puoi caricare i documenti.');
    } catch (error) {
      toast.error('Errore durante il salvataggio dell’autorizzazione: ' + String(error));
    } finally {
      setSavingPrivacyConsent(false);
    }
  };

  if (loading || !session) return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-muted-foreground">Caricamento pratica...</p>
      </div>
    </div>
  );

  if (!practice) return (
    <div className="min-h-screen flex items-center justify-center">
      <p className="text-muted-foreground">Pratica non trovata.</p>
    </div>
  );

  const client = (practice as Practice & { clients?: { ragione_sociale: string } }).clients;
  const bank = (practice as Practice & { banks?: { nome: string } }).banks;
  const showAutonomousReportSection = !bank;
  const bankSearchStatusLabel: Record<string, string> = {
    nuova: 'In attesa di assegnazione',
    assegnata: 'Agente assegnato',
    lavorazione: 'In lavorazione',
    chiusa: 'Richiesta chiusa',
    annullata: 'Richiesta annullata',
  };
  const bankStatusLabel: Record<string, string> = {
    assegnata: 'Assegnata',
    inviata: 'Inviata alla banca',
    istruttoria: 'In istruttoria',
    in_delibera: 'In delibera',
    deliberata: 'Deliberata',
    erogata: 'Erogata',
    rifiutata: 'Rifiutata',
  };
  const bankStatusClass = (status: string) => (
    status === 'erogata' || status === 'deliberata'
      ? 'bg-green-100 text-green-700 border-green-200'
      : status === 'rifiutata'
        ? 'bg-red-100 text-red-700 border-red-200'
        : status === 'in_delibera'
          ? 'bg-amber-100 text-amber-700 border-amber-200'
          : status === 'istruttoria'
            ? 'bg-cyan-100 text-cyan-700 border-cyan-200'
            : status === 'inviata'
              ? 'bg-blue-100 text-blue-700 border-blue-200'
              : 'bg-slate-100 text-slate-700 border-slate-200'
  );

  const totalDocs = documents.length;
  const completedDocs = documents.filter(d => d.status === 'caricato' || d.status === 'approvato').length;
  const progressPct = totalDocs > 0 ? Math.round((completedDocs / totalDocs) * 100) : 0;
  const openIntegrationRequests = integrationRequests.filter(request => request.status === 'open');

  const financingRequestDocs = documents.filter(isFinancingRequestDocument);
  const installmentRequestDocs = documents.filter(isInstallmentRequestDocument);
  const bankSituationRequestDocs = documents.filter(isBankSituationRequestDocument);
  const uploadDocuments = documents.filter(doc => (
    !isFinancingRequestDocument(doc)
    && !isInstallmentRequestDocument(doc)
    && !isBankSituationRequestDocument(doc)
    && (doc.input_type ?? 'upload') === 'upload'
  ));
  const structuredRequirements = documents.filter(doc =>
    doc.input_type === 'text'
    || doc.input_type === 'contacts'
    || doc.input_type === 'customers'
    || doc.input_type === 'suppliers'
  );
  const showFinancingSection = financingRequestDocs.length > 0;
  const showInstallmentSection = installmentRequestDocs.length > 0;
  const financingRequestCompleted = showFinancingSection
    && financingRequestDocs.every(doc => doc.status === 'caricato' || doc.status === 'approvato');
  const installmentRequestCompleted = showInstallmentSection
    && installmentRequestDocs.every(doc => doc.status === 'caricato' || doc.status === 'approvato');
  const showBankSituationSection = bankSituationRequestDocs.length > 0;
  const bankSituationCompleted = showBankSituationSection
    && bankSituationRequestDocs.every(doc => doc.status === 'caricato' || doc.status === 'approvato');
  const downloadClientSummary = () => {
    const blob = generateClientSummaryPdf({
      ragione_sociale: client?.ragione_sociale ?? 'Cliente',
      numero_pratica: practice.numero_pratica,
      stato_pratica: STATUS_LABELS[practice.status] ?? practice.status,
      banca: bank?.nome ?? null,
      documenti_caricati: completedDocs,
      documenti_totali: totalDocs,
      integrazioni_aperte: openIntegrationRequests.length,
      domande_aperte: clientQuestions.filter(question => question.stato !== 'risposta').length,
      privacy_accettata: Boolean(privacyConsentAcceptedAt),
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `Riepilogo_Pratica_${practice.numero_pratica}.pdf`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success('Riepilogo pratica scaricato');
  };
  const portalMenuItems: Array<[string, string, boolean]> = [
    ['#stato-pratica', 'Stato pratica', true],
    ['#documenti-richiesti', 'Documenti', true],
    ['#integrazioni-richieste', 'Integrazioni', true],
    ['#domande-consulente', 'Domande', clientQuestions.length > 0],
    ['#situazione-banche', 'Banche', showBankSituationSection],
    ['#finanziamenti', 'Finanziamenti', showFinancingSection],
    ['#rateizzazioni', 'Rateizzazioni', showInstallmentSection],
    ['#costi-bancari', 'Costi bancari', true],
  ];

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border bg-card sticky top-0 z-10">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4 text-primary-foreground" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-sm text-foreground truncate">{client?.ragione_sociale}</p>
            <p className="text-xs text-muted-foreground font-mono">{practice.numero_pratica}</p>
          </div>
          <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={handleLogout}>
            <LogOut className="w-3.5 h-3.5" /> Esci
          </Button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-6 space-y-6">
        {/* Menu rapido del portale cliente: resta disponibile anche dopo la richiesta di mediazione */}
        <nav
          aria-label="Menu pratica"
          className="sticky top-[57px] z-[5] -mx-1 overflow-x-auto rounded-lg border border-border bg-card/95 px-2 py-2 shadow-sm backdrop-blur"
        >
          <div className="flex min-w-max items-center gap-1">
            {portalMenuItems.filter(([, , visible]) => visible).map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {label}
              </a>
            ))}
          </div>
        </nav>

        {/* Stato pratica */}
        <Card id="stato-pratica" className="scroll-mt-24 border-border">
          <CardContent className="pt-5 pb-4">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-xs text-muted-foreground font-medium">Stato Pratica</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  <Badge className={STATUS_COLORS[practice.status]}>
                    {STATUS_LABELS[practice.status]}
                  </Badge>
                  {openIntegrationRequests.length > 0 && (
                    <Badge className="bg-amber-100 text-amber-800 border-amber-200">
                      {openIntegrationRequests.length}{' '}
                      {openIntegrationRequests.length === 1 ? 'integrazione aperta' : 'integrazioni aperte'}
                    </Badge>
                  )}
                </div>
              </div>
              {bank && (
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Banca</p>
                  <p className="text-sm font-medium text-foreground">{bank.nome}</p>
                </div>
              )}
              {!bank && (
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Percorso</p>
                  <p className="text-sm font-medium text-foreground">Nessuna banca associata</p>
                </div>
              )}
            </div>
            {practiceBanks.length > 1 && (
              <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-blue-900">
                  Stato presso ciascuna banca
                </p>
                <div className="space-y-2">
                  {practiceBanks.map(assignedBank => {
                    const bankName = assignedBank.banks?.nome ?? 'Banca assegnata';
                    const bankIntegrationOpen = integrationRequests.some(request =>
                      request.practice_bank_id === assignedBank.id && request.status === 'open'
                    );
                    return (
                      <div key={assignedBank.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-100 bg-white px-3 py-2">
                        <span className="text-sm font-medium text-slate-800">{bankName}</span>
                        <div className="flex items-center gap-2">
                          <span className={`rounded-full border px-2 py-1 text-xs font-medium ${bankStatusClass(assignedBank.status)}`}>
                            {bankStatusLabel[assignedBank.status] ?? assignedBank.status}
                          </span>
                          {bankIntegrationOpen && (
                            <span className="rounded-full border border-amber-200 bg-amber-100 px-2 py-1 text-xs font-medium text-amber-800">
                              Integrazione richiesta
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="mb-4 flex justify-end">
              <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadClientSummary}>
                <FileDown className="w-3.5 h-3.5" /> Scarica riepilogo
              </Button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Documenti caricati</span>
                <span className="font-semibold text-foreground">{completedDocs} / {totalDocs}</span>
              </div>
              <Progress value={progressPct} className="h-2" />
              <p className="text-xs text-muted-foreground text-right">{progressPct}% completato</p>
            </div>

            {openIntegrationRequests.length > 0 && (
              <div className="mt-3 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-sm text-amber-800">
                  <strong>Attenzione:</strong>{' '}
                  {openIntegrationRequests.length === 1
                    ? 'È aperta una richiesta di integrazione.'
                    : `Sono aperte ${openIntegrationRequests.length} richieste di integrazione.`}
                  {' '}Scorri in basso per completare documenti e risposte mancanti.
                </p>
              </div>
            )}

            {practice.status === 'approvata' && (
              <div className="mt-3 flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2.5">
                <CheckCircle2 className="w-4 h-4 text-green-600" />
                <p className="text-sm text-green-800 font-medium">Pratica approvata! 🎉</p>
              </div>
            )}
          </CardContent>
        </Card>

        {showAutonomousReportSection && (
          <Card className="border-teal-200 bg-teal-50/30">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-teal-700" />
                  Report autonomo impresa
                </CardTitle>
                {bankSearchRequest && (
                  <Badge className="bg-teal-100 text-teal-800 border-teal-200 text-xs shrink-0">
                    {bankSearchStatusLabel[bankSearchRequest.stato] ?? bankSearchRequest.stato}
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                Non hai ancora una banca di riferimento. Puoi chiedere a Credifile di individuare
                una banca adatta alla tua richiesta.
              </p>
            </CardHeader>
            <CardContent className="pb-4 space-y-4">
              {loadingBankSearch ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" /> Verifica richiesta in corso...
                </div>
              ) : bankSearchRequest ? (
                <div className="rounded-lg border border-teal-200 bg-white p-3 space-y-2 text-sm text-teal-900">
                  <p>
                    La richiesta è stata registrata il{' '}
                    <strong>{formatRomeDateTime(bankSearchRequest.created_at)}</strong>.
                  </p>
                  {bankSearchRequest.numero_pratica && (
                    <p>Pratica: <strong>{bankSearchRequest.numero_pratica}</strong></p>
                  )}
                  {bankSearchRequest.agente && (
                    <p>
                      Il referente assegnato è{' '}
                      <strong>
                        {bankSearchRequest.agente.nome_cognome
                          || bankSearchRequest.agente.nome
                          || bankSearchRequest.agente.email
                          || 'un agente Credifile'}
                      </strong>.
                    </p>
                  )}
                  {!bankSearchRequest.agente_id && (
                    <p className="text-teal-800">
                      Il Super Admin sta per assegnare la richiesta a un agente.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">
                    <strong>Servizio a pagamento.</strong> {PAYMENT_DISCLAIMER_TEXT}
                  </div>
                  <label className="flex items-start gap-3 cursor-pointer rounded-lg border border-border bg-white p-3">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-border accent-teal-700"
                      checked={bankSearchDisclaimerChecked}
                      onChange={event => setBankSearchDisclaimerChecked(event.target.checked)}
                      disabled={!privacyConsentAcceptedAt || submittingBankSearch}
                    />
                    <span className="text-sm font-medium leading-relaxed">
                      Ho letto il disclaimer del servizio a pagamento e prendo atto che un’eventuale
                      richiesta di finanziamento richiederà un separato contratto di mediazione,
                      con eventuale compenso regolato dalle relative condizioni.
                    </span>
                  </label>
                  <Button
                    type="button"
                    className="w-full gap-2 bg-teal-700 hover:bg-teal-800 text-white"
                    disabled={!privacyConsentAcceptedAt || !bankSearchDisclaimerChecked || submittingBankSearch}
                    onClick={submitBankSearchRequest}
                  >
                    {submittingBankSearch
                      ? <><Loader2 className="w-4 h-4 animate-spin" /> Invio richiesta...</>
                      : <><Building2 className="w-4 h-4" /> Ricerca banca</>
                    }
                  </Button>
                  {!privacyConsentAcceptedAt && (
                    <p className="text-xs text-amber-800">
                      Accetta prima l’autorizzazione privacy per attivare la richiesta.
                    </p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        <Card id="costi-bancari" className="scroll-mt-24 border-indigo-200 bg-indigo-50/20">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">🏦 Analisi costi bancari</CardTitle>
            <p className="text-xs text-muted-foreground">
              Riepilogo dei costi rilevati dagli estratti conto già analizzati nella pratica.
            </p>
          </CardHeader>
          <CardContent>
            <AnalisiCostiBancari
              practiceId={practice.id}
              accessCode={session.codice}
              clientEmail={session.email}
            />
          </CardContent>
        </Card>

        {/* ── Stepper stati pratica ───────────────────────────────────────── */}
        {(() => {
          const STATUS_MESSAGES: Record<string, string> = {
            bozza:               '📝 La pratica è in fase di configurazione da parte del tuo agente.',
            raccolta_documenti:  '📂 Stiamo raccogliendo la documentazione necessaria. Carica i documenti richiesti qui sotto.',
            inviata_banca:       '🏦 La pratica è stata inviata alla banca.',
            istruttoria:         '🔍 La banca sta analizzando la documentazione e la richiesta.',
            completata:          '🔍 La pratica è in istruttoria presso la banca.',
            in_delibera:         '⏳ L’istruttoria è terminata e la pratica è in attesa di delibera.',
            deliberata:          '📋 La banca ha deliberato la pratica. Contatta il tuo agente per conoscere l’esito.',
            approvata:           '✅ Complimenti! La tua pratica è stata approvata.',
            rifiutata:           '❌ La pratica ha ricevuto un esito negativo. Contatta il tuo agente per ulteriori informazioni.',
            declinata:           '❌ Purtroppo la pratica è stata declinata. Contatta il tuo agente per ulteriori informazioni.',
            erogata:             '💶 Il finanziamento è stato erogato.',
          };

          const currentKey = practice.status as string;
          const primaryStatus = normalizePrimaryStatus(currentKey);
          const timeline = buildPracticeTimeline(currentKey, integrationRequests);

          return (
            <Card id="avanzamento-pratica" className="scroll-mt-24 border-border">
              <CardContent className="pt-5 pb-5">
                <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-4">
                  Avanzamento Pratica
                </p>

                {/* Stepper orizzontale su md, verticale su mobile */}
                <div className="flex flex-col gap-0">
                  {timeline.map((step, idx) => {
                    const log = step.kind === 'primary'
                      ? [...statusLogs].reverse().find(
                          item => normalizePrimaryStatus(item.new_status) === step.key
                        )
                      : undefined;
                    const displayedAt = step.kind === 'integration'
                      ? step.request.requested_at
                      : log?.created_at;
                    const isCurrent = step.state === 'current' || step.state === 'active';
                    const isPast = step.state === 'past' || step.state === 'completed';

                    return (
                      <div key={step.key} className="flex items-start gap-3">
                        {/* Icona + linea verticale */}
                        <div className="flex flex-col items-center">
                          <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold transition-colors ${
                            step.state === 'active'
                              ? 'bg-amber-500 text-white shadow-md'
                              : isCurrent
                              ? 'bg-blue-600 text-white shadow-md'
                              : isPast
                              ? 'bg-green-500 text-white'
                              : 'bg-muted text-muted-foreground'
                          }`}>
                            {isPast
                              ? <Check className="w-4 h-4" />
                              : <span>{idx + 1}</span>
                            }
                          </div>
                          {/* Connettore verticale (non sull'ultimo) */}
                          {idx < timeline.length - 1 && (
                            <div className={`w-0.5 h-6 mt-0.5 ${isPast ? 'bg-green-400' : 'bg-border'}`} />
                          )}
                        </div>

                        {/* Testo */}
                        <div className="pb-4 flex-1 min-w-0">
                          <p className={`text-sm font-semibold leading-tight ${
                            step.state === 'active'
                              ? 'text-amber-700'
                              : isCurrent
                                ? 'text-blue-700'
                                : isPast
                                  ? 'text-green-700'
                                  : 'text-muted-foreground'
                          }`}>
                            {step.label}
                            {step.state === 'current' && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">
                                Fase corrente
                              </span>
                            )}
                            {step.state === 'active' && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700">
                                Aperta
                              </span>
                            )}
                            {step.state === 'completed' && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700">
                                Completata
                              </span>
                            )}
                          </p>
                          {displayedAt && (
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {formatRomeDateTime(displayedAt, {
                                day: '2-digit', month: '2-digit', year: 'numeric',
                                hour: '2-digit', minute: '2-digit',
                              })}
                            </p>
                          )}
                          {step.kind === 'integration' && step.request.note && (
                            <p className="text-xs text-muted-foreground mt-1">{step.request.note}</p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Messaggio contestuale */}
                {STATUS_MESSAGES[currentKey] && (
                  <div className={`mt-1 rounded-lg px-4 py-3 text-sm ${
                    currentKey === 'approvata'
                      ? 'bg-green-50 border border-green-200 text-green-800'
                      : currentKey === 'declinata'
                      ? 'bg-red-50 border border-red-200 text-red-800'
                      : 'bg-blue-50 border border-blue-200 text-blue-800'
                  }`}>
                    {STATUS_MESSAGES[currentKey]}
                  </div>
                )}
                {!STATUS_MESSAGES[currentKey] && STATUS_MESSAGES[primaryStatus] && (
                  <div className="mt-1 rounded-lg px-4 py-3 text-sm bg-blue-50 border border-blue-200 text-blue-800">
                    {STATUS_MESSAGES[primaryStatus]}
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })()}

        {/* Integrazioni richieste: dettaglio sempre accessibile dal menu */}
        <Card id="integrazioni-richieste" className="scroll-mt-24 border-amber-200">
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600" />
                  Integrazioni richieste
                </CardTitle>
                <p className="text-xs text-muted-foreground mt-1">
                  Qui trovi le richieste aggiuntive inviate dal tuo agente durante la pratica.
                </p>
              </div>
              <Badge className={openIntegrationRequests.length > 0
                ? 'bg-amber-100 text-amber-800 border-amber-200 text-xs shrink-0'
                : 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
              }>
                {openIntegrationRequests.length > 0
                  ? `${openIntegrationRequests.length} aperte`
                  : 'Nessuna aperta'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pb-4">
            {integrationRequests.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Non ci sono richieste di integrazione per questa pratica.
              </p>
            ) : (
              <div className="space-y-2">
                {integrationRequests.map(request => (
                  <div key={request.id} className="rounded-lg border border-border bg-muted/20 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        {request.status === 'open' ? 'Da completare' : request.status === 'completed' ? 'Completata' : 'Annullata'}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatRomeDate(request.requested_at)}
                      </span>
                    </div>
                    {request.note && (
                      <p className="mt-1 text-sm text-muted-foreground whitespace-pre-line">{request.note}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Autorizzazione privacy obbligatoria */}
        <Card className={privacyConsentAcceptedAt
          ? 'border-green-200 bg-green-50/40'
          : 'border-amber-300 bg-amber-50/40 shadow-sm'
        }>
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-3">
              <CardTitle className="text-base flex items-center gap-2">
                <ShieldCheck className={privacyConsentAcceptedAt ? 'w-5 h-5 text-green-600' : 'w-5 h-5 text-amber-600'} />
                Autorizzazione privacy e trasmissione documenti
              </CardTitle>
              <Badge className={privacyConsentAcceptedAt
                ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
              }>
                {privacyConsentAcceptedAt ? 'Accettata' : 'Obbligatoria'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pb-4 space-y-4">
            {privacyConsentAcceptedAt ? (
              <div className="flex items-start gap-2 text-sm text-green-800">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <p>
                  Autorizzazione registrata il{' '}
                  <strong>{formatRomeDateTime(privacyConsentAcceptedAt)}</strong>.
                  Puoi procedere con il caricamento e la compilazione dei documenti.
                </p>
              </div>
            ) : (
              <>
                <div className="rounded-lg border border-amber-200 bg-white p-4">
                  <p className="text-sm leading-relaxed text-slate-700 whitespace-pre-line">
                    {PRIVACY_CONSENT_TEXT}
                  </p>
                </div>

                <label className="flex items-start gap-3 cursor-pointer rounded-lg border border-border bg-white p-3">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-border accent-blue-600"
                    checked={privacyConsentChecked}
                    onChange={event => setPrivacyConsentChecked(event.target.checked)}
                  />
                  <span className="text-sm font-medium leading-relaxed">
                    Ho letto e accetto l’autorizzazione sopra riportata e autorizzo la trasmissione
                    dei documenti personali e societari alle banche e agli intermediari coinvolti nella pratica.
                  </span>
                </label>

                <Button
                  className="w-full gap-2 bg-amber-600 hover:bg-amber-700 text-white"
                  disabled={!privacyConsentChecked || savingPrivacyConsent || !privacyConsentRecordId}
                  onClick={acceptPrivacyConsent}
                >
                  {savingPrivacyConsent
                    ? <><Loader2 className="w-4 h-4 animate-spin" /> Registrazione in corso...</>
                    : <><ShieldCheck className="w-4 h-4" /> Accetta e abilita il caricamento</>
                  }
                </Button>

                <div className="flex items-start gap-2 text-xs text-amber-800">
                  <LockKeyhole className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <p>Finché non accetti, tutti i caricamenti e le compilazioni richieste rimangono bloccati.</p>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <fieldset
          disabled={!privacyConsentAcceptedAt}
          className={`space-y-6 border-0 p-0 m-0 min-w-0 ${privacyConsentAcceptedAt ? '' : 'opacity-50'}`}
        >
        {/* Moduli banca da compilare */}
        {bankModuli.length > 0 && (
          <Card className="border-border">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <FileText className="w-4 h-4 text-primary" />
                Moduli da Compilare per la Banca
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                Scarica ogni modulo, compilalo e caricalo firmato.
              </p>
            </CardHeader>
            <CardContent className="pb-4 space-y-3">
              {bankModuli.map(m => {
                const mComp = compilati.filter(c => c.modulo_id === m.id);
                return (
                  <div key={m.id} className="border border-border rounded-lg p-3 space-y-2">
                    <div className="flex items-start gap-2">
                      <FileText className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{m.nome}</p>
                        {m.descrizione && <p className="text-xs text-muted-foreground">{m.descrizione}</p>}
                      </div>
                      <Button size="sm" variant="outline" className="h-7 text-xs gap-1 shrink-0"
                        onClick={() => downloadModuloTemplate(m.file_path, m.nome)}>
                        <FileDown className="w-3 h-3" /> Scarica template
                      </Button>
                    </div>
                    {mComp.length > 0 && (
                      <div className="pl-6 space-y-1">
                        {mComp.map(c => (
                          <p key={c.id} className="text-xs text-green-700 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            Caricato il {formatRomeDate(c.uploaded_at)}
                          </p>
                        ))}
                      </div>
                    )}
                    <div className="pl-6">
                      <label className="flex items-center gap-1.5 cursor-pointer text-xs text-primary hover:underline w-fit">
                        {uploadingMod === m.id
                          ? <><Loader2 className="w-3 h-3 animate-spin" /> Caricamento in corso...</>
                          : <><Upload className="w-3 h-3" /> {mComp.length > 0 ? 'Carica nuova versione' : 'Carica modulo compilato'}</>
                        }
                        <input type="file" accept=".pdf,.doc,.docx,.odt" className="hidden"
                          disabled={uploadingMod === m.id}
                          onChange={e => { const f = e.target.files?.[0]; if (f) uploadCompilatoClient(m.id, f); e.target.value = ''; }} />
                      </label>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* Domande dell'agente */}
        {clientQuestions.length > 0 && (
          <Card id="domande-consulente" className="scroll-mt-24 border-blue-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-blue-600" />
                Domande del tuo consulente
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                Rispondi separatamente a ogni domanda e salva la risposta.
              </p>
            </CardHeader>
            <CardContent className="pb-4 space-y-4">
              {clientQuestions.map((question, index) => (
                <div key={question.id} className="rounded-xl border border-border p-3 space-y-2 bg-muted/20">
                  <div className="flex items-start justify-between gap-3">
                    <label htmlFor={`question-${question.id}`} className="text-sm font-medium">
                      {index + 1}. {question.domanda}
                    </label>
                    <Badge className={question.stato === 'risposta'
                      ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                      : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
                    }>
                      {question.stato === 'risposta' ? 'Risposta salvata' : 'Da rispondere'}
                    </Badge>
                  </div>
                  <Textarea
                    id={`question-${question.id}`}
                    placeholder="Scrivi qui la tua risposta..."
                    rows={3}
                    value={question.risposta ?? ''}
                    onChange={event => updateQuestionAnswer(question.id, event.target.value)}
                  />
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={savingQuestionId === question.id || !(question.risposta?.trim())}
                    onClick={() => saveQuestionAnswer(question)}
                  >
                    {savingQuestionId === question.id
                      ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Salvataggio...</>
                      : <><Save className="w-3.5 h-3.5" /> {question.stato === 'risposta' ? 'Aggiorna risposta' : 'Salva risposta'}</>
                    }
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Situazione banche — visibile solo se richiesta nella pratica */}
        {showBankSituationSection && (
          <Card id="situazione-banche" className="scroll-mt-24 border-indigo-200">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-indigo-600" />
                    Situazione banche
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-1">
                    Indica i rapporti bancari attivi e i relativi importi.
                  </p>
                </div>
                <Badge className={bankSituationCompleted
                  ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                  : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
                }>
                  {bankSituationCompleted ? 'Completato' : 'Richiesto'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pb-4 space-y-3">
              <Button size="sm" variant="outline" className="gap-1.5" onClick={addClientBank}>
                <PlusCircle className="w-3.5 h-3.5" /> Aggiungi banca
              </Button>

              {clientBanks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-6 px-3 text-center">
                  <p className="text-sm text-muted-foreground">Nessun rapporto bancario inserito.</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Se non hai rapporti bancari, puoi confermarlo con il pulsante in fondo.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {clientBanks.map((row, index) => (
                    <div key={row.id ?? `new-${index}`} className="rounded-xl border border-border p-3 space-y-3 bg-muted/20">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          Rapporto {index + 1}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-destructive"
                          onClick={() => removeClientBank(index)}
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1" /> Rimuovi
                        </Button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-xs text-muted-foreground font-medium mb-1 block">Banca *</label>
                          <Input
                            placeholder="es. Intesa Sanpaolo"
                            value={row.banca}
                            onChange={event => updateClientBank(index, 'banca', event.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-xs text-muted-foreground font-medium mb-1 block">Tipo di rapporto</label>
                          <Select value={row.tipo_rapporto} onValueChange={value => updateClientBank(index, 'tipo_rapporto', value)}>
                            <SelectTrigger>
                              <SelectValue placeholder="Seleziona..." />
                            </SelectTrigger>
                            <SelectContent>
                              {BANK_RELATIONSHIP_TYPES.map(type => (
                                <SelectItem key={type} value={type}>{type}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="text-xs text-muted-foreground font-medium mb-1 block">Accordato (€)</label>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder="0,00"
                            value={row.accordato}
                            onChange={event => updateClientBank(index, 'accordato', event.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-xs text-muted-foreground font-medium mb-1 block">Utilizzato (€)</label>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder="0,00"
                            value={row.utilizzato}
                            onChange={event => updateClientBank(index, 'utilizzato', event.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-xs text-muted-foreground font-medium mb-1 block">Saldo (€)</label>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder="0,00"
                            value={row.saldo}
                            onChange={event => updateClientBank(index, 'saldo', event.target.value)}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-xs text-muted-foreground font-medium mb-1 block">Note (opzionale)</label>
                        <Textarea
                          placeholder="Garanzie, scadenze, condizioni o altre informazioni utili..."
                          rows={2}
                          value={row.note}
                          onChange={event => updateClientBank(index, 'note', event.target.value)}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <Button
                className="w-full gap-2"
                onClick={saveClientBankSituation}
                disabled={savingClientBanks || (!clientBanks.some(row => row._dirty) && bankSituationCompleted)}
              >
                {savingClientBanks
                  ? <><Loader2 className="w-4 h-4 animate-spin" /> Salvataggio...</>
                  : <><Save className="w-4 h-4" /> {clientBanks.length > 0 ? 'Salva situazione banche' : 'Conferma nessun rapporto bancario'}</>
                }
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Finanziamenti in essere — visibile solo se richiesto nella pratica */}
        {showFinancingSection && (
        <Card id="finanziamenti" className="scroll-mt-24 border-border">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                💳 Finanziamenti in essere
              </CardTitle>
              <div className="flex items-center gap-2">
                <Badge className={financingRequestCompleted
                  ? 'bg-green-100 text-green-700 border-green-200 text-xs'
                  : 'bg-amber-100 text-amber-700 border-amber-200 text-xs'
                }>
                  {financingRequestCompleted ? 'Risposta' : 'Richiesto'}
                </Badge>
                <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={addFinRow}>
                  <PlusCircle className="w-3.5 h-3.5" /> Aggiungi
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Indica tutti i finanziamenti attivi (mutui, prestiti, leasing, fidi, ecc.)
            </p>
          </CardHeader>
          <CardContent className="pb-4 space-y-3">
            {financing.length === 0 ? (
              <div className="text-center py-6 text-muted-foreground">
                <p className="text-sm">Nessun finanziamento in essere</p>
                <p className="text-xs mt-1">Se non hai finanziamenti attivi, lascia vuoto e premi Salva.</p>
                <Button size="sm" variant="outline" className="gap-1.5 mt-3" onClick={addFinRow}>
                  <PlusCircle className="w-3.5 h-3.5" /> Aggiungi finanziamento
                </Button>
              </div>
            ) : (
              <div className="space-y-4">
                {financing.map((row, idx) => (
                  <div key={idx} className="border border-border rounded-xl p-3 space-y-3 relative bg-muted/20">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Finanziamento {idx + 1}</span>
                      <button
                        onClick={() => removeFinRow(idx)}
                        className="text-destructive hover:bg-destructive/10 rounded p-1"
                        title="Elimina riga"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Tipologia */}
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1 block">Tipologia *</label>
                      <Select value={row.tipologia} onValueChange={v => updateFinRow(idx, 'tipologia', v)}>
                        <SelectTrigger className="h-9 text-sm">
                          <SelectValue placeholder="Seleziona tipologia..." />
                        </SelectTrigger>
                        <SelectContent>
                          {TIPOLOGIE.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Banca / Finanziaria */}
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1 block">Banca / Finanziaria *</label>
                      <Input
                        placeholder="es. Banca Intesa, Findomestic, UniCredit..."
                        className="h-9 text-sm"
                        value={row.banca_finanziaria}
                        onChange={e => updateFinRow(idx, 'banca_finanziaria', e.target.value)}
                      />
                    </div>

                    {/* Importo iniziale + Rata */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-xs text-muted-foreground font-medium mb-1 block">Importo iniziale (€)</label>
                        <Input
                          type="number" min="0" step="0.01" placeholder="es. 150000"
                          className="h-9 text-sm"
                          value={row.importo_iniziale}
                          onChange={e => updateFinRow(idx, 'importo_iniziale', e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="text-xs text-muted-foreground font-medium mb-1 block">Rata mensile (€)</label>
                        <Input
                          type="number" min="0" step="0.01" placeholder="es. 800"
                          className="h-9 text-sm"
                          value={row.rata}
                          onChange={e => updateFinRow(idx, 'rata', e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Durata + Debito residuo */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-xs text-muted-foreground font-medium mb-1 block">Durata (mesi)</label>
                        <Input
                          type="number" min="1" step="1" placeholder="es. 240"
                          className="h-9 text-sm"
                          value={row.durata_mesi}
                          onChange={e => updateFinRow(idx, 'durata_mesi', e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="text-xs text-muted-foreground font-medium mb-1 block">Debito residuo (€)</label>
                        <Input
                          type="number" min="0" step="0.01" placeholder="es. 95000"
                          className="h-9 text-sm"
                          value={row.debito_residuo}
                          onChange={e => updateFinRow(idx, 'debito_residuo', e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Note */}
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1 block">Note (opzionale)</label>
                      <Input
                        placeholder="es. Banca Intesa, scadenza 2031..."
                        className="h-9 text-sm"
                        value={row.note}
                        onChange={e => updateFinRow(idx, 'note', e.target.value)}
                      />
                    </div>
                  </div>
                ))}

                {/* Totali */}
                {financing.length > 0 && (
                  <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
                    <p className="text-xs font-bold text-blue-700 mb-2 uppercase tracking-wide">Riepilogo totali</p>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <span className="text-muted-foreground text-xs">Rata mensile totale</span>
                        <p className="font-bold text-blue-800">
                          € {financing.reduce((s, r) => s + (parseFloat(r.rata) || 0), 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })}
                        </p>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-xs">Debito residuo totale</span>
                        <p className="font-bold text-blue-800">
                          € {financing.reduce((s, r) => s + (parseFloat(r.debito_residuo) || 0), 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Salva */}
            <Button
              className="w-full gap-2 mt-2"
              onClick={saveFinancing}
              disabled={savingFin || (!financing.some(r => r._dirty) && financingRequestCompleted)}
            >
              {savingFin ? (
                <><span className="w-4 h-4 border-2 border-primary-foreground border-t-transparent rounded-full animate-spin" /> Salvataggio...</>
              ) : (
                <><Save className="w-4 h-4" /> {financing.length > 0 ? 'Salva Finanziamenti' : 'Conferma nessun finanziamento'}</>
              )}
            </Button>
          </CardContent>
        </Card>
        )}

        {showInstallmentSection && (
          <Card id="rateizzazioni" className="scroll-mt-24 border-border">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base flex items-center gap-2">
                  🧾 Rateizzazioni in corso
                </CardTitle>
                <Badge className={installmentRequestCompleted
                  ? 'bg-green-100 text-green-700 border-green-200 text-xs'
                  : 'bg-amber-100 text-amber-700 border-amber-200 text-xs'
                }>
                  {installmentRequestCompleted ? 'Risposta' : 'Richiesto'}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Indica le rateizzazioni attive verso INPS, Erario, INAIL, Comune o altri enti.
              </p>
            </CardHeader>
            <CardContent className="pb-4">
              {!privacyConsentAcceptedAt ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  Per consultare o inserire le rateizzazioni, accetta prima l’autorizzazione privacy della pratica.
                </p>
              ) : practiceId && session ? (
                <PracticeInstallmentsPanel
                  practiceId={practiceId}
                  canEdit
                  clientAccess={{ accessCode: session.codice, email: session.email }}
                  onSaved={async () => {
                    const pendingIds = installmentRequestDocs
                      .filter(doc => doc.status === 'richiesto' || doc.status === 'rifiutato')
                      .map(doc => doc.id);
                    if (pendingIds.length > 0) {
                      const { error } = await supabase
                        .from('practice_documents')
                        .update({
                          status: 'caricato',
                          uploaded_at: new Date().toISOString(),
                          note_rifiuto: null,
                        })
                        .in('id', pendingIds)
                        .eq('practice_id', practiceId);
                      if (error) {
                        toast.error('Rateizzazioni salvate, ma la richiesta non è stata aggiornata: ' + error.message);
                        return;
                      }
                    }
                    await load();
                  }}
                />
              ) : null}
            </CardContent>
          </Card>
        )}

        {/* ── Carica i tuoi Documenti ─────────────────────────────────────── */}
        {structuredRequirements.map(document => {
          const isSaved = document.status === 'caricato' || document.status === 'approvato';
          const isSaving = uploadingDoc === document.id;
          const relationshipKind = getBusinessRelationshipKind(
            document.input_type,
            document.client_response,
          );
          if (relationshipKind) {
            const kind: BusinessRelationshipKind = relationshipKind;
            const rows = readBusinessRelationships(document.client_response);
            const isCustomer = kind === 'customers';
            return (
              <Card key={document.id} className="border-emerald-200 bg-emerald-50/20">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-emerald-600" />
                        {document.nome}
                      </CardTitle>
                      {document.descrizione && (
                        <p className="text-xs text-muted-foreground mt-1">{document.descrizione}</p>
                      )}
                      <p className="text-xs text-muted-foreground mt-1">
                        Inserisci una riga per ogni {isCustomer ? 'cliente' : 'fornitore'} significativo.
                      </p>
                    </div>
                    <Badge className={isSaved
                      ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                      : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
                    }>
                      {isSaved ? 'Compilata' : 'Da compilare'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pb-4 space-y-3">
                  <div className="overflow-x-auto rounded-lg border border-emerald-100 bg-white">
                    <table className="w-full min-w-[680px] text-sm">
                      <thead className="bg-emerald-50 text-xs text-emerald-900">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold">P.IVA</th>
                          <th className="px-3 py-2 text-left font-semibold">Denominazione sociale</th>
                          <th className="px-3 py-2 text-left font-semibold">
                            {isCustomer ? '% fatturato presso il cliente' : '% costi presso il fornitore'}
                          </th>
                          <th className="w-12 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, index) => (
                          <tr key={index} className="border-t border-emerald-100">
                            <td className="p-2">
                              <Input
                                value={row.partita_iva}
                                placeholder="P.IVA"
                                onChange={event => updateBusinessRelationshipRow(document.id, index, 'partita_iva', event.target.value)}
                              />
                            </td>
                            <td className="p-2">
                              <Input
                                value={row.denominazione_sociale}
                                placeholder="Denominazione"
                                onChange={event => updateBusinessRelationshipRow(document.id, index, 'denominazione_sociale', event.target.value)}
                              />
                            </td>
                            <td className="p-2">
                              <div className="flex items-center gap-2">
                                <Input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="0.01"
                                  value={row.percentuale}
                                  placeholder="0–100"
                                  onChange={event => updateBusinessRelationshipRow(document.id, index, 'percentuale', event.target.value)}
                                />
                                <span className="text-muted-foreground">%</span>
                              </div>
                            </td>
                            <td className="p-2 text-right">
                              {rows.length > 1 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-8 w-8 p-0 text-red-600"
                                  onClick={() => removeBusinessRelationshipRow(document.id, index)}
                                  aria-label={`Rimuovi riga ${index + 1}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    La riga successiva viene aggiunta automaticamente quando inizi a compilare l’ultima.
                  </p>
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={isSaving}
                    onClick={() => saveStructuredRequirement(document)}
                  >
                    {isSaving
                      ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Salvataggio...</>
                      : <><Save className="w-3.5 h-3.5" /> {isSaved ? 'Aggiorna dati' : 'Salva dati'}</>
                    }
                  </Button>
                </CardContent>
              </Card>
            );
          }
          if (document.input_type === 'text') {
            return (
              <Card key={document.id} className="border-violet-200 bg-violet-50/20">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        <MessageSquare className="w-4 h-4 text-violet-600" />
                        {document.nome}
                      </CardTitle>
                      {document.descrizione && (
                        <p className="text-xs text-muted-foreground mt-1">{document.descrizione}</p>
                      )}
                    </div>
                    <Badge className={isSaved
                      ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                      : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
                    }>
                      {isSaved ? 'Compilata' : 'Da compilare'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pb-4 space-y-3">
                  <Textarea
                    rows={6}
                    placeholder="Descrivi la finalità del finanziamento, lo scopo e la natura dell’operazione..."
                    value={String(document.client_response?.text ?? '')}
                    onChange={event => updateTextRequirement(document.id, event.target.value)}
                  />
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={isSaving || !String(document.client_response?.text ?? '').trim()}
                    onClick={() => saveStructuredRequirement(document)}
                  >
                    {isSaving
                      ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Salvataggio...</>
                      : <><Save className="w-3.5 h-3.5" /> {isSaved ? 'Aggiorna relazione' : 'Salva relazione'}</>
                    }
                  </Button>
                </CardContent>
              </Card>
            );
          }

          const subjects = getContactSubjects(document.client_response);
          const roleLabels: Record<ContactRole, string> = {
            legal_representative: 'Legale rappresentante',
            administrator: 'Amministratore',
            beneficial_owner: 'Titolare effettivo',
          };

          return (
            <Card key={document.id} className="border-indigo-200 bg-indigo-50/20">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Phone className="w-4 h-4 text-indigo-600" />
                      Recapiti dei soggetti della società
                    </CardTitle>
                    <p className="text-xs text-muted-foreground mt-1">
                      Inserisci ogni soggetto una sola volta. Il titolare effettivo può essere una persona fisica oppure una società; aggiungi altri soggetti solo se presenti.
                    </p>
                  </div>
                  <Badge className={isSaved
                    ? 'bg-green-100 text-green-700 border-green-200 text-xs shrink-0'
                    : 'bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0'
                  }>
                    {isSaved ? 'Compilati' : 'Da compilare'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="pb-4 space-y-3">
                {subjects.map((subject, index) => (
                  <div key={index} className="rounded-lg border border-border bg-white p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold">Soggetto {index + 1}</p>
                      {subjects.length > 1 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-red-600"
                          onClick={() => removeContactSubject(document.id, index)}
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1" /> Rimuovi
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-3">
                      {(Object.keys(roleLabels) as ContactRole[]).map(role => (
                        <label key={role} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={subject.roles.includes(role)}
                            disabled={subject.subject_type === 'societa'}
                            onChange={event => updateContactSubject(
                              document.id,
                              index,
                              { roles: event.target.checked
                                ? [...new Set([...subject.roles, role])]
                                : subject.roles.filter(currentRole => currentRole !== role) },
                            )}
                          />
                          {roleLabels[role]}
                        </label>
                      ))}
                    </div>
                    {(subject.roles.includes('beneficial_owner') || subject.subject_type === 'societa') && (
                      <div className="max-w-sm space-y-1">
                        <label className="text-xs font-medium text-muted-foreground">Tipologia titolare effettivo</label>
                        <Select
                          value={subject.subject_type}
                          onValueChange={(value: StructuredSubjectType) => updateContactSubject(
                            document.id,
                            index,
                            value === 'societa'
                              ? { subject_type: value, roles: ['beneficial_owner'] }
                              : { subject_type: value },
                          )}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="persona_fisica">Persona fisica</SelectItem>
                            <SelectItem
                              value="societa"
                              disabled={subject.roles.some(role => role !== 'beneficial_owner')}
                            >
                              Società
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        {subject.roles.some(role => role !== 'beneficial_owner') && (
                          <p className="text-[11px] text-muted-foreground">
                            Per indicare una società, lascia selezionato soltanto il ruolo Titolare effettivo.
                          </p>
                        )}
                      </div>
                    )}
                    {subject.subject_type === 'societa' ? (
                      <div className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                          {([
                            ['denominazione_societa', 'Denominazione società', 'text'],
                            ['partita_iva', 'Partita IVA', 'text'],
                          ] as const).map(([field, label, type]) => (
                            <div key={field} className="space-y-1">
                              <label className="text-xs font-medium text-muted-foreground">{label}</label>
                              <Input
                                type={type}
                                value={subject[field]}
                                placeholder={label}
                                onChange={event => updateContactSubject(document.id, index, { [field]: event.target.value })}
                              />
                            </div>
                          ))}
                        </div>
                        <div className="border-t border-indigo-100 pt-3">
                          <p className="mb-2 text-xs font-semibold text-indigo-800">Legale rappresentante della società titolare effettivo</p>
                          <div className="grid gap-3 sm:grid-cols-2">
                            {([
                              ['legale_rappresentante_nome', 'Nome', 'text'],
                              ['legale_rappresentante_cognome', 'Cognome', 'text'],
                              ['legale_rappresentante_email', 'E-mail', 'email'],
                              ['legale_rappresentante_cellulare', 'Cellulare', 'tel'],
                            ] as const).map(([field, label, type]) => (
                              <div key={field} className="space-y-1">
                                <label className="text-xs font-medium text-muted-foreground">{label}</label>
                                <Input
                                  type={type}
                                  value={subject[field]}
                                  placeholder={label}
                                  onChange={event => updateContactSubject(document.id, index, { [field]: event.target.value })}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {([
                          ['nome', 'Nome', 'text'],
                          ['cognome', 'Cognome', 'text'],
                          ['email', 'E-mail', 'email'],
                          ['cellulare', 'Cellulare', 'tel'],
                        ] as const).map(([field, label, type]) => (
                          <div key={field} className="space-y-1">
                            <label className="text-xs font-medium text-muted-foreground">{label}</label>
                            <Input
                              type={type}
                              value={subject[field]}
                              placeholder={label}
                              onChange={event => updateContactSubject(document.id, index, { [field]: event.target.value })}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => addContactSubject(document.id)}
                >
                  <PlusCircle className="w-3.5 h-3.5" /> Aggiungi altro soggetto
                </Button>
                <div>
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={isSaving}
                    onClick={() => saveStructuredRequirement(document)}
                  >
                    {isSaving
                      ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Salvataggio...</>
                      : <><Save className="w-3.5 h-3.5" /> {isSaved ? 'Aggiorna contatti' : 'Salva contatti'}</>
                    }
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}

        <Card id="documenti-richiesti" className="scroll-mt-24 border-border">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Upload className="w-4 h-4 text-primary" />
              Carica i tuoi Documenti
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              Carica i file richiesti per ogni voce oppure aggiungi un documento libero.
            </p>
          </CardHeader>
          <CardContent className="pb-4 space-y-3">
            {documents.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                Nessun documento richiesto al momento.
              </p>
            ) : uploadDocuments.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                Nessun altro documento da caricare.
              </p>
            ) : (
              <div className="space-y-2">
                {uploadDocuments.map(doc => {
                  const isLoading = uploadingDoc === doc.id;
                  const isUploaded = doc.status === 'caricato' || doc.status === 'approvato';
                  return (
                    <div
                      key={doc.id}
                      className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5"
                    >
                      {/* Nome documento */}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">
                          {doc.nome}
                          {doc.obbligatorio && (
                            <span className="ml-1 text-red-500 text-xs">*</span>
                          )}
                        </p>
                      </div>

                      {/* Badge stato */}
                      {isUploaded ? (
                        <Badge className="bg-green-100 text-green-700 border-green-200 text-xs shrink-0">
                          <CheckCircle2 className="w-3 h-3 mr-1" /> Caricato
                        </Badge>
                      ) : (
                        <Badge className="bg-amber-100 text-amber-700 border-amber-200 text-xs shrink-0">
                          <Clock className="w-3 h-3 mr-1" /> In attesa
                        </Badge>
                      )}

                      {/* Pulsante Carica */}
                      <div className="shrink-0">
                        <input
                          type="file"
                          ref={el => { fileInputRefs.current[`quick_${doc.id}`] = el; }}
                          className="hidden"
                          accept={DOCUMENT_FILE_ACCEPT}
                          onChange={e => handleFileSelect(doc.id, e)}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs gap-1"
                          disabled={isLoading}
                          onClick={() => fileInputRefs.current[`quick_${doc.id}`]?.click()}
                        >
                          {isLoading ? (
                            <><Loader2 className="w-3 h-3 animate-spin" /> Carico...</>
                          ) : (
                            <><Upload className="w-3 h-3" /> Carica</>
                          )}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Separatore */}
            <div className="border-t border-border pt-3 mt-1">
              <p className="text-xs text-muted-foreground mb-2">
                Hai altri documenti rilevanti? Caricali liberamente:
              </p>
              <input
                type="file"
                ref={freeUploadRef}
                className="hidden"
                accept={DOCUMENT_FILE_ACCEPT}
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) handleFreeDocUpload(f);
                  e.target.value = '';
                }}
              />
              <Button
                variant="outline"
                className="w-full gap-2 border-dashed"
                disabled={uploadingFreeDoc}
                onClick={() => freeUploadRef.current?.click()}
              >
                {uploadingFreeDoc ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /> Caricamento in corso...</>
                ) : (
                  <><PlusCircle className="w-4 h-4" /> Carica documento libero</>
                )}
              </Button>
              <p className="text-xs text-muted-foreground text-center mt-1">
                PDF, Word (.doc, .docx), Excel (.xls, .xlsx), XBRL/XML, immagini, ZIP — max 30 MB. Gli ZIP restano allegati, senza estrazione automatica.
              </p>
            </div>
          </CardContent>
        </Card>
        </fieldset>

        {/* Footer note */}
        <div className="text-center text-xs text-muted-foreground pb-4">
          <p>Per assistenza contatta il tuo agente finanziario.</p>
          <p className="mt-1">Codice pratica: <code className="font-mono bg-muted px-1 rounded">{practice.numero_pratica}</code></p>
        </div>
      </main>
    </div>
  );
}
