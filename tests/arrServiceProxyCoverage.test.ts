import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { isAllowedServiceProxyPath } from '../src/features/downloads/downloadBackendSecurity.ts';

/**
 * #896 : tout appel *Arr/qBittorrent construit dans `src/**` doit passer l'allowlist du proxy PWA (`/api/service-proxy`).
 * Sinon la fonction marche en APK (requête directe) mais répond 403 en PWA (#879, #895). Les gabarits
 * `/api/v3/...` et `/api/v2/{torrents,app,auth}/...` sont instanciés (`${…}` → `1`) et vérifiés avec la méthode HTTP
 * écrite à proximité de l'appel, littérale ou portée par l'aide d'appel (GET par défaut).
 */
const ARR_PATH = /\/api\/v(?:3\/|2\/(?:torrents|app|auth)\/)[^`'"\s]*/g;
const METHOD_LITERAL = /['"](GET|POST|PUT|DELETE)['"]/g;
// Méthode portée par l'aide d'appel (`client.del(url)`, `executeDelete(url)`, `post(url, body)`, `CapacitorHttp.post({ url })`).
// `pushExact…Release(…)` publie la release choisie (POST /release/push) via le transport injecté.
const METHOD_CALL = /(?:\b|execute)(post|put|del|delete|patch|push)\w*\s*\(/gi;
const CALL_METHOD: Record<string, string> = { post: 'POST', put: 'PUT', del: 'DELETE', delete: 'DELETE', patch: 'PATCH', push: 'POST' };

// Gabarits génériques dont le chemin vient de l'appelant : chaque appelant passe un chemin littéral déjà couvert ici
// (ex. `request('system/status')`). Toute nouvelle aide générique doit être ajoutée explicitement, avec sa raison.
const GENERIC_HELPERS: Record<string, number> = {
  'src/features/downloads/episodeSeasonPackFallback.ts': 2, // arrRequest(path) et qbit `torrents/${endpoint}` (pause/resume/filePrio)
  'src/features/downloads/programmedCalendar.ts': 3, // arrGet(path), `${isEpisode ? 'episode' : 'movie'}`
  'src/services/arrAvailabilityWatch.ts': 2, // arrGet/arrPost(path)
  'src/services/sonarrRadarrSearch.ts': 8 // requête *Arr générique (lookup, profils, dossiers racine)
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

test('#896 tout chemin *Arr construit dans src passe l’allowlist du proxy PWA', () => {
  const uncovered: string[] = [];
  const generic: Record<string, number> = {};
  let checked = 0;
  for (const file of sourceFiles('src')) {
    const relative = path.relative(process.cwd(), file).split(path.sep).join('/');
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(ARR_PATH)) {
      const template = match[0];
      if (/^\/api\/v\d\/(?:torrents\/)?\$\{/.test(template)) { generic[relative] = (generic[relative] || 0) + 1; continue; }
      const index = match.index ?? 0;
      const around = source.slice(Math.max(0, index - 250), index + 600);
      // Gabarit rangé dans une variable (`const endpoint = …`) : la méthode est cherchée autour de chaque usage.
      const variable = source.slice(source.lastIndexOf('\n', index) + 1, index).match(/(?:const|let)\s+(\w+)\s*=\s*`[^`]*$/)?.[1];
      const usages = variable ? [...source.matchAll(new RegExp(`\\b${variable}\\b`, 'g'))].map(found => source.slice(Math.max(0, (found.index ?? 0) - 120), (found.index ?? 0) + 200)) : [];
      const methods = new Set(['GET', ...[around, ...usages].flatMap(text => [
        ...[...text.matchAll(METHOD_LITERAL)].map(found => found[1]),
        ...[...text.matchAll(METHOD_CALL)].map(found => CALL_METHOD[found[1].toLowerCase()])
      ])]);
      const url = `http://arr.local:8989${template.replace(/\$\{[^}]*\}?/g, '1')}`;
      checked++;
      if (![...methods].some(method => isAllowedServiceProxyPath(url, method))) {
        uncovered.push(`${relative}:${source.slice(0, index).split('\n').length} ${[...methods].join('|')} ${template}`);
      }
    }
  }
  assert.ok(checked > 50, `inventaire trop faible (${checked}) : l’extraction des gabarits est cassée`);
  assert.deepEqual(uncovered, [], 'appel *Arr refusé en PWA : élargir l’allowlist (GET seul si possible) ou justifier une exception');
  assert.deepEqual(generic, GENERIC_HELPERS, 'aide générique *Arr ajoutée ou retirée : mettre à jour la liste justifiée');
});

test('#896 négatif : un nouvel appel *Arr hors allowlist serait détecté', () => {
  assert.equal(isAllowedServiceProxyPath('http://arr.local:8989/api/v3/system/backup', 'GET'), false);
  assert.equal(isAllowedServiceProxyPath('http://arr.local:8989/api/v3/series/1?deleteFiles=true', 'DELETE'), false, 'jamais d’effacement de fichiers');
  assert.equal(isAllowedServiceProxyPath('http://arr.local:8989/api/v3/history/since?date=1', 'GET'), true);
});
