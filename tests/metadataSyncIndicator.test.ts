import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeMetadataSync } from '../src/features/shows/metadataSyncPresentation.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('SEENIT-UX-027 #1228 la mise à jour des séries dit la série en cours et un vrai avancement', () => {
  assert.deepEqual(describeMetadataSync({ current: 'Braqueurs : La série', total: 11, pending: 9 }), { percent: 18, count: '3 / 11', message: 'Mise à jour de Braqueurs : La série' });
  assert.deepEqual(describeMetadataSync({ current: 'Dexter', total: 1, pending: 1 }), { percent: 0, count: '1 / 1', message: 'Mise à jour de Dexter' });
  assert.equal(describeMetadataSync({ current: 'Dexter', total: 4, pending: 0 }).count, '4 / 4', 'jamais plus que le total');
  assert.equal(describeMetadataSync({ current: '', total: 0, pending: 0 }).percent, 0);
});

test('SEENIT-UX-027 #1228 retour de Ludo : le raccourci Plex ne montre plus la mise à jour des séries', () => {
  const plex = read('src/components/HomeSyncIndicator.tsx');
  assert.doesNotMatch(plex, /state\.syncStatus|Métadonnées/, 'Plex ne lit que sa propre synchro');
  const series = read('src/components/MetadataSyncIndicator.tsx');
  assert.match(series, /return status \? <ActiveMetadataSync status=\{status\} \/> : null;/, 'visible seulement pendant la mise à jour, fenêtre comprise');
  assert.match(series, /\/brand\/tmdb-logo\.svg/, 'logo TMDB demandé par Julian');
  assert.doesNotMatch(series, /features\/plex|features\/jellyfin|M4\.5 2H12/, 'ni moteur ni logo d’un serveur');
  assert.match(read('src/screens/WatchListView.tsx'), /<MetadataSyncIndicator \/><JellyfinSyncIndicator \/><HomeSyncIndicator \/>/);
});
