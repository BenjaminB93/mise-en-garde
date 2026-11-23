// @ts-check
// Démarrage : /c/<slug> → page publique d'une compétition, sinon espace organisateur. Enregistre le service worker (notifications).
import { html, render } from '../vendor/htm-preact-3.1.1.js';
import { AdminApp } from './admin.js';
import { PublicPage, slugFromPath } from './public.js';
import { registerWorker } from './push.js';

const root = document.getElementById('app');
const slug = slugFromPath(location.pathname);
if (root) render(slug === null ? html`<${AdminApp} />` : html`<${PublicPage} slug=${slug} />`, root);
registerWorker();
