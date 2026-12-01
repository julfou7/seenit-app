import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { downloadProblem, QBITTORRENT_UNREACHABLE } from '../src/features/downloads/downloadGroups.ts';

// Retour terrain du 01/12 : qBittorrent fermé sur le PC, les films « À régler » affichaient « Recherche impossible :
// Erreur HTTP 500 » alors que Moi > Connexions disait déjà « Injoignable ».
test('une recherche en échec nomme qBittorrent injoignable quand la sonde le sait', () => {
  const problem = downloadProblem('Recherche impossible : Erreur HTTP 500', { qbittorrentUnreachable: true });
  assert.equal(problem.title, QBITTORRENT_UNREACHABLE);
  assert.match(problem.hint, /ouvre-le sur ton PC/);
  assert.doesNotMatch(problem.hint, /HTTP 500/);
});

test('sans sonde en échec, le message reste celui du service', () => {
  assert.notEqual(downloadProblem('Recherche impossible : Erreur HTTP 500').title, QBITTORRENT_UNREACHABLE);
  assert.notEqual(downloadProblem('Recherche impossible : Erreur HTTP 500', { qbittorrentUnreachable: false }).title, QBITTORRENT_UNREACHABLE);
});

test('une autre panne n’est pas attribuée à qBittorrent', () => {
  assert.notEqual(downloadProblem('Aucune source depuis 2 h', { qbittorrentUnreachable: true }).title, QBITTORRENT_UNREACHABLE);
  assert.notEqual(downloadProblem('Manual import required', { qbittorrentUnreachable: true }).title, QBITTORRENT_UNREACHABLE);
});

test('l’écran Téléchargements lit la même sonde que Moi > Connexions', () => {
  const screen = readFileSync('src/screens/DownloadsScreenCore.tsx', 'utf8');
  assert.match(screen, /useIntegrationHealth\(config\)/);
  assert.match(screen, /Ouvre qBittorrent sur ton PC, puis relance la recherche\./);
  assert.match(screen, /qbittorrentUnreachable=\{qbittorrentUnreachable\}/);
  // Retour du 01/12 : la météo complète des services, pas seulement qBittorrent, sans passer par le profil.
  assert.match(screen, /className="downloads-health" aria-label="État des services"/);
});
