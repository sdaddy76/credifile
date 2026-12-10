const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://fhieppjqlefdlanvrpik.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const STAFF_WRITE_ROLES = new Set(['super_admin', 'agente', 'consulente']);
const STAFF_READ_ROLES = new Set([...STAFF_WRITE_ROLES, 'supervisore_segreteria', 'segnalatore']);

function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function text(value, maxLength, nullable = true) {
  if (value == null || value === '') {
    if (!nullable) throw new Error('Ente obbligatorio');
    return null;
  }
  if (typeof value !== 'string') throw new Error('Campo testuale non valido');
  const normalized = value.trim();
  if (!nullable && !normalized) throw new Error('Ente obbligatorio');
  if (normalized.length > maxLength) throw new Error('Testo troppo lungo');
  return normalized || null;
}

function amount(value, field) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 999999999999.99) {
    throw new Error(`Importo non valido: ${field}`);
  }
  return Math.round((parsed + Number.EPSILON) * 100) / 100;
}

function positiveInteger(value, field) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1000000) {
    throw new Error(`Numero non valido: ${field}`);
  }
  return parsed;
}

function makePayload(input, userId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Dati rateizzazione non validi');
  }
  const periodicita = input.periodicita || 'mensile';
  const stato = input.stato || 'attiva';
  if (!['mensile', 'bimestrale', 'trimestrale', 'semestrale', 'annuale', 'altra'].includes(periodicita)) {
    throw new Error('Periodicità non valida');
  }
  if (!['attiva', 'saldata', 'sospesa', 'decaduta'].includes(stato)) {
    throw new Error('Stato non valido');
  }
  const prossimaScadenza = input.prossima_scadenza || null;
  if (prossimaScadenza && (typeof prossimaScadenza !== 'string'
    ||
    !/^\d{4}-\d{2}-\d{2}$/.test(prossimaScadenza)
    || new Date(`${prossimaScadenza}T00:00:00.000Z`).toISOString().slice(0, 10) !== prossimaScadenza
  )) {
    throw new Error('Data di scadenza non valida');
  }
  const rateTotali = positiveInteger(input.rate_totali, 'rate totali');
  const ratePagate = positiveInteger(input.rate_pagate, 'rate pagate');
  if (rateTotali != null && ratePagate != null && ratePagate > rateTotali) {
    throw new Error('Le rate pagate non possono superare le rate totali');
  }
  return {
    ente: text(input.ente, 160, false),
    riferimento: text(input.riferimento, 160),
    importo_originario: amount(input.importo_originario, 'originario'),
    debito_residuo: amount(input.debito_residuo, 'residuo'),
    importo_rata: amount(input.importo_rata, 'rata'),
    periodicita,
    rate_totali: rateTotali,
    rate_pagate: ratePagate,
    prossima_scadenza: prossimaScadenza,
    stato,
    note: text(input.note, 2000),
    ordinamento: positiveInteger(input.ordinamento ?? 0, 'ordinamento') ?? 0,
    ...(userId ? { created_by: userId } : {}),
  };
}

async function rest(path, options = {}) {
  if (!SUPABASE_SERVICE_KEY) throw new Error('Configurazione server Supabase mancante');
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const body = await response.text();
  let data = null;
  try { data = body ? JSON.parse(body) : null; } catch { data = body; }
  return { ok: response.ok, status: response.status, data };
}

