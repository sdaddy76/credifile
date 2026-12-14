-- I report generati sono documenti liberi: practice_document_id è NULL.
-- Mantiene l'autorizzazione della pratica e, per i documenti della checklist,
-- verifica che i due riferimenti non indichino pratiche differenti.
-- Non modifica dati, policy anonime, storage o can_access_practice.
BEGIN;

-- Le policy permissive si combinano con OR. Le vecchie policy basate solo
-- sul ruolo, se presenti, aggirerebbero il controllo sulla singola pratica.
DROP POLICY IF EXISTS uploaded_files_signal_authenticated_select ON public.uploaded_files;
DROP POLICY IF EXISTS uploaded_files_signal_authenticated_insert ON public.uploaded_files;

DROP POLICY IF EXISTS uf_select ON public.uploaded_files;
CREATE POLICY uf_select ON public.uploaded_files
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.practices p
      WHERE public.can_access_practice(p.*)
        AND (
          (uploaded_files.practice_document_id IS NULL AND p.id = uploaded_files.practice_id)
          OR (
            uploaded_files.practice_document_id IS NOT NULL
            AND (uploaded_files.practice_id IS NULL OR uploaded_files.practice_id = p.id)
            AND EXISTS (
              SELECT 1 FROM public.practice_documents pd
              WHERE pd.id = uploaded_files.practice_document_id AND pd.practice_id = p.id
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS uf_insert ON public.uploaded_files;
CREATE POLICY uf_insert ON public.uploaded_files
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.practices p
      WHERE public.can_access_practice(p.*)
        AND (
          (uploaded_files.practice_document_id IS NULL AND p.id = uploaded_files.practice_id)
          OR (
            uploaded_files.practice_document_id IS NOT NULL
            AND (uploaded_files.practice_id IS NULL OR uploaded_files.practice_id = p.id)
            AND EXISTS (
              SELECT 1 FROM public.practice_documents pd
              WHERE pd.id = uploaded_files.practice_document_id AND pd.practice_id = p.id
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS uf_delete ON public.uploaded_files;
CREATE POLICY uf_delete ON public.uploaded_files
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.practices p
      WHERE public.can_access_practice(p.*)
        AND (
          (uploaded_files.practice_document_id IS NULL AND p.id = uploaded_files.practice_id)
          OR (
            uploaded_files.practice_document_id IS NOT NULL
            AND (uploaded_files.practice_id IS NULL OR uploaded_files.practice_id = p.id)
            AND EXISTS (
              SELECT 1 FROM public.practice_documents pd
              WHERE pd.id = uploaded_files.practice_document_id AND pd.practice_id = p.id
            )
          )
        )
    )
  );

COMMIT;
