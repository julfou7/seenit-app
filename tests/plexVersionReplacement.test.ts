import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  forceReplacementImport, forgetReplacement, isBlockedByExistingFile, presentEpisodeItem, readReplacementIntents,
  rememberReplacement, replacementIntentFor
} from '../src/features/downloads/plexVersionReplacement.ts';
import { isAllowedServiceProxyPath } from '../src/features/downloads/downloadBackendSecurity.ts';
import type { LiveDownloadItem } from '../src/services/sonarrRadarrLive.ts';

const blocked = (overrides: Partial<LiveDownloadItem> = {}): LiveDownloadItem => ({
  id: 'sonarr_51', mediaType: 'tv', title: 'Dexter S02E05', seriesTitle: 'Dexter', tmdbId: 1405, tvdbId: 79349,
  seasonNumber: 2, episodeNumber: 5, size: 1, sizeleft: 0, progress: 100, status: 'warning', statusText: 'Import bloqué',
  errorMessage: 'Not an upgrade for existing episode file(s)', downloadId: 'abcdef0123456789abcdef0123456789abcdef01', ...overrides
});
const memory = () => { const values = new Map<string, string>(); return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } }; };

test('SEENIT-DOWNLOAD-013 #1204 un épisode déjà sur Plex ouvre « Autre version » pour son épisode exact', () => {
  const item = presentEpisodeItem({ title: 'Dexter', tmdbId: 1405, season: 2, episode: 5 });
  assert.deepEqual([item.mediaType, item.tmdbId, item.seasonNumber, item.episodeNumber, item.downloadId], ['tv', 1405, 2, 5, undefined],
    'aucun identifiant de transfert : rien n’est annulé ni pris pour « Actuelle »');
  const card = readFileSync('src/components/EpisodePlexVersionCard.tsx', 'utf8');
  assert.match(card, /presence\.episodesHasFile\?\.\[episodePresenceKey\(season, episode\)\] !== true\) return null/, 'seulement si Sonarr a le fichier');
  assert.match(card, /<AlternativeReleaseModal item=\{item\} replaceOnPlex /);
  assert.match(readFileSync('src/screens/EpisodeDetailModalCore.tsx', 'utf8'), /<EpisodePlexVersionCard title=/);
  const modal = readFileSync('src/components/AlternativeReleaseModal.tsx', 'utf8');
  assert.match(modal, /if \(replaceOnPlex && item\.tmdbId[^)]*\) \{\s*rememberReplacement\(/, 'la demande de remplacement est mémorisée après l’envoi');
  // Sonarr refuse « pas une amélioration » au grab interactif : ce refus seul n'empêche plus de choisir.
  assert.match(readFileSync('src/services/arrManualReleases.ts', 'utf8'), /const EXISTING_FILE_REJECTION = \/existing \(\?:episode \)\?file\|not an upgrade\/i;/);
});

test('SEENIT-DOWNLOAD-013 #1204 seul un transfert Sonarr refusé pour fichier existant se remplace', () => {
  assert.equal(isBlockedByExistingFile(blocked()), true);
  assert.equal(isBlockedByExistingFile(blocked({ errorMessage: 'Pas une amélioration de la version déjà présente' })), true);
  assert.equal(isBlockedByExistingFile(blocked({ errorMessage: 'No files found are eligible for import' })), false, 'autre refus');
  assert.equal(isBlockedByExistingFile(blocked({ id: 'radarr_51', mediaType: 'movie' })), false, 'film : hors périmètre');
  assert.equal(isBlockedByExistingFile(blocked({ downloadId: undefined })), false, 'transfert sans identifiant exact');
});

test('SEENIT-DOWNLOAD-013 #1204 demande de remplacement : épisode exact, 7 jours, oubliée après usage', () => {
  const storage = memory();
  const now = 1_000_000_000_000;
  rememberReplacement({ tmdbId: 1405, season: 2, episode: 5 }, storage, now);
  rememberReplacement({ tmdbId: 1405, season: 2, episode: 5 }, storage, now + 1);
  const intents = readReplacementIntents(storage, now + 2);
  assert.equal(intents.length, 1, 'pas de doublon');
  assert.ok(replacementIntentFor(blocked(), intents));
  assert.equal(replacementIntentFor(blocked({ episodeNumber: 6 }), intents), undefined, 'autre épisode : rien de forcé');
  assert.equal(replacementIntentFor(blocked({ tmdbId: 9 }), intents), undefined, 'autre série : rien de forcé');
  assert.equal(readReplacementIntents(storage, now + 8 * 24 * 60 * 60_000).length, 0, 'expirée après 7 jours');
  forgetReplacement({ tmdbId: 1405, season: 2, episode: 5 }, storage, now + 3);
  assert.equal(readReplacementIntents(storage, now + 4).length, 0);
});

