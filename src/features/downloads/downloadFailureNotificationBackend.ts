import { createHash } from 'node:crypto';
import { adminDb } from '../../lib/firebase-admin';
import { deliverDownloadFailureReceipt } from './downloadFailureNotification';

// #1168 : la réservation empêche un doublon pendant la vie de la demande ; la politique TTL Firestore
// la supprime ensuite (`expireAt`), une demande n'étant jamais rejouée au-delà de quelques jours.
export const DOWNLOAD_FAILURE_DELIVERY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

function deliveryRef(uid: string, requestId: string) {
  const key = createHash('sha256').update(JSON.stringify([uid, requestId])).digest('hex');
  // Collection serveur : les règles par défaut interdisent tout accès client.
  return adminDb.doc(`downloadFailureNotificationDeliveries/${key}`);
}

export function processDownloadFailureNotification(uid: string, input: unknown, send: Parameters<typeof deliverDownloadFailureReceipt>[0]['send']) {
  return deliverDownloadFailureReceipt({
    uid, input, send,
    store: {
      reserve: (ownerUid, requestId) => adminDb.runTransaction(async transaction => {
        const ref = deliveryRef(ownerUid, requestId);
        if ((await transaction.get(ref)).exists) return false;
        const createdAt = new Date();
        transaction.create(ref, {
          status: 'reserved',
          createdAt,
          expireAt: new Date(createdAt.getTime() + DOWNLOAD_FAILURE_DELIVERY_RETENTION_MS)
        });
        return true;
      }),
      finish: async (ownerUid, requestId, outcome) => {
        await deliveryRef(ownerUid, requestId).update({ status: outcome, updatedAt: new Date() });
      }
    }
  });
}
