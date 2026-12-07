import { randomInt } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { adminDb } from '../../lib/firebase-admin';
import {
  FriendError,
  applyFriendAccept,
  applyFriendRecommendation,
  applyFriendRemoval,
  applyFriendRequest,
  buildFriendsOverview,
  emptyFriendGraph,
  friendPhotoUrl,
  generateFriendCode,
  normalizeFriendCard,
  normalizeFriendCardItems,
  normalizeFriendCode,
  normalizeFriendGraph,
  normalizeFriendHistory,
  type FriendCard,
  type FriendGraph,
  type FriendsOverview,
} from './friendsCore.ts';

/** Push envoyé à un ami (demande, acceptation, recommandation) ; best effort, jamais bloquant. */
export type FriendNotifier = (uid: string, notification: { title: string; body: string }, data: Record<string, string>) => Promise<unknown>;

/**
 * Attendu avant la réponse HTTP : Cloud Run (cpu-throttling, minScale 0) peut geler un envoi détaché après la réponse
 * (revue #1133). Un échec reste absorbé : l'action de l'ami est déjà enregistrée.
 */
async function notifySafely(notify: FriendNotifier | undefined, uid: string, notification: { title: string; body: string }, data: Record<string, string>): Promise<void> {
  if (!notify) return;
  await Promise.resolve().then(() => notify(uid, notification, data)).catch(() => undefined);
}

// Collections serveur : les règles Firestore par défaut interdisent tout accès client (SEENIT-SOCIAL-001).
const graphRef = (uid: string) => adminDb.collection('friendGraph').doc(uid);
const codeRef = (code: string) => adminDb.collection('friendCodes').doc(code);
const cardRef = (uid: string) => adminDb.collection('friendCards').doc(uid);

/**
 * Une photo nouvelle rejoint la carte déjà publiée et chaque lien qui me désigne chez les autres (amis, demandes reçues
 * ou envoyées) : une demande en attente n'a pas de carte, son lien est la seule source de photo (revue #1137). Rare
 * (au changement de photo seulement), donc des écritures unitaires ; un document ou un lien disparu est ignoré.
 * Renvoie `false` si une écriture a échoué pour une autre raison : la photo n'est alors pas mémorisée dans le graphe,
 * et la prochaine ouverture refait la recopie (revue #1137).
 */
async function spreadPhoto(uid: string, graph: FriendGraph, photo: string): Promise<boolean> {
  // Carte absente (jamais publiée, NOT_FOUND = 5) : rien à recopier, la première publication portera la photo.
  const writes: Promise<unknown>[] = [cardRef(uid).update({ photo }).catch((error: { code?: unknown }) => { if (error?.code !== 5) throw error; })];
  const mirror = { friends: 'friends', incoming: 'outgoing', outgoing: 'incoming' } as const;
  for (const [mine, theirs] of Object.entries(mirror) as [keyof typeof mirror, (typeof mirror)[keyof typeof mirror]][]) {
    // Relu en transaction : un lien retiré entre-temps n'est pas recréé par la seule photo (lien fantôme).
    for (const otherUid of Object.keys(graph[mine])) writes.push(adminDb.runTransaction(async transaction => {
      const other = normalizeFriendGraph((await transaction.get(graphRef(otherUid))).data());
      if (other?.[theirs][uid]) transaction.update(graphRef(otherUid), new FieldPath(theirs, uid, 'photo'), photo);
    }));
  }
  const results = await Promise.allSettled(writes);
  return results.every(result => result.status === 'fulfilled');
}

/**
 * Le prénom et la photo viennent du jeton Google vérifié. Une photo nouvelle (comptes déjà créés, retour du 07/12) est
 * recopiée dans la carte existante, que lisent les amis : ils la voient sans attendre une nouvelle publication. Une
 * photo absente du jeton n'efface rien.
 */
