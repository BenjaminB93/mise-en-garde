// Page d'aide /aide : publique, complétée par la version, la licence et le lien du code source (AGPL).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_INFO } from '../src/app-info.ts';
import { openDb } from '../src/db/index.ts';
import { SECURITY_HEADERS, createApp } from '../src/http/app.ts';
import { renderHelpPage } from '../src/http/help-page.ts';

test('GET /aide : page publique avec version, licence et lien du code source', async () => {
  const res = await createApp({ db: openDb(':memory:') }).request('/aide');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, name);
  const html = await res.text();
  assert.ok(!html.includes('{{'), 'modèle entièrement complété');
  assert.ok(APP_INFO.source, 'champ repository de package.json');
  assert.ok(html.includes(`<a href="${APP_INFO.source}">${APP_INFO.source}</a>`));
  assert.ok(html.includes(`version ${APP_INFO.version}`));
  assert.ok(html.includes(`licence ${APP_INFO.license}`));
});

test('sommaire : chaque lien interne mène à une section de la page', () => {
  const html = renderHelpPage(APP_INFO);
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1] as string);
  assert.ok(targets.length > 10);
  assert.deepEqual(targets.filter((t) => !ids.has(t)), []);
});

test('valeurs échappées ; adresse de source absente ou non http(s) : pas de lien', () => {
  const t = '{{version}} {{license}} {{source}}';
  assert.equal(renderHelpPage({ version: '<b>', license: 'A&B', source: 'https://exemple.fr/x"y' }, t),
    '&#60;b&#62; A&#38;B <a href="https://exemple.fr/x&#34;y">https://exemple.fr/x&#34;y</a>');
  assert.equal(renderHelpPage({ version: '1', license: 'L', source: null }, t), '1 L non renseignée');
  assert.equal(renderHelpPage({ version: '1', license: 'L', source: 'javascript:alert(1)' }, t), '1 L non renseignée');
});
