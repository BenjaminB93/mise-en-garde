// @ts-check
// Notifications de cet appareil : permission du navigateur, abonnement du service worker (/sw.js), enregistrement serveur.
// L'abonnement est rattaché à l'appareil anonyme (cookie mg_device), comme les suivis.
import { api } from './api.js';

/**
 * 'unsupported' (navigateur sans Web Push), 'install' (iPhone/iPad hors écran d'accueil : Web Push indisponible dans Safari),
 * 'denied' (refusées dans les réglages), 'off', 'on'.
 * @typedef {'unsupported' | 'install' | 'denied' | 'off' | 'on'} PushState
 */

export function pushSupported() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isIos() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function standalone() {
  return window.matchMedia('(display-mode: standalone)').matches || /** @type {any} */ (navigator).standalone === true;
}

/** Enregistre le service worker (au démarrage). */
export function registerWorker() {
  if (!pushSupported()) return;
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker non enregistré', e));
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** @param {string} b64 base64url @returns {Uint8Array<ArrayBuffer>} */
function bytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Abonnement fait avec cette clé serveur (sinon : clés VAPID changées, à refaire). @param {PushSubscription} sub @param {string} key */
function sameKey(sub, key) {
  const k = sub.options && sub.options.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k), b = bytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * À l'ouverture : état de l'appareil ; un abonnement existant est réenregistré (requête idempotente, rattache l'appareil courant).
 * @param {string} key clé publique VAPID du serveur @returns {Promise<PushState>}
 */
export async function syncPush(key) {
  if (!pushSupported()) return isIos() && !standalone() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentSubscription();
  if (!sub) return 'off';
  if (Notification.permission !== 'granted' || !sameKey(sub, key)) {
    await sub.unsubscribe().catch(() => {});
    return 'off';
  }
  await api.pushSubscribe(sub.toJSON());
  return 'on';
}

/** Activation : à appeler directement depuis le geste (tap), la demande de permission doit en partir. @param {string} key @returns {Promise<PushState>} */
export async function enablePush(key) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  await api.pushSubscribe(sub.toJSON());
  return 'on';
}

/** Désactivation sur cet appareil. @returns {Promise<PushState>} */
export async function disablePush() {
  const sub = await currentSubscription();
  if (sub) {
    await api.pushUnsubscribe(sub.endpoint);
    await sub.unsubscribe();
  }
  return 'off';
}

/** Notification de test vers cet appareil : 'sent' | 'gone' | 'failed'. */
export async function testPush() {
  const sub = await currentSubscription();
  if (!sub) return 'gone';
  return (await api.pushTest(sub.endpoint)).result;
}
