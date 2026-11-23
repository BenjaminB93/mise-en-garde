// @ts-check
// Démarrage : monte l'appli dans #app.
import { html, render } from '../vendor/htm-preact-3.1.1.js';

function App() {
  return html`<main class="screen"><h1 class="h1">Mise en garde</h1></main>`;
}

const root = document.getElementById('app');
if (root) render(html`<${App} />`, root);
