// Contrats entre couches.
import type { NotifPayload } from './domain/notifications.ts';

// Envoi Web Push (src/infra/webpush.ts). gone : abonnement refusé définitivement, à supprimer.
export type PushResult = 'sent' | 'gone' | 'failed';

// high : remis tout de suite même en veille (Android Doze) ; normal : peut attendre la prochaine fenêtre de l'OS.
export type PushUrgency = 'normal' | 'high';

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

export interface Push {
  publicKey: string;        // clé VAPID publique (applicationServerKey du navigateur)
  send(sub: PushTarget, payload: NotifPayload, urgency?: PushUrgency): Promise<PushResult>;   // urgency par défaut : normal
}
