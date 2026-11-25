import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NotifPayload } from '../../src/domain/notifications.ts';
import { createApp } from '../../src/http/app.ts';
import type { Push, PushResult, PushUrgency } from '../../src/ports.ts';
import { addUser, sessionCookie, testDb } from './auth.ts';

// Application de test complète : organisateur connecté, Push factice, envois en arrière-plan attendus par settle().

export const NOW = '2026-12-12T08:00:00.000Z';
export const SITE = 'http://paris.exemple.fr';

// name : chemin sous test/fixtures/fie, extension .xml par défaut (« bellepoule/01-appel.cotcot », « individuel-poules »).
export const fixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'fie', /\.\w+$/.test(name) ? name : `${name}.xml`)));

// Clés de navigateur de forme valide (point P-256 non compressé, secret de 16 octets).
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const AUTH = Buffer.alloc(16, 9).toString('base64url');
export const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;

export class FakePush implements Push {
  publicKey = 'cle-publique';
  sent: { endpoint: string; payload: NotifPayload; urgency: PushUrgency }[] = [];
  results = new Map<string, PushResult>();
  async send(sub: { endpoint: string }, payload: NotifPayload, urgency: PushUrgency = 'normal'): Promise<PushResult> {
    const r = this.results.get(sub.endpoint) ?? 'sent';
    if (r === 'sent') this.sent.push({ endpoint: sub.endpoint, payload, urgency });
    return r;
  }
}

export type Res = { status: number; body: any; text: string; headers: Headers };

export function setup() {
  const db = testDb();
  const push = new FakePush();
  let now = new Date(NOW);
  const tasks: Promise<void>[] = [];
  const app = createApp({ db, push, now: () => now, siteUrl: SITE, background: (t) => { tasks.push(t); } });
  const userId = addUser(db, 'orga');
  const admin = sessionCookie(db, userId, NOW);

  const request = async (method: string, path: string, init: { cookie?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}): Promise<Res> => {
    const headers: Record<string, string> = { ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers };
    let body = init.body;
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    }
    const res = await app.request(path, { method, headers, body });
    const text = await res.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: res.status, body: parsed, text, headers: res.headers };
  };

  const importXml = (name: string, opts: { force?: boolean; type?: string; fileName?: string; cookie?: string } = {}) =>
    request('POST', `/api/admin/import${opts.force ? '?force=1' : ''}`, {
      cookie: opts.cookie ?? admin, body: fixture(name),
      headers: { 'content-type': opts.type ?? 'application/xml', ...(opts.fileName ? { 'x-file-name': encodeURIComponent(opts.fileName) } : {}) },
    });

  // Import réussi : renvoie le corps de la réponse.
  type Imported = { action: string; meet: { id: number; slug: string; title: string }; competition: { id: number; slug: string; title: string }; summary: Record<string, any> };
  const imported = async (name: string, opts: { force?: boolean; fileName?: string } = {}): Promise<Imported> => {
    const r = await importXml(name, opts);
    assert.equal(r.status, 200, r.text);
    return r.body as Imported;
  };

  const meets = async () => (await request('GET', '/api/admin/meets', { cookie: admin })).body.meets as any[];

  // Nouvel appareil abonné au push (endpoint) ; renvoie son en-tête Cookie.
  const newDevice = async (endpoint: string) => {
    const r = await request('POST', '/api/push/subscribe', { json: { endpoint, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } } });
    assert.equal(r.status, 204, r.text);
    return deviceCookie(r.headers) as string;
  };

  const settle = async () => { await Promise.all(tasks.splice(0)); };

  return { db, push, app, admin, userId, request, importXml, imported, meets, newDevice, settle, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

export const deviceCookie = (h: Headers) => h.getSetCookie().map((c) => /^(mg_device=[^;]*)/.exec(c)?.[1]).find((v) => v !== undefined);
