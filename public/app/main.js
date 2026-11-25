// @ts-check
// Démarrage : /c/<slug> (compétition) ou /e/<slug> (épreuve) → page publique, sinon espace organisateur. Enregistre le service worker (notifications).
import { html, render } from '../vendor/htm-preact-3.1.1.js';
import { AdminApp } from './admin.js';
import { PublicPage, routeFromPath } from './public.js';
import { registerWorker } from './push.js';

const root = document.getElementById('app');
const route = routeFromPath(location.pathname);
if (root) render(route === null ? html`<${AdminApp} />` : html`<${PublicPage} scope=${route.scope} slug=${route.slug} />`, root);
registerWorker();
