import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FILM_PRESENCE_UNVERIFIED, checkFilmBeforeRetry, filmAvailableMessage, runFilmLaunch, type FilmLaunchSteps, type FilmPresence } from '../src/features/downloads/filmLaunch.ts';

/** Faux store de demandes : ce que l'onglet Téléchargements afficherait. */
function harness(presence: () => Promise<FilmPresence | null>, busy = false) {
  const requests = new Map<string, { status: string; message?: string }>();
  const toasts: Array<{ action: string; kind: string }> = [];
  const launched: string[] = [];
  let next = 0;
  const steps: FilmLaunchSteps = {
    isBusy: () => busy || [...requests.values()].some(request => request.status === 'submitting'),
    begin: () => { const id = `opt_${++next}`; requests.set(id, { status: 'submitting' }); return id; },
    readPresence: presence,
    isStillRequested: id => requests.get(id)?.status === 'submitting',
    fail: (id, message) => requests.set(id, { status: 'error', message }),
    dismiss: id => requests.delete(id),
    notify: (action, kind) => toasts.push({ action, kind }),
    launch: async id => { launched.push(id); }
  };
  return { steps, requests, toasts, launched };
}

test('Retour terrain du 02/12 (Jumanji) : la demande est visible dès l’appui, pendant la vérification Plex/Radarr', async () => {
  let release: (value: FilmPresence | null) => void = () => {};
  const { steps, requests, launched } = harness(() => new Promise(resolve => { release = resolve; }));
  const run = runFilmLaunch(steps);
  assert.deepEqual([...requests.values()], [{ status: 'submitting' }], 'la carte existe avant la fin de la vérification');
  // Un second appui pendant la vérification voit la demande et ne relance rien.
  assert.equal(await runFilmLaunch(steps), 'busy');
  release({ radarrHasFile: false, plexAvailable: false });
  assert.equal(await run, 'launched');
  assert.deepEqual(launched, ['opt_1'], 'l’envoi reprend la même demande, jamais une seconde');
});

test('vérification sans réponse : la demande reste dans « À régler » avec la raison, au lieu d’un simple toast', async () => {
  const { steps, requests, toasts, launched } = harness(async () => null);
  assert.equal(await runFilmLaunch(steps), 'unverified');
  assert.deepEqual([...requests.values()], [{ status: 'error', message: FILM_PRESENCE_UNVERIFIED }]);
  assert.equal(launched.length, 0, 'rien n’est envoyé sans présence vérifiée');
  assert.equal(toasts.at(-1)?.kind, 'error');

  const thrown = harness(async () => { throw new Error('Plex injoignable'); });
  assert.equal(await runFilmLaunch(thrown.steps), 'unverified', 'une vérification en erreur suit le même chemin, jamais une promesse perdue');
  assert.equal([...thrown.requests.values()][0]?.status, 'error');
});

test('déjà disponible : la demande est fermée et le toast dit où le film se trouve', async () => {
  const plex = harness(async () => ({ plexAvailable: true, plexServer: 'Salon' }));
  assert.equal(await runFilmLaunch(plex.steps), 'available');
  assert.equal(plex.requests.size, 0);
  assert.equal(plex.launched.length, 0, 'un fichier présent n’est jamais remplacé depuis la fiche');
  assert.equal(plex.toasts.at(-1)?.action, 'Déjà disponible sur Plex (Salon) : rien n’a été lancé.');
  assert.equal(filmAvailableMessage({ radarrHasFile: true, plexAvailable: true }), 'Déjà disponible dans Radarr : rien n’a été lancé.');
  assert.equal(filmAvailableMessage({ plexAvailable: true }), 'Déjà disponible sur Plex : rien n’a été lancé.');
});

test('demande annulée pendant la vérification : rien n’est envoyé ; demande déjà en cours : rien n’est créé', async () => {
  let release: (value: FilmPresence | null) => void = () => {};
  const cancelled = harness(() => new Promise(resolve => { release = resolve; }));
  const run = runFilmLaunch(cancelled.steps);
  // Comme le store de production (revue Codex #1127) : « Annuler » garde la carte, en `cancelled`.
  cancelled.requests.set('opt_1', { status: 'cancelled' });
  release({});
  assert.equal(await run, 'cancelled');
  assert.equal(cancelled.launched.length, 0, 'une demande annulée pendant la vérification n’est jamais envoyée');

  const busy = harness(async () => ({}), true);
  assert.equal(await runFilmLaunch(busy.steps), 'busy');
  assert.equal(busy.requests.size, 0);
  assert.equal(busy.toasts.at(-1)?.action, 'Déjà en cours de téléchargement.');
});

test('câblage : la fiche film passe par runFilmLaunch et launchArrDownload reprend la demande créée à l’appui', () => {
  const view = readFileSync('src/screens/ShowDetailView.tsx', 'utf8');
  const launchFilm = view.slice(view.indexOf('const launchFilm = async'), view.indexOf('const cancelFilm = async'));
  assert.match(launchFilm, /begin: \(\) => lifecycle\.beginDownloadRequest\(/);
  assert.match(launchFilm, /fail: lifecycle\.failDownloadRequest/);
  assert.match(launchFilm, /isStillRequested: requestId => useLiveDownloadStore\.getState\(\)\.downloads\.some\(item => item\.id === requestId && item\.status === 'submitting'\)/);
  assert.match(launchFilm, /qualityPreference: quality, notify, requestId \}\)/);
  const launch = readFileSync('src/features/downloads/downloadLaunch.ts', 'utf8');
  assert.match(launch, /const requestId = existingRequestId \|\| beginDownloadRequest\(\{/);
});

test('Revue Codex #1127 : « Relancer » un film repasse par la vérification Plex/Radarr avant de retirer la carte', async () => {
  assert.deepEqual(await checkFilmBeforeRetry(async () => ({ plexAvailable: true, plexServer: 'Salon' })),
    { ok: false, message: 'Déjà disponible sur Plex (Salon) : rien n’a été lancé.', kind: 'info' }, 'un film seulement sur Plex n’est jamais téléchargé par une relance');
  assert.equal((await checkFilmBeforeRetry(async () => null)).ok, false, 'vérification sans réponse : rien n’est relancé');
  assert.equal((await checkFilmBeforeRetry(async () => { throw new Error('réseau'); })).ok, false);
  assert.deepEqual(await checkFilmBeforeRetry(async () => ({ radarrHasFile: false, plexAvailable: false })), { ok: true });

  const screen = readFileSync('src/screens/DownloadsScreenCore.tsx', 'utf8');
  const retryFailed = screen.slice(screen.indexOf('const handleRetryFailed = async'), screen.indexOf('const handleRetryWaitingGroup = async'));
  assert.ok(retryFailed.indexOf('await filmRetryAllowed(item)') > 0 && retryFailed.indexOf('await filmRetryAllowed(item)') < retryFailed.indexOf('removeDownload(item)'), 'présence vérifiée avant le retrait de la carte « À régler »');
  assert.match(screen, /if \(!presenceChecked && !\(await filmRetryAllowed\(item\)\)\) return;\n[\s\S]*?await launchArrDownload\(/, 'une attente relancée depuis Programmés est vérifiée elle aussi');
  assert.match(screen, /checkPresence\(\{ tmdbId: item\.tmdbId, imdbId: item\.imdbId, mediaType: 'movie', forceRefresh: true \}\)/);
});
