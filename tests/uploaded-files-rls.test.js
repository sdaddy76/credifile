/**
 * Test RLS su PostgreSQL isolato (PGlite); non usa né modifica Supabase.
 * Eseguire con node --test tests/uploaded-files-rls.test.js.
 * Richiede @electric-sql/pglite, anche tramite PGLITE_MODULE (percorso assoluto
 * di dist/index.js in un'installazione temporanea esterna al repository).
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.PGLITE_MODULE;
const { PGlite } = await import(modulePath ? pathToFileURL(modulePath).href : '@electric-sql/pglite');
const migration = await readFile(new URL(
  '../supabase/migrations/20261214120000_uploaded_files_practice_reports_rls.sql',
  import.meta.url,
), 'utf8');

const owner = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const admin = '00000000-0000-0000-0000-000000000003';
const practice = '10000000-0000-0000-0000-000000000001';
const inaccessible = '10000000-0000-0000-0000-000000000002';
const document = '20000000-0000-0000-0000-000000000001';
const otherDocument = '20000000-0000-0000-0000-000000000002';

const setup = `
  CREATE ROLE authenticated;
  CREATE ROLE anon;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE TABLE public.practices (id uuid PRIMARY KEY, created_by uuid);
  CREATE TABLE public.practice_documents (id uuid PRIMARY KEY, practice_id uuid REFERENCES public.practices);
  CREATE TABLE public.uploaded_files (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    practice_id uuid REFERENCES public.practices,
    practice_document_id uuid REFERENCES public.practice_documents,
    nome_file text NOT NULL DEFAULT 'report.pdf'
  );
  CREATE FUNCTION public.can_access_practice(p public.practices) RETURNS boolean
    LANGUAGE sql STABLE AS
    $$ SELECT auth.uid() = '${admin}'::uuid OR p.created_by = auth.uid() $$;
  INSERT INTO public.practices VALUES ('${practice}', '${owner}'), ('${inaccessible}', '${other}');
  INSERT INTO public.practice_documents VALUES ('${document}', '${practice}'), ('${otherDocument}', '${inaccessible}');
  GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
  GRANT SELECT ON public.practices, public.practice_documents TO authenticated, anon;
  GRANT SELECT, INSERT, DELETE ON public.uploaded_files TO authenticated, anon;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, anon;
  ALTER TABLE public.uploaded_files ENABLE ROW LEVEL SECURITY;
  CREATE POLICY uf_insert ON public.uploaded_files FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.practice_documents pd JOIN public.practices p ON p.id = pd.practice_id
      WHERE pd.id = uploaded_files.practice_document_id AND public.can_access_practice(p.*))
  );
  CREATE POLICY client_portal_read_files ON public.uploaded_files FOR SELECT TO anon
    USING (practice_document_id IS NOT NULL);
  CREATE POLICY client_portal_insert_files ON public.uploaded_files FOR INSERT TO anon
    WITH CHECK (practice_document_id IS NOT NULL);
`;

test('archiviazione report e isolamento RLS delle pratiche', async (t) => {
  const db = new PGlite();
  await db.exec(setup);
  const anonymousPolicies = (await db.query(
    "SELECT policyname, roles, cmd, qual, with_check FROM pg_policies WHERE tablename = 'uploaded_files' AND policyname LIKE 'client_portal_%' ORDER BY policyname",
  )).rows;
  const login = async (uid = owner, role = 'authenticated') => {
    await db.exec(`RESET ROLE; SET request.jwt.claim.sub = '${uid}'; SET ROLE ${role};`);
  };
  const insert = (practiceId, documentId = null) => db.query(
    'INSERT INTO public.uploaded_files (practice_id, practice_document_id) VALUES ($1, $2) RETURNING id',
    [practiceId, documentId],
  );
  const denied = (operation) => assert.rejects(operation, (error) => error.code === '42501');
  try {
    await t.test('riproduce il blocco della policy originale', async () => {
      await login();
      await denied(() => insert(practice));
    });

    await db.exec('RESET ROLE');
    await db.exec(migration);
    await t.test('migrazione idempotente e policy anonime invariate', async () => {
      await db.exec(migration);
      const result = await db.query("SELECT policyname FROM pg_policies WHERE tablename = 'uploaded_files' ORDER BY policyname");
      assert.deepEqual(result.rows.map((row) => row.policyname), [
        'client_portal_insert_files', 'client_portal_read_files', 'uf_delete', 'uf_insert', 'uf_select',
      ]);
      assert.deepEqual((await db.query(
        "SELECT policyname, roles, cmd, qual, with_check FROM pg_policies WHERE tablename = 'uploaded_files' AND policyname LIKE 'client_portal_%' ORDER BY policyname",
      )).rows, anonymousPolicies);
    });
    await t.test('utente autorizzato inserisce e legge il report libero con RETURNING', async () => {
      await login();
      assert.equal((await insert(practice)).rows.length, 1);
      assert.equal((await db.query('SELECT id FROM public.uploaded_files')).rows.length, 1);
    });
    await t.test('super admin archivia il report senza un documento checklist', async () => {
      await login(admin);
      assert.equal((await insert(inaccessible)).rows.length, 1);
    });
    await t.test('mantiene upload checklist e vecchi file senza practice_id', async () => {
      await login();
      assert.equal((await insert(practice, document)).rows.length, 1);
      assert.equal((await insert(null, document)).rows.length, 1);
    });
    await t.test('rifiuta report di altra pratica e riferimenti mancanti', async () => {
      await denied(() => insert(inaccessible));
      await denied(() => insert(null));
      await denied(() => insert('10000000-0000-0000-0000-000000000099'));
    });
    await t.test('rifiuta riferimenti documento/pratica incoerenti anche per super admin', async () => {
      await denied(() => insert(practice, otherDocument));
      await login(admin);
      await denied(() => insert(practice, otherDocument));
      await denied(() => insert(inaccessible, document));
      await denied(() => insert(practice, '20000000-0000-0000-0000-000000000099'));
    });
    await t.test('altro utente non legge né elimina report della prima pratica', async () => {
      await login(other);
      const visible = await db.query('SELECT practice_id FROM public.uploaded_files');
      assert.equal(visible.rows.length, 1);
      assert.equal(visible.rows[0].practice_id, inaccessible);
      assert.equal((await db.query('DELETE FROM public.uploaded_files WHERE practice_id = $1 RETURNING id', [practice])).rows.length, 0);
    });
    await t.test('utente autorizzato elimina il report libero', async () => {
      await login();
      assert.equal((await db.query('DELETE FROM public.uploaded_files WHERE practice_id = $1 AND practice_document_id IS NULL RETURNING id', [practice])).rows.length, 1);
    });
    await t.test('anonimo non inserisce né vede i report liberi', async () => {
      await login('', 'anon');
      await denied(() => insert(practice));
      assert.equal((await db.query('SELECT id FROM public.uploaded_files WHERE practice_document_id IS NULL')).rows.length, 0);
    });
    await t.test('elimina policy permissive obsolete basate soltanto sul ruolo', async () => {
      await db.exec(`RESET ROLE;
        CREATE POLICY uploaded_files_signal_authenticated_select ON public.uploaded_files
          FOR SELECT TO authenticated USING (true);
        CREATE POLICY uploaded_files_signal_authenticated_insert ON public.uploaded_files
          FOR INSERT TO authenticated WITH CHECK (true);`);
      await db.exec(migration);
      await login();
      await denied(() => insert(inaccessible));
      assert.equal((await db.query('SELECT id FROM public.uploaded_files WHERE practice_id = $1', [inaccessible])).rows.length, 0);
    });
  } finally {
    await db.close();
  }
});
