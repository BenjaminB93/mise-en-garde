import { eventAudience } from '../domain/audience.ts';
import type { Snapshot } from '../domain/competition.ts';
import type { CompetitionEvent } from '../domain/events.ts';
import { type NotifPayload, DIGEST_FROM, digestPayload, eventPayload } from '../domain/notifications.ts';
import { type PushSubscriptionRow, deletePushEndpoint, listDevicesPushSubscriptions, listSubscribedFollows } from '../infra/repos.ts';
import { opaqueKey } from '../infra/secrets.ts';
import type { Push } from '../ports.ts';
import type { Base } from './context.ts';

// Envoi des nouveaux événements d'une épreuve aux abonnés qui suivent, dans son regroupement, un participant, un club ou un arbitre concerné.
// Tag = clé opaque (la clé interne contient la licence).

// Abonnements servis en parallèle ; les notifications d'un même abonnement partent dans l'ordre des événements.
const PARALLEL_ENDPOINTS = 8;

// devices : appareils visés. done : fin des envois (ne rejette jamais).
export type Fanout = { devices: number; done: Promise<void> };

const NONE: Fanout = { devices: 0, done: Promise.resolve() };

// Coût proportionnel à la somme des audiences des événements, quel que soit le nombre d'appareils qui suivent autre chose.
export function notifyEvents(b: Base, push: Push | undefined, meet: { id: number; salt: string; title: string },
  competition: { slug: string; title: string }, snapshot: Snapshot, events: readonly CompetitionEvent[]): Fanout {
  if (!push || events.length === 0) return NONE;

  const audience = eventAudience(snapshot);
  const audiences = events.map(audience);
  const participants = new Set<string>();
  const clubs = new Set<string>();
  const referees = new Set<string>();
  for (const a of audiences) {
    for (const p of a.participants) participants.add(p);
    for (const c of a.clubs) clubs.add(c);
    for (const r of a.referees) referees.add(r);
  }

  // Appareils abonnés par participant, club et arbitre suivis, limités à ceux que ces événements concernent.
  const index = { participant: new Map<string, string[]>(), club: new Map<string, string[]>(), referee: new Map<string, string[]>() };
  for (const f of listSubscribedFollows(b.db, meet.id, { participants: [...participants], clubs: [...clubs], referees: [...referees] })) {
    const byValue = index[f.kind];
    const list = byValue.get(f.value);
    if (list) list.push(f.deviceHash);
    else byValue.set(f.value, [f.deviceHash]);
  }

  const perDevice = new Map<string, CompetitionEvent[]>();
  events.forEach((event, i) => {
    const a = audiences[i] as (typeof audiences)[number];
    const devices = new Set<string>();
    for (const p of a.participants) for (const d of index.participant.get(p) ?? []) devices.add(d);
    for (const c of a.clubs) for (const d of index.club.get(c) ?? []) devices.add(d);
    for (const r of a.referees) for (const d of index.referee.get(r) ?? []) devices.add(d);
    for (const d of devices) {
      const list = perDevice.get(d);
      if (list) list.push(event);
      else perDevice.set(d, [event]);
    }
  });
  if (perDevice.size === 0) return NONE;

  const payloads = (list: CompetitionEvent[]): NotifPayload[] => (list.length >= DIGEST_FROM
    ? [digestPayload(competition.slug, `${meet.title} – ${competition.title}`, list)]
    : list.map((e) => eventPayload(competition.slug, { ...e, key: opaqueKey(meet.salt, e.key) })));
  const queues: { sub: PushSubscriptionRow; payloads: NotifPayload[] }[] = listDevicesPushSubscriptions(b.db, [...perDevice.keys()])
    .map((s) => ({ sub: s, payloads: payloads(perDevice.get(s.deviceHash) ?? []) }));

  const sendAll = async (q: (typeof queues)[number]) => {
    for (const payload of q.payloads) {
      const result = await push.send(q.sub, payload, 'high');
      if (result === 'gone') {
        deletePushEndpoint(b.db, q.sub.endpoint);
        return;
      }
    }
  };
  const done = (async () => {
    let next = 0;
    const worker = async () => {
      while (next < queues.length) {
        const q = queues[next++] as (typeof queues)[number];
        try {
          await sendAll(q);
        } catch (err) {
          console.error(`notifications de ${competition.slug} : ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_ENDPOINTS, queues.length) }, worker));
  })();
  return { devices: perDevice.size, done };
}
