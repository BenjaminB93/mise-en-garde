import { readFileSync } from 'node:fs';
import type { AppInfo } from '../app-info.ts';

// Page d'aide (/aide) : modèle pages/aide.html complété par la version, la licence et l'adresse du code source (obligation AGPL).

const TEMPLATE = new URL('./pages/aide.html', import.meta.url);

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// Adresse http(s) seulement, sinon le texte « non renseignée » (champ repository de package.json absent ou inattendu).
function sourceLink(source: string | null): string {
  if (source === null || !/^https?:\/\/[^\s]+$/.test(source)) return 'non renseignée';
  const url = escapeHtml(source);
  return `<a href="${url}">${url}</a>`;
}

export function renderHelpPage(info: AppInfo, template: string = readFileSync(TEMPLATE, 'utf8')): string {
  return template
    .replaceAll('{{version}}', escapeHtml(info.version))
    .replaceAll('{{license}}', escapeHtml(info.license))
    .replaceAll('{{source}}', sourceLink(info.source));
}
