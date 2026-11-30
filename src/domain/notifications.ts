import type { CompetitionEvent } from './events.ts';

// Notifications Web Push : contenu envoyé au service worker, contrôle des abonnements fournis par le navigateur.

// tag : une notification de même tag remplace la précédente sur l'appareil. open : page ouverte au toucher (chemin du site), ou null.
export type NotifPayload = { title: string; body: string; tag: string; open: string | null };

// Notification d'un événement ; slug : celui de l'épreuve, dont la page publique s'ouvre au toucher.
export function eventPayload(slug: string, event: { key: string; title: string; body: string }): NotifPayload {
  return { title: event.title, body: event.body, tag: `${slug}:${event.key}`, open: `/e/${slug}` };
}

// À partir de ce nombre d'événements d'un même import pour un appareil, une seule notification de synthèse.
export const DIGEST_FROM = 4;

const DIGEST_TEXT: Record<CompetitionEvent['type'], string> = {
  poule: 'poules publiées', 'poule-terminee': 'poules terminées', 'classement-poules': 'classement des poules', match: 'matchs annoncés',
  resultat: 'résultats de tableau', classement: 'classement final', arbitre: "affectations d'arbitres",
};

// Synthèse : « 12 mises à jour : poules publiées ». Tag = slug de l'épreuve : une synthèse remplace la précédente de l'épreuve.
export function digestPayload(slug: string, title: string, events: readonly { type: CompetitionEvent['type'] }[]): NotifPayload {
  const kinds = [...new Set(events.map((e) => DIGEST_TEXT[e.type]))];
  return { title, body: `${events.length} mises à jour : ${kinds.join(', ')}`, tag: slug, open: `/e/${slug}` };
}

// Extrait d'une annonce dans la notification ; le texte entier est sur la page de la compétition.
export const ANNOUNCEMENT_PUSH_CHARS = 300;

// Annonce de l'organisateur ; slug : celui de la compétition (regroupement), dont la page publique s'ouvre au toucher.
export function announcementPayload(slug: string, a: { id: number; title: string; body: string }): NotifPayload {
  const chars = [...a.body];
  const body = chars.length > ANNOUNCEMENT_PUSH_CHARS ? `${chars.slice(0, ANNOUNCEMENT_PUSH_CHARS - 1).join('').trimEnd()}…` : a.body;
  return { title: a.title, body, tag: `${slug}:annonce:${a.id}`, open: `/c/${slug}` };
}

export const TEST_PAYLOAD: NotifPayload = { title: 'Notifications activées', body: 'Les prochaines arriveront ici.', tag: 'test', open: null };

// Services push des navigateurs (Chrome/Android et dérivés, Safari/iOS, Firefox, Edge). Le serveur poste vers l'endpoint
// fourni par le client : hors de ces domaines, ce serait une requête vers n'importe quelle adresse (réseau interne compris).
const PUSH_HOSTS = ['.googleapis.com', '.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com'];

export function isPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === ''
    && PUSH_HOSTS.some((h) => `.${url.hostname}`.endsWith(h));
}

// Clés du navigateur (base64url sans remplissage) : p256dh = point P-256 non compressé (65 octets), auth = 16 octets.
export function isPushKeys(p256dh: string, auth: string): boolean {
  const bytes = (s: string) => (/^[A-Za-z0-9_-]+$/.test(s) ? Buffer.from(s, 'base64url') : null);
  const p = bytes(p256dh);
  const a = bytes(auth);
  return p !== null && p.length === 65 && p[0] === 4 && a !== null && a.length === 16;
}