test('SEENIT-DOWNLOAD-013 #1204 import forcé : seuls les fichiers de cet épisode, refusés pour fichier existant', async () => {
  const gets: string[] = [];
  const posts: Array<{ url: string; body: { name: string; importMode: string; files: Array<{ path: string; episodeIds: number[]; seriesId: number }> } }> = [];
  const episode = (id: number, seasonNumber: number, episodeNumber: number) => ({ id, seasonNumber, episodeNumber });
  const files = [
    { path: 'D:/dl/Dexter.S02E05.mkv', series: { id: 7, tvdbId: 79349 }, episodes: [episode(55, 2, 5)], quality: { quality: { name: 'WEBDL-1080p' } }, rejections: [{ reason: 'Not an upgrade for existing episode file(s)', type: 'permanent' }] },
    { path: 'D:/dl/sample.mkv', series: { id: 7 }, episodes: [episode(55, 2, 5)], rejections: [{ reason: 'Sample', type: 'permanent' }] },
    { path: 'D:/dl/Dexter.S02E06.mkv', series: { id: 7 }, episodes: [episode(56, 2, 6)], rejections: [] },
    { path: 'D:/dl/Other.S02E05.mkv', series: { id: 8, tvdbId: 1 }, episodes: [episode(99, 2, 5)], rejections: [] }
  ];
  const ports = { get: async (url: string) => { gets.push(url); return files; }, post: async (url: string, body: unknown) => { posts.push({ url, body: body as typeof posts[number]['body'] }); return {}; } };
  const count = await forceReplacementImport({ sonarrUrl: 'http://pc:8989/', sonarrApiKey: 'k' }, blocked(), ports);
  assert.equal(count, 1);
  assert.equal(gets[0], 'http://pc:8989/api/v3/manualimport?downloadId=ABCDEF0123456789ABCDEF0123456789ABCDEF01&filterExistingFiles=false');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'http://pc:8989/api/v3/command');
  assert.deepEqual([posts[0].body.name, posts[0].body.importMode], ['ManualImport', 'auto']);
  assert.deepEqual(posts[0].body.files.map(file => [file.path, file.seriesId, file.episodeIds]), [['D:/dl/Dexter.S02E05.mkv', 7, [55]]]);

  posts.length = 0;
  files.splice(0, 1);
  await assert.rejects(forceReplacementImport({ sonarrUrl: 'http://pc:8989', sonarrApiKey: 'k' }, blocked(), ports), /rien n’a été remplacé/);
  assert.equal(posts.length, 0, 'aucun import sans fichier exact');
  await assert.rejects(forceReplacementImport({ sonarrUrl: 'http://pc:8989', sonarrApiKey: 'k' }, blocked({ errorMessage: 'Sample' }), ports), /n’attend pas de remplacement/);
});

test('SEENIT-DOWNLOAD-013 #1204 l’import forcé passe en PWA et reste un choix explicite ou demandé', () => {
  assert.equal(isAllowedServiceProxyPath('http://pc:8989/api/v3/manualimport?downloadId=X&filterExistingFiles=false', 'GET'), true);
  assert.equal(isAllowedServiceProxyPath('http://pc:8989/api/v3/manualimport', 'POST'), false, 'aucune écriture directe sur manualimport');
  const card = readFileSync('src/components/DownloadItemCard.tsx', 'utf8');
  assert.match(card, /\{toFix && isBlockedByExistingFile\(item\) && <button[^>]*onClick=\{replacePlex\}>/);
  assert.match(readFileSync('src/App.tsx', 'utf8'), /import\('\.\/features\/downloads\/plexReplacementRunner'\)\.then\(module => \{ if \(!cancelled\) stop = module\.startPlexReplacementWatch\(\); \}\)/, 'veille chargée à la demande, hors bundle d’entrée');
  const runner = readFileSync('src/features/downloads/plexReplacementRunner.ts', 'utf8');
  assert.match(runner, /if \(attempted\.has\(key\) \|\| !replacementIntentFor\(item, intents\)\) continue;/, 'automatique seulement pour une demande mémorisée, une fois');
});