async function ensureGraph(uid: string, name: string, rawPhoto?: string): Promise<FriendGraph> {
  const photo = friendPhotoUrl(rawPhoto);
  const existing = normalizeFriendGraph((await graphRef(uid).get()).data());
  if (existing) {
    const update: { name?: string; photo?: string } = {};
    if (existing.name !== name) update.name = existing.name = name;
    // La photo n'est mémorisée qu'une fois recopiée partout : un échec passager est retenté à la prochaine ouverture.
    if (photo && existing.photo !== photo && await spreadPhoto(uid, existing, photo)) update.photo = photo;
    if (photo) existing.photo = photo;
    if (Object.keys(update).length) await graphRef(uid).set(update, { merge: true });
    return existing;
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateFriendCode(randomInt);
    const created = await adminDb.runTransaction(async transaction => {
      const [graphSnapshot, codeSnapshot] = await Promise.all([transaction.get(graphRef(uid)), transaction.get(codeRef(code))]);
      const raced = normalizeFriendGraph(graphSnapshot.data());
      if (raced) return raced;
      if (codeSnapshot.exists) return null;
      const graph = emptyFriendGraph(name, code, photo);
      transaction.set(codeRef(code), { uid });
      transaction.set(graphRef(uid), { ...graph, createdAt: Date.now() });
      return graph;
    });
    if (created) return created;
  }
  throw new Error('Impossible de créer un code ami unique.');
}

async function overviewFor(graph: FriendGraph): Promise<FriendsOverview> {
  const uids = Object.keys(graph.friends);
  const cards = new Map<string, FriendCard | null>();
  if (uids.length) {
    const snapshots = await adminDb.getAll(...uids.map(cardRef));
    snapshots.forEach((snapshot, index) => cards.set(uids[index], normalizeFriendCard(snapshot.data())));
  }
  return buildFriendsOverview(graph, cards);
}

export async function getFriendsOverview(uid: string, name: string, photo?: string): Promise<FriendsOverview> {
  return overviewFor(await ensureGraph(uid, name, photo));
}

export function linkFields(graph: FriendGraph): Pick<FriendGraph, 'friends' | 'incoming' | 'outgoing' | 'recos'> {
  return { friends: graph.friends, incoming: graph.incoming, outgoing: graph.outgoing, recos: graph.recos };
}

/** Lit et réécrit les deux graphes dans une même transaction, pour qu'un lien ne soit jamais à moitié créé. */
async function mutatePair(meUid: string, otherUid: string, mutate: (me: FriendGraph, other: FriendGraph | null) => void): Promise<FriendGraph> {
  return adminDb.runTransaction(async transaction => {
    const [meSnapshot, otherSnapshot] = await Promise.all([transaction.get(graphRef(meUid)), transaction.get(graphRef(otherUid))]);
    const me = normalizeFriendGraph(meSnapshot.data());
    if (!me) throw new FriendError('not_found', 'Profil ami introuvable.');
    const other = normalizeFriendGraph(otherSnapshot.data());
    mutate(me, other);
    // `update` remplace chaque map entière : un `set` fusionné garderait en base l'entrée retirée (revue #1128).
    transaction.update(graphRef(meUid), linkFields(me));
    if (other) transaction.update(graphRef(otherUid), linkFields(other));
    return me;
  });
}

export async function requestFriend(uid: string, name: string, rawCode: unknown, notify?: FriendNotifier, photo?: string): Promise<{ overview: FriendsOverview; becameFriends: boolean }> {
  const code = normalizeFriendCode(rawCode);
  if (!code) throw new FriendError('unknown_code', 'Ce code ami n’existe pas.');
  await ensureGraph(uid, name, photo);
  const targetUid = (await codeRef(code).get()).data()?.uid;
  if (typeof targetUid !== 'string' || !targetUid) throw new FriendError('unknown_code', 'Ce code ami n’existe pas.');
  let becameFriends = false;
  const graph = await mutatePair(uid, targetUid, (me, target) => {
    if (!target) throw new FriendError('unknown_code', 'Ce code ami n’existe pas.');
    becameFriends = applyFriendRequest(uid, me, targetUid, target, Date.now());
  });
  await notifySafely(notify, targetUid, becameFriends
    ? { title: `${name} et toi êtes amis`, body: 'Vous voyez maintenant où vous en êtes, sans spoiler.' }
    : { title: `${name} veut être ton ami`, body: 'Accepte sa demande pour voir où vous en êtes.' }, { type: becameFriends ? 'FRIEND_ACCEPTED' : 'FRIEND_REQUEST' });
  return { overview: await overviewFor(graph), becameFriends };
}

