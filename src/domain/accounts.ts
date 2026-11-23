// Règles des comptes organisateur et des appareils anonymes : noms, mots de passe, durées de validité.

const DAY_MS = 86_400_000;
export const SESSION_TTL_MS = 180 * DAY_MS;
export const SESSION_TOUCH_MS = DAY_MS;   // prolongation de session au plus une fois par jour
// Appareil anonyme : cookie de 400 jours (maximum des navigateurs), renouvelé au plus une fois par jour.
export const DEVICE_TTL_MS = 400 * DAY_MS;
export const DEVICE_TOUCH_MS = DAY_MS;

export const addMs = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

// 3 à 24 caractères : lettres (accents compris), chiffres, « _ », « - », « . ». Renvoie le nom en NFC, ou null.
const USERNAME = /^[\p{L}0-9_.-]{3,24}$/u;
export function normalizeUsername(raw: string): string | null {
  const s = raw.normalize('NFC');
  return USERNAME.test(s) ? s : null;
}

// Clé d'unicité : insensible à la casse, accents compris.
export const usernameKey = (name: string) => name.normalize('NFC').toLowerCase();

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;
// Longueur en caractères (points de code), aucune autre règle.
export function passwordLengthOk(pw: string): boolean {
  const n = [...pw].length;
  return n >= PASSWORD_MIN && n <= PASSWORD_MAX;
}
