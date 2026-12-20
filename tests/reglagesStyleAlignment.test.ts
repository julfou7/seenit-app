import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// #806 : Moi et Réglages servent de modèle ; les écrans restants reprennent leur casse, leurs surfaces et leurs tailles.
const aligned = ['src/components/ShowNewsFeed.tsx', 'src/screens/EpisodeDetailModalCore.tsx', 'src/components/DownloadConfigSection.tsx'];

test('#806 fiche épisode, Actualités et téléchargements sans étiquettes en majuscules espacées ni fonds zinc hérités', () => {
  for (const file of aligned) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /text-\[(?:9|10)px\][^"]*uppercase|uppercase[^"]*text-\[(?:9|10)px\]/, `${file} : plus d'étiquette de 9-10 px en majuscules`);
    assert.doesNotMatch(source, /font-black uppercase text-zinc-500/, `${file} : libellés en casse normale`);
  }
  const episode = readFileSync('src/screens/EpisodeDetailModalCore.tsx', 'utf8');
  assert.match(episode, /className="relative bg-\[#0B0B0D\] w-full max-w-md/, 'fond de page des Réglages');
  assert.match(readFileSync('src/components/DownloadConfigSection.tsx', 'utf8'), /rounded-\[20px\] bg-\[#141417\] p-3\.5/, 'carte des Réglages, sans bordure');
  assert.match(readFileSync('src/screens/reglages.css', 'utf8'), /\.reg-card\{padding:16px;border-radius:20px;background:#141417/, 'le modèle Réglages reste la référence');
});
