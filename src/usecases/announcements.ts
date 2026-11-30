import { type AnnouncementRow, deleteAnnouncement, insertAnnouncement, listMeetAnnouncements } from '../infra/repos.ts';
import type { Push } from '../ports.ts';
import { checkTitle, ownedMeet } from './competitions.ts';
import { type Base, InvalidInputError, NotFoundError, nowIso } from './context.ts';
import { notifyAnnouncement } from './notify.ts';

// Annonces libres de l'organisateur à une compétition (regroupement) : seul son propriétaire peut en publier ou en supprimer.

export const ANNOUNCEMENT_BODY_MAX = 1000;
// Annonces listées (pages publiques, espace organisateur), plus récentes d'abord.
export const ANNOUNCEMENTS_SHOWN = 20;

export type AnnouncementView = { id: number; title: string; body: string; createdAt: string };

export const announcementView = (a: AnnouncementRow): AnnouncementView => ({ id: a.id, title: a.title, body: a.body, createdAt: a.createdAt });

export const listAnnouncements = (b: Base, meetId: number): AnnouncementView[] =>
  listMeetAnnouncements(b.db, meetId, ANNOUNCEMENTS_SHOWN).map(announcementView);

// Fins de ligne unifiées, espaces de fin de ligne retirés, au plus une ligne vide d'affilée ; 1 à ANNOUNCEMENT_BODY_MAX caractères.
export function checkBody(raw: string): string {
  const t = raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length === 0 || [...t].length > ANNOUNCEMENT_BODY_MAX) throw new InvalidInputError('body');
  return t;
}

// done : fin des envois, à ne pas attendre avant de répondre.
export function postAnnouncement(b: Base, push: Push | undefined, ownerId: number, meetId: number, input: { title: string; body: string }):
  { announcement: AnnouncementView; notifiedDevices: number; done: Promise<void> } {
  const meet = ownedMeet(b, ownerId, meetId);
  const row = insertAnnouncement(b.db, { meetId, title: checkTitle(input.title), body: checkBody(input.body), createdAt: nowIso(b) });
  const fanout = notifyAnnouncement(b, push, meet, row);
  return { announcement: announcementView(row), notifiedDevices: fanout.devices, done: fanout.done };
}

// Retire l'annonce des pages ; une notification déjà reçue reste sur les appareils.
export function removeAnnouncement(b: Base, ownerId: number, meetId: number, id: number): void {
  ownedMeet(b, ownerId, meetId);
  if (!deleteAnnouncement(b.db, meetId, id)) throw new NotFoundError('annonce');
}
