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
  // Retour terrain du 20/12 (1.4.379) : la page de configuration reprend aussi l'en-tête, les champs et le bouton secondaire des Réglages.
  const config = readFileSync('src/components/DownloadConfigSection.tsx', 'utf8');
  assert.doesNotMatch(config, /bg-zinc-950|border-\[#E5A93D\]\/20 bg-\[#E5A93D\]/, 'plus de champ noir ni de carte bordée d’or');
  assert.match(config, /min-h-\[46px\] rounded-\[14px\] border border-white\/\[0\.14\] bg-\[#1C1C1F\]/, 'bouton secondaire des Réglages');
  assert.match(readFileSync('src/screens/DownloadsScreenCore.tsx', 'utf8'), /text-\[24px\] font-extrabold tracking-\[-0\.025em\] leading-tight">Configuration<\/h1>/, 'titre de page des Réglages');
  assert.match(readFileSync('src/screens/reglages.css', 'utf8'), /\.reg-card\{padding:16px;border-radius:20px;background:#141417/, 'le modèle Réglages reste la référence');
});
