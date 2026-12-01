import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('SEENIT-UX-020 #874 un seul jeton « titre média » en or, utilisé par toutes les surfaces film et série', () => {
  const index = read('src/index.css');
  assert.match(index, /:root \{ --seenit-media-title: #F2C36B; \}/);
  assert.match(index, /\.seenit-media-title \{ color: var\(--seenit-media-title\); \}/);
  // Explorer : grille, aperçu par appui long, grand visuel, résultats de recherche ; Moi › Ma liste réutilise la grille.
  const grid = read('src/components/GridMediaCard.tsx');
  assert.match(grid, /<h3 className="seenit-media-title text-xs font-bold truncate w-full" title=\{displayTitle\}>/);
  assert.match(grid, /className="seenit-media-title text-\[22px\] font-extrabold hover:text-\[#E5A93D\]/);
  assert.match(read('src/screens/LibraryScreen.tsx'), /<GridMediaCard/);
  assert.match(read('src/screens/DiscoverHero.tsx'), /<h2 className="seenit-media-title text-\[38px\] font-extrabold uppercase/);
  // Exception voulue le 07/11 (USR-2026-11-07-001) : résultats de recherche en blanc, terme cherché en or.
  const search = read('src/components/DiscoverSearchResults.tsx');
  assert.doesNotMatch(search, /seenit-media-title/);
  const explorer = read('src/screens/explorer.css');
  assert.match(explorer, /\.explorer-row-text strong\{font-size:15px;font-weight:600;line-height:1\.35;color:#d4d4d8;/);
  assert.match(explorer, /\.explorer-row-text mark\{color:#F2C36B;font-weight:800;background:transparent\}/);
  // Fiche personnage (Son parcours), fiche acteur (Vus ensemble, filmographie), saga et franchise, fiche épisode, Télécharger.
  assert.match(explorer, /\.character-parcours \.history-entry__text h3\{color:var\(--seenit-media-title\)\}/);
  // Retour v1.4.295 : la fiche acteur reprend la carte d'Explorer (GridMediaCard), donc le même jeton or ;
  // depuis #958 une seule fabrique de carte sert toutes ses sections.
  assert.equal((read('src/components/MovieActorProfile.tsx').match(/<GridMediaCard media=\{toMedia\(credit\)\}/g) || []).length, 1);
  assert.doesNotMatch(read('src/components/movieActorProfile.css'), /--seenit-media-title:#fff/);
  assert.match(read('src/screens/mediaDetail/detailSections.tsx'), /<span className="seenit-media-title text-\[15px\] font-bold line-clamp-2">\{part\.title \|\| part\.name\}<\/span>/);
  assert.equal((read('src/screens/EpisodeDetailModalCore.tsx').match(/<span className="seenit-media-title text-\[13px\] font-bold truncate">\{show\?\.title \|\| tmdbShowTitle \|\| 'Retour'\}<\/span>/g) || []).length, 2, 'pastille de retour « SÉRIE · … »');
  assert.match(read('src/screens/downloads.css'), /\.download-card__title \{ color:var\(--seenit-media-title\);/);
});
