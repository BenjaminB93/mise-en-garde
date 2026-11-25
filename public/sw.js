// Service worker : notifications push uniquement. Aucun cache : l'appli reste servie par le réseau.
// Contenu reçu (src/domain/notifications.ts) : { title, body, tag, open } ; open = page de l'épreuve à ouvrir (/e/<slug>) ou null (test).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** Chemin du site seulement : jamais d'ouverture vers un autre domaine. */
function sitePath(v) {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? v : null;
}

self.addEventListener('push', (event) => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch { /* contenu illisible : notification générique */ }
  const url = sitePath(p.open);
  event.waitUntil((async () => {
    await self.registration.showNotification(p.title || 'Mise en garde', {
      body: p.body || '',
      tag: p.tag,
      lang: 'fr',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      data: { url },
    });
    // Page ouverte : elle relit la compétition.
    for (const w of await self.clients.matchAll({ type: 'window' })) w.postMessage({ type: 'push', url });
  })());
});

// Toucher : la fenêtre déjà sur cette page passe au premier plan, sinon une fenêtre s'ouvre dessus.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = sitePath((event.notification.data || {}).url);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = url ? wins.find((w) => new URL(w.url).pathname.replace(/\/$/, '') === url.replace(/\/$/, '')) : wins[0];
    if (same) return same.focus();
    if (url) return self.clients.openWindow(url);
  })());
});

// Abonnement renouvelé par le navigateur (Firefox) : réenregistré auprès du serveur. Les autres le sont à l'ouverture de la page.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const res = await fetch('/api/push/key', { credentials: 'same-origin' });
    if (!res.ok) return;
    const { publicKey } = await res.json();
    if (!publicKey) return;
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
    const sub = await self.registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)),
    });
    await fetch('/api/push/subscribe', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()),
    });
  })());
});
