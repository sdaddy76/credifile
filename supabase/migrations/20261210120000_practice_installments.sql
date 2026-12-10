-- Rateizzazioni previdenziali/fiscali e verso altri enti.
-- L'accesso passa dall'API server-side, che verifica il ruolo e l'accesso
-- alla pratica per il personale oppure il codice/email del cliente.
CREATE TABLE IF NOT EXISTS public.practice_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
  ente text NOT NULL CHECK (char_length(trim(ente)) BETWEEN 1 AND 160),
  riferimento text,
  importo_originario numeric(14, 2) CHECK (importo_originario IS NULL OR importo_originario >= 0),
  debito_residuo numeric(14, 2) CHECK (debito_residuo IS NULL OR debito_residuo >= 0),
  importo_rata numeric(14, 2) CHECK (importo_rata IS NULL OR importo_rata >= 0),
  periodicita text NOT NULL DEFAULT 'mensile'
    CHECK (periodicita IN ('mensile', 'bimestrale', 'trimestrale', 'semestrale', 'annuale', 'altra')),
  rate_totali integer CHECK (rate_totali IS NULL OR rate_totali >= 0),
  rate_pagate integer CHECK (rate_pagate IS NULL OR rate_pagate >= 0),
  prossima_scadenza date,
  stato text NOT NULL DEFAULT 'attiva'
    CHECK (stato IN ('attiva', 'saldata', 'sospesa', 'decaduta')),
  note text,
  ordinamento integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    rate_totali IS NULL OR rate_pagate IS NULL OR rate_pagate <= rate_totali
  )
);

CREATE INDEX IF NOT EXISTS idx_practice_installments_practice_order
  ON public.practice_installments (practice_id, ordinamento, created_at);

ALTER TABLE public.practice_installments ENABLE ROW LEVEL SECURITY;

-- Non concedere accesso diretto ai client: tutte le operazioni passano
-- dall'API con verifica esplicita delle credenziali e dell'associazione.
REVOKE ALL ON TABLE public.practice_installments FROM anon, authenticated;
GRANT ALL ON TABLE public.practice_installments TO service_role;
