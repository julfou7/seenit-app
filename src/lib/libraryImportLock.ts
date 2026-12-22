/**
 * Une seule synchro de visionnages (Plex ou Jellyfin) écrit la bibliothèque d'un compte à la fois : lancées
 * ensemble, les deux créeraient chacune la fiche d'un même titre encore absent de SeenIt.
 */
const queues = new Map<string, Promise<unknown>>();

export function withLibraryImportLock<T>(uid: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(uid);
  const run = previous ? previous.then(task, task) : task();
  queues.set(uid, run);
  const release = () => { if (queues.get(uid) === run) queues.delete(uid); };
  run.then(release, release);
  return run;
}
