// @ts-check
// Accès à l'API JSON (/api). Toute erreur est une ApiError : status 0 = réseau injoignable.

export class ApiError extends Error {
  /** @param {number} status @param {string} code @param {Record<string, any>} [details] reste du corps d'erreur (message, current, incoming, retryAfter…) */
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details || {};
  }
}

/** @type {(() => void) | null} */
let unauthorized = null;

/** Appelé quand une route organisateur répond 401 (session expirée). @param {(() => void) | null} fn */
export function onUnauthorized(fn) { unauthorized = fn; }

/**
 * @param {string} method @param {string} path
 * @param {{ json?: unknown, raw?: Blob, headers?: Record<string, string> }} [opts] json : corps JSON ; raw : octets bruts
 * @returns {Promise<any>}
 */
async function call(method, path, opts = {}) {
  /** @type {RequestInit} */
  const init = { method, cache: 'no-store', credentials: 'same-origin', headers: { ...opts.headers } };
  if (opts.json !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.json);
  } else if (opts.raw) {
    init.body = opts.raw;
  }
  let res;
  try {
    res = await fetch('/api' + path, init);
  } catch {
    throw new ApiError(0, 'network');
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* corps vide ou non JSON */ }
    if (res.status === 401 && path.startsWith('/admin/') && unauthorized) unauthorized();
    const { error, ...details } = data && typeof data === 'object' ? data : { error: undefined };
    throw new ApiError(res.status, typeof error === 'string' ? error : 'http_' + res.status, details);
  }
  try { return await res.json(); } catch { return null; }
}

/** @param {string | number} x */
const seg = (x) => encodeURIComponent(String(x));

// Taille maximale d'un fichier importé (contrat de l'API : 413 au-delà).
export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
// Longueur maximale d'un titre de compétition (contrat de l'API : 400 au-delà).
export const TITLE_MAX = 120;

export const api = {
  // Organisateur
  me: () => call('GET', '/auth/me'),
  /** @param {string} username @param {string} password */
  login: (username, password) => call('POST', '/auth/login', { json: { username, password } }),
  logout: () => call('POST', '/auth/logout', { json: {} }),
  competitions: () => call('GET', '/admin/competitions'),
  /** @param {string} title */
  createCompetition: (title) => call('POST', '/admin/competitions', { json: { title } }),
  /** @param {number} id @param {{ title?: string, closed?: boolean }} patch */
  patchCompetition: (id, patch) => call('PATCH', '/admin/competitions/' + seg(id), { json: patch }),
  /** @param {number} id */
  deleteCompetition: (id) => call('DELETE', '/admin/competitions/' + seg(id), { json: {} }),
  /** Fichier XML envoyé tel quel (octets bruts). @param {number} id @param {File} file @param {boolean} force */
  importFile: (id, file, force) => call('POST', '/admin/competitions/' + seg(id) + '/import' + (force ? '?force=1' : ''), {
    raw: file, headers: { 'Content-Type': 'application/xml', 'X-File-Name': encodeURIComponent(file.name) },
  }),

  // Page publique d'une compétition (appareil anonyme)
  /** @param {string} slug */
  competition: (slug) => call('GET', '/c/' + seg(slug)),
  /** @param {string} slug @param {{ participants: string[], clubs: string[] }} followed */
  putFollows: (slug, followed) => call('PUT', '/c/' + seg(slug) + '/follows', { json: followed }),

  // Notifications de cet appareil (voir push.js)
  pushKey: () => call('GET', '/push/key'),
  /** @param {PushSubscriptionJSON} sub */
  pushSubscribe: (sub) => call('POST', '/push/subscribe', { json: sub }),
  /** @param {string} endpoint */
  pushUnsubscribe: (endpoint) => call('POST', '/push/unsubscribe', { json: { endpoint } }),
  /** @param {string} endpoint @returns {Promise<{ result: 'sent' | 'gone' | 'failed' }>} */
  pushTest: (endpoint) => call('POST', '/push/test', { json: { endpoint } }),
};

/** Message lisible d'une erreur d'API. @param {unknown} e */
export function errorText(e) {
  if (!(e instanceof ApiError)) return 'Erreur inattendue.';
  switch (e.code) {
    case 'network': return 'Serveur injoignable. Vérifier la connexion.';
    case 'invalid_credentials': return 'Nom d’utilisateur ou mot de passe incorrect.';
    case 'too_many_attempts': return 'Trop de tentatives. Réessayer dans ' + (e.details.retryAfter || 'quelques') + ' s.';
    case 'unauthorized': return 'Session expirée. Se reconnecter.';
    case 'payload_too_large': return 'Fichier trop volumineux (8 Mo maximum).';
    case 'invalid_xml': return 'Fichier XML illisible' + (e.details.message ? ' : ' + e.details.message : '.');
    case 'unsupported_format': return 'Format non reconnu' + (e.details.message ? ' : ' + e.details.message : '.');
    case 'closed': return 'Compétition clôturée : la rouvrir pour importer.';
    case 'not_found': return 'Introuvable.';
    case 'push_unavailable': return 'Notifications indisponibles sur ce serveur.';
    default: return e.status >= 500 ? 'Erreur du serveur. Réessayer.' : 'Requête refusée (' + e.code + ').';
  }
}