export async function acceptFriend(uid: string, requesterUid: unknown, notify?: FriendNotifier): Promise<FriendsOverview> {
  if (typeof requesterUid !== 'string' || !requesterUid) throw new FriendError('invalid', 'Demande invalide.');
  const graph = await mutatePair(uid, requesterUid, (me, requester) => {
    if (!requester) {
      applyFriendRemoval(uid, me, requesterUid, null);
      throw new FriendError('not_found', 'Cette demande n’existe plus.');
    }
    applyFriendAccept(uid, me, requesterUid, requester, Date.now());
  });
  await notifySafely(notify, requesterUid, { title: `${graph.name} a accepté ta demande`, body: 'Vous voyez maintenant où vous en êtes, sans spoiler.' }, { type: 'FRIEND_ACCEPTED' });
  return overviewFor(graph);
}

export async function removeFriend(uid: string, otherUid: unknown): Promise<FriendsOverview> {
  if (typeof otherUid !== 'string' || !otherUid) throw new FriendError('invalid', 'Ami invalide.');
  const graph = await mutatePair(uid, otherUid, (me, other) => applyFriendRemoval(uid, me, otherUid, other));
  return overviewFor(graph);
}

/**
 * Publie la carte d'activité. Seul un changement explicite du réglage (`sharing` booléen) modifie le consentement ;
 * une publication automatique respecte le réglage confirmé en base, pour qu'un autre appareil au cache ancien ne
 * réactive jamais un partage coupé (revue #1128). Sans partage, la carte est vidée. Lecture du consentement, écriture
 * de la carte et du graphe se font dans une même transaction : un arrêt du partage concurrent ne peut pas être
 * suivi d'une carte pleine (revue #1128).
 */
export async function publishFriendCard(uid: string, name: string, body: unknown, rawPhoto?: string): Promise<{ sharing: boolean; count: number }> {
  const value = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const explicit = typeof value.sharing === 'boolean';
  return adminDb.runTransaction(async transaction => {
    const graphSnapshot = await transaction.get(graphRef(uid));
    const graph = normalizeFriendGraph(graphSnapshot.data());
    const sharing = explicit ? value.sharing === true : graph?.sharing ?? true;
    const items = sharing ? normalizeFriendCardItems(value.items ?? []) : [];
    const history = sharing ? normalizeFriendHistory(value.history) : [];
    const photo = friendPhotoUrl(rawPhoto) ?? graph?.photo;
    transaction.set(cardRef(uid), { name, ...(photo ? { photo } : {}), sharing, updatedAt: Date.now(), items, history });
    if (explicit) transaction.set(graphRef(uid), { sharing }, { merge: true });
    return { sharing, count: items.length };
  });
}

/**
 * Recommande un titre à un ami : rangé dans son graphe (lu avec ses amis, sans lecture en plus) puis annoncé par un
 * push « Julian te recommande … ». Une seule écriture, dans une transaction qui vérifie l'amitié.
 */
export async function recommendToFriend(uid: string, name: string, body: unknown, notify?: FriendNotifier): Promise<{ ok: true }> {
  const value = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const friendUid = value.uid;
  if (typeof friendUid !== 'string' || !friendUid || friendUid === uid) throw new FriendError('invalid', 'Ami invalide.');
  const reco = await adminDb.runTransaction(async transaction => {
    const target = normalizeFriendGraph((await transaction.get(graphRef(friendUid))).data());
    if (!target) throw new FriendError('not_found', 'Vous n’êtes plus amis.');
    const created = applyFriendRecommendation(uid, name, target, value, Date.now());
    transaction.update(graphRef(friendUid), { recos: target.recos });
    return created;
  });
  const [mediaType, tmdbId] = reco.k.split(':');
  await notifySafely(notify, friendUid, { title: `${name} te recommande ${reco.t}`, body: mediaType === 'movie' ? 'Un film à voir, d’après ton ami.' : 'Une série à voir, d’après ton ami.' },
    { type: 'FRIEND_RECOMMENDATION', tmdbId, mediaType });
  return { ok: true };
}

export { FriendError };
