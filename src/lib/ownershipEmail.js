// Renderer privo di dipendenze browser. Non accetta HTML, URL o file remoti.
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
})[character]);

export function validateOwnershipEmail(snapshot, clientId) {
  const fail = () => { throw new Error('Partecipogramma non valido o non riferito al cliente della pratica. Aggiorna la pagina e riprova. Nessuna email inviata.'); };
  const text = (value, max = 600) => typeof value === 'string' && value.length <= max;
  if (!snapshot || snapshot.version !== 1 || snapshot.client_id !== clientId
    || !text(snapshot.generated_at, 40) || !Number.isFinite(Date.parse(snapshot.generated_at))
    || !Array.isArray(snapshot.companies) || snapshot.companies.length < 1 || snapshot.companies.length > 100
    || !Array.isArray(snapshot.warnings) || snapshot.warnings.length > 200
    || !snapshot.warnings.every(value => text(value, 2000))
    || JSON.stringify(snapshot).length > 200000) fail();
  if (snapshot.companies.filter(company => company?.is_client === true).length !== 1) fail();
  for (const company of snapshot.companies) {
    if (!company || !text(company.name) || !company.name.trim()
      || !text(company.identifier, 40) || typeof company.is_client !== 'boolean'
      || !text(company.source_name) || !text(company.source_date, 40)
      || !Array.isArray(company.shareholders) || company.shareholders.length > 200
      || !Array.isArray(company.administrators) || company.administrators.length > 100) fail();
    for (const shareholder of company.shareholders) {
      if (!shareholder || !text(shareholder.name) || !text(shareholder.identifier, 40)
        || !text(shareholder.percentage, 80) || typeof shareholder.calculated !== 'boolean') fail();
    }
    for (const administrator of company.administrators) {
      if (!administrator || !text(administrator.name) || !text(administrator.role)) fail();
    }
  }
  return snapshot;
}

const dateLabel = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }) : 'n.d.';
const percentageLabel = value => {
  if (!value.trim()) return 'Quota n.d.';
  const number = Number(value.trim().replace(/%$/, '').trim().replace(',', '.'));
  return Number.isFinite(number) && number >= 0 && number <= 100
    ? number.toLocaleString('it-IT', { maximumFractionDigits: 4 }) + '%'
    : 'Quota n.d.';
};

export function renderOwnershipEmail(snapshot) {
  const companies = [...snapshot.companies].sort((left, right) => Number(right.is_client) - Number(left.is_client));
  const cards = companies.map(company => {
    const shareholders = company.shareholders.map(shareholder =>
      '<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">'
      + escape(shareholder.name) + (shareholder.identifier ? '<br><small>C.F. ' + escape(shareholder.identifier) + '</small>' : '')
      + '</td><td style="padding:6px 10px;text-align:right;border-bottom:1px solid #e2e8f0;">'
      + escape(percentageLabel(shareholder.percentage)) + (shareholder.calculated ? '*' : '') + '</td></tr>').join('');
    const administrators = company.administrators.map(administrator =>
      '<tr><td style="padding:6px 10px;">' + escape(administrator.name)
      + '</td><td style="padding:6px 10px;">' + escape(administrator.role) + '</td></tr>').join('');
    return '<div style="margin:14px 0;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;">'
      + '<div style="padding:10px;background:#eff6ff;"><strong>' + escape(company.name) + '</strong>'
      + (company.is_client ? ' — Società della pratica' : '')
      + '<br><small>C.F./P.IVA: ' + escape(company.identifier || 'n.d.') + '</small></div>'
      + '<p style="padding:0 10px;font-size:11px;color:#64748b;">'
      + (company.source_name ? 'Fonte: ' + escape(company.source_name) + ' · Data visura: ' + escape(dateLabel(company.source_date))
        : 'Visura non disponibile: dati anagrafici, se presenti; compagine non verificata da una visura.') + '</p>'
      + '<p style="margin:8px 10px;font-weight:bold;">Soci e quote</p>'
      + (shareholders ? '<table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr><th style="text-align:left;padding:6px 10px;">Socio / società partecipante</th><th style="text-align:right;padding:6px 10px;">Quota</th></tr></thead><tbody>' + shareholders + '</tbody></table>'
        : '<p style="padding:0 10px;font-size:12px;">Soci non rilevati: non equivale ad assenza di soci.</p>')
      + '<p style="margin:12px 10px 4px;font-weight:bold;">Amministratori</p>'
      + (administrators ? '<table style="width:100%;border-collapse:collapse;font-size:12px;"><tbody>' + administrators + '</tbody></table>'
        : '<p style="padding:0 10px;font-size:12px;">Amministratori non rilevati.</p>') + '</div>';
  }).join('');
  const warnings = snapshot.warnings.length
    ? '<div style="padding:10px;background:#fffbeb;font-size:12px;"><strong>Avvisi e dati da verificare</strong><ul>'
      + snapshot.warnings.map(warning => '<li>' + escape(warning) + '</li>').join('') + '</ul></div>' : '';
  return '<h3 style="color:#1e3a5f;margin-top:28px;border-bottom:2px solid #e2e8f0;padding-bottom:6px;">Partecipogramma societario completo</h3>'
    + '<p style="font-size:12px;">Società, soci e organi amministrativi ricostruiti dalle visure disponibili al '
    + escape(dateLabel(snapshot.generated_at)) + '.</p>' + cards + warnings
    + '<p style="font-size:11px;color:#64748b;">* Percentuale calcolata da quote nominali e capitale della stessa visura, con totale verificato. '
    + 'Le informazioni descrivono le fonti e le relative date; non attestano lo stato societario attuale. '
    + 'Le società senza collegamento documentato restano separate e sono segnalate negli avvisi.</p>';
}
