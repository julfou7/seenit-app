import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyClientOperationalLog } from '../src/features/logging/clientOperationalSignals.ts';

const read = (file: string) => fs.readFileSync(file, 'utf8');

const installLocalStorage = () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } } });
};

const snapshot = (size: number, fromCache: boolean, changes = size) => ({ size, metadata: { fromCache }, docChanges: () => Array.from({ length: changes }) });

test('SEENIT-COST-001 freine les synchronisations automatiques au-delà du budget de lectures Firestore du jour', async () => {
  installLocalStorage();
  const budget = await import('../src/lib/firestoreReadBudget.ts');
  // 28/11/2026 10:00 UTC = 02:00 heure du Pacifique, encore le jour de quota du 28.
  const night = Date.UTC(2026, 10, 28, 10);
  assert.equal(budget.firestoreQuotaDay(night), '2026-11-28');
  assert.equal(budget.firestoreQuotaDay(Date.UTC(2026, 10, 28, 7, 59)), '2026-11-27', 'le quota repart à minuit, heure du Pacifique');

  // Nuit du 27 au 28/11 : la bibliothèque relue en boucle. Le seuil d'alerte puis le frein ne sont signalés qu'une fois.
  const crossings: Array<string | null> = [];
  for (let run = 0; run < 60; run += 1) crossings.push(budget.recordFirestoreServerReads('alice', 'shows:listener', 1_000, night));
  assert.deepEqual(crossings.filter(Boolean), ['warn', 'brake']);
  assert.equal(crossings.indexOf('warn'), 19, 'alerte à 20 000 lectures');
  assert.equal(crossings.indexOf('brake'), 39, 'frein à 40 000 lectures, sous le quota gratuit de 50 000');
  assert.equal(budget.isFirestoreReadBrakeEngaged('alice', night), true);
  assert.deepEqual(budget.readFirestoreReadMeter('alice', night).bySource, { 'shows:listener': 60_000 }, 'la source du pic est connue');

  // Un autre compte et le jour de quota suivant repartent de zéro.
  assert.equal(budget.isFirestoreReadBrakeEngaged('bob', night), false);
  assert.equal(budget.isFirestoreReadBrakeEngaged('alice', Date.UTC(2026, 10, 29, 10)), false);
  assert.equal(budget.recordFirestoreServerReads('alice', 'shows:listener', 0, night), null);
});

test('SEENIT-COST-001 estime les lectures serveur sans jamais compter le cache', () => {
  return import('../src/lib/firestoreReadBudget.ts').then(budget => {
    assert.equal(budget.countOneShotServerReads(snapshot(800, false)), 800);
    assert.equal(budget.countOneShotServerReads(snapshot(800, true)), 0, 'getDocs servi par le cache');
    assert.equal(budget.countOneShotServerReads(snapshot(0, false)), 1, 'une requête vide coûte une lecture');
    assert.equal(budget.countOneShotServerReads({ size: 3 } as never), 0, 'sans métadonnées, rien n’est prouvé');

    const listener = budget.createListenerReadCounter();
    assert.equal(listener(snapshot(800, true)), 0, 'premier instantané depuis le cache');
    assert.equal(listener(snapshot(800, false, 3)), 800, 'la reprise serveur est comptée en entier (refacturée après 30 min)');
    assert.equal(listener(snapshot(800, false, 2)), 2, 'ensuite, seuls les documents modifiés');
    assert.equal(listener(snapshot(800, false, 0)), 0, 'instantané de métadonnées seules');
    assert.equal(listener(snapshot(800, true)), 0, 'déconnexion');
    assert.equal(listener(snapshot(800, false, 0)), 800, 'reconnexion : nouvelle relecture complète');
  });
});

test('SEENIT-COST-001 compte les lectures des listeners et lectures complètes, et le frein remonte à l’auditeur', () => {
  const showsStore = read('src/store/showsStore.ts');
  assert.match(showsStore, /createListenerReadMeter\(userId, 'shows:listener'\)/);
  assert.match(showsStore, /meterOneShotRead\(user\.uid, 'shows:fetchShows', snapshot\)/);
  assert.match(showsStore, /meterOneShotRead\(userId, 'shows:authoritative', snapshot\)/);
  const worker = read('src/hooks/useDetailsSyncWorker.ts');
  assert.match(worker, /meterOneShotRead\(userUid, 'shows:detailsSync', showsSnap\)/);
  const runSync = worker.slice(worker.indexOf('const runSync = () => {'), worker.indexOf('const runPlexSync = () => {'));
  assert.match(runSync, /if \(isFirestoreReadBrakeEngaged\(uid\)\) return;/);
  const runPlexSync = worker.slice(worker.indexOf('const runPlexSync = () => {'), worker.indexOf('const schedule = () => {'));
  assert.match(runPlexSync, /isFirestoreReadBrakeEngaged\(uid\)\) return;/);
  assert.match(read('src/components/HomeNotifications.tsx'), /createListenerReadMeter\(uid, 'news:bell'\)/);
  assert.match(read('src/components/ShowNewsFeed.tsx'), /createListenerReadMeter\(currentUser\.uid, 'news:feed'\)/);
  assert.match(read('src/store/liveDownloadStoreCore.ts'), /createListenerReadMeter\(uid, 'downloads:requests'\)/);
  // Revue Codex #1126 : sans includeMetadataChanges, la confirmation serveur d'un cache inchangé n'est jamais émise
  // et sa relecture facturée resterait invisible ; l'instantané de métadonnées seules est ensuite ignoré.
  for (const file of ['src/components/HomeNotifications.tsx', 'src/components/ShowNewsFeed.tsx', 'src/store/liveDownloadStoreCore.ts']) {
    const source = read(file);
    assert.match(source, /\{ includeMetadataChanges: true \},?\s*\n?\s*snapshot => \{\n\s*if \(meterReads\(snapshot\)\) return;/, file);
  }
  const meterSource = read('src/lib/firestoreReadMeter.ts');
  assert.match(meterSource, /const metadataOnly = delivered && Boolean\(snapshot\?\.metadata\) && snapshot\.docChanges\(\)\.length === 0;/);

  const meter = read('src/lib/firestoreReadMeter.ts');
  const brakeMessage = meter.match(/appLogger\.error\('sync', `(\[Firestore\] Budget de lectures atteint)/)?.[1];
  assert.ok(brakeMessage);
  assert.equal(classifyClientOperationalLog('sync', 'error', `${brakeMessage} (40000)`), 'FIRESTORE_CLIENT_SYNC_FAILED');
  assert.equal(classifyClientOperationalLog('sync', 'warn', '[Firestore] Budget de lectures : 20000 lectures serveur'), null, 'l’alerte reste locale');
});