async function getStaffContext(req, practiceId) {
  const authorization = req.headers?.authorization || req.headers?.Authorization || '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || !SUPABASE_SERVICE_KEY) return null;

  const authResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${token}`,
    },
  });
  if (!authResponse.ok) return null;
  const user = await authResponse.json();
  if (!isUuid(user?.id)) return null;

  const profileResponse = await rest(
    `admin_profiles?id=eq.${encodeURIComponent(user.id)}&select=id,ruolo&limit=1`
  );
  const profile = Array.isArray(profileResponse.data) ? profileResponse.data[0] : null;
  if (!profile || !STAFF_READ_ROLES.has(profile.ruolo)) return null;

  const practiceResponse = await rest(
    `practices?id=eq.${encodeURIComponent(practiceId)}&select=id,created_by,assigned_to&limit=1`
  );
  const practice = Array.isArray(practiceResponse.data) ? practiceResponse.data[0] : null;
  if (!practice) return null;

  let hasPracticeAccess = profile.ruolo === 'super_admin'
    || practice.created_by === user.id
    || practice.assigned_to === user.id;
  if (!hasPracticeAccess && profile.ruolo === 'supervisore_segreteria' && practice.created_by) {
    const assignmentResponse = await rest(
      `segreteria_agent_assignments?segreteria_user_id=eq.${encodeURIComponent(user.id)}`
      + `&agent_user_id=eq.${encodeURIComponent(practice.created_by)}&select=segreteria_user_id&limit=1`
    );
    hasPracticeAccess = Array.isArray(assignmentResponse.data) && assignmentResponse.data.length > 0;
  }
  return hasPracticeAccess ? { userId: user.id, role: profile.ruolo } : null;
}

async function getClientContext(practiceId, body, query, headers = {}) {
  const accessCode = body.access_code ?? query.access_code ?? headers['x-practice-access-code'];
  const email = String(
    body.email_cliente ?? query.email_cliente ?? headers['x-client-email'] ?? ''
  ).trim().toLowerCase();
  if (!accessCode || typeof accessCode !== 'string' || accessCode.length > 256
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;

  const filters = [
    `practice_id=eq.${encodeURIComponent(practiceId)}`,
    `codice=eq.${encodeURIComponent(accessCode)}`,
  ];
  filters.push(`email_cliente=eq.${encodeURIComponent(email)}`);
  filters.push('select=id,privacy_consent_accepted_at,scadenza', 'limit=1');
  const response = await rest(`practice_access_codes?${filters.join('&')}`);
  const access = Array.isArray(response.data) ? response.data[0] : null;
  if (!response.ok || !access) return null;
  if (access.scadenza && new Date(access.scadenza).getTime() <= Date.now()) return null;
  return { privacyAccepted: Boolean(access.privacy_consent_accepted_at) };
}

function reply(res, status, payload) {
  return res.status(status).json(payload);
}

function isInstallmentTableMissing(result) {
  const code = result?.data?.code;
  const message = String(result?.data?.message ?? result?.data?.hint ?? '');
  return ['42P01', 'PGRST205'].includes(code)
    || (result?.status === 404 && message.includes('practice_installments'));
}

function reportDatabaseError(res, result, action) {
  if (isInstallmentTableMissing(result)) {
    return reply(res, 503, {
      code: 'schema_not_ready',
      error: 'La sezione Rateizzazioni non è ancora attiva: il database deve essere predisposto. Riprova più tardi.',
    });
  }
  console.error(`${action} non riuscita:`, result.status);
  return reply(res, 500, { error: action });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Authorization, X-Practice-Access-Code, X-Client-Email');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Practice-Access-Code, X-Client-Email');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) {
    return reply(res, 405, { error: 'Metodo non supportato' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const query = req.query ?? {};
  const practiceId = body.practice_id ?? query.practice_id;
  if (!isUuid(practiceId)) return reply(res, 400, { error: 'Pratica non valida' });

  try {
    const staff = await getStaffContext(req, practiceId);
    const client = staff ? null : await getClientContext(practiceId, body, query, req.headers);
    if (!staff && !client) return reply(res, 403, { error: 'Accesso alla pratica non autorizzato' });
    if (client && !client.privacyAccepted) {
      return reply(res, 412, { error: 'Accetta prima l’autorizzazione privacy della pratica' });
    }
    const isWrite = req.method !== 'GET';
    if (isWrite && staff && !STAFF_WRITE_ROLES.has(staff.role)) {
      return reply(res, 403, { error: 'Permessi insufficienti per modificare le rateizzazioni' });
    }
    if (req.method === 'GET') {
      const response = await rest(
        `practice_installments?practice_id=eq.${encodeURIComponent(practiceId)}&select=*`
        + '&order=ordinamento.asc,created_at.asc'
      );
      if (!response.ok) {
        return reportDatabaseError(res, response, 'Errore caricamento rateizzazioni');
      }
      return reply(res, 200, { success: true, installments: response.data ?? [] });
    }

    if (req.method === 'POST') {
      const payload = makePayload(body.installment, staff?.userId);
      const response = await rest('practice_installments', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ ...payload, practice_id: practiceId }),
      });
      if (!response.ok) {
        return reportDatabaseError(res, response, 'Errore salvataggio rateizzazione');
      }
      return reply(res, 201, { success: true, installment: response.data?.[0] ?? null });
    }

    const installmentId = body.id ?? query.id;
    if (!isUuid(installmentId)) return reply(res, 400, { error: 'Rateizzazione non valida' });
    const recordQuery = `id=eq.${encodeURIComponent(installmentId)}&practice_id=eq.${encodeURIComponent(practiceId)}`;

    if (req.method === 'PATCH') {
      const payload = makePayload(body.installment, staff?.userId);
      delete payload.created_by;
      payload.updated_at = new Date().toISOString();
      const response = await rest(`practice_installments?${recordQuery}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        return reportDatabaseError(res, response, 'Errore aggiornamento rateizzazione');
      }
      if (!Array.isArray(response.data) || response.data.length === 0) {
        return reply(res, 404, { error: 'Rateizzazione non trovata' });
      }
      return reply(res, 200, { success: true, installment: response.data[0] });
    }

    const response = await rest(`practice_installments?${recordQuery}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) {
      return reportDatabaseError(res, response, 'Errore eliminazione rateizzazione');
    }
    if (!Array.isArray(response.data) || response.data.length === 0) {
      return reply(res, 404, { error: 'Rateizzazione non trovata' });
    }
    return reply(res, 200, { success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Richiesta non valida';
    return reply(res, 400, { error: message });
  }
}
