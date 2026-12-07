import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DESKTOP_SHELL_QUERY, desktopNavigationTabIds, resolveShellMode } from '../src/features/navigation/desktopShell.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('SEENIT-UX-026 #467 shell desktop : uniquement la PWA Web sur grand écran, jamais l’APK', () => {
  assert.equal(DESKTOP_SHELL_QUERY, '(min-width: 1024px)');
  assert.equal(resolveShellMode({ native: false, wide: true }), 'desktop');
  assert.equal(resolveShellMode({ native: false, wide: false }), 'mobile');
  // Une tablette ou un Chromebook Android garde le shell mobile de l'APK.
  assert.equal(resolveShellMode({ native: true, wide: true }), 'mobile');
  assert.equal(resolveShellMode({ native: true, wide: false }), 'mobile');
});

test('SEENIT-UX-026 #467 barre latérale : ordre du contrat et Téléchargements conditionnel', () => {
  assert.deepEqual(desktopNavigationTabIds(true), ['watchlist', 'discover', 'downloads', 'profile']);
  assert.deepEqual(desktopNavigationTabIds(false), ['watchlist', 'discover', 'profile']);
  const nav = read('src/components/DesktopSideNav.tsx');
  // Même bouton que la barre basse : état actif accessible, appui long et double appui conservés.
  assert.match(nav, /<NavigationTabButton key=\{tab\.id\} tab=\{tab\} active=\{rootTab === tab\.id\}/);
  assert.match(nav, /aria-label="Navigation principale"/);
});

test('SEENIT-UX-026 #467 l’appli monte soit la barre latérale, soit la barre basse', () => {
  const app = read('src/App.tsx');
  assert.match(app, /const desktopShell = usePublishedShellMode\(\) === 'desktop';/);
  assert.match(app, /\{desktopShell \? <DesktopSideNav[\s\S]*?\/> : <BottomNav[\s\S]*?\/>\}/);
  assert.match(app, /className="app-frame w-full max-w-md /);
});

test('SEENIT-UX-026 #467 styles desktop : toute adaptation d’écran dépend de html[data-shell=desktop]', () => {
  const css = read('src/components/desktopShell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(match => match[1].trim());
  assert.ok(selectors.length > 20);
  for (const selector of selectors) {
    for (const part of selector.split(',').map(entry => entry.trim())) {
      // Seuls les composants propres au desktop (barre latérale, colonnes de la fiche) ont des règles libres :
      // ils ne sont jamais rendus par le shell mobile.
      if (/^\.(?:desktop-nav|mdx-desktop)/.test(part)) continue;
      assert.match(part, /^:root\[data-shell=desktop\]/, `règle non bornée au desktop : ${part}`);
    }
  }
  // Revue #1137 : le logotype d'À voir reste masqué sur desktop (il est dans la barre latérale).
  assert.match(css, /:root\[data-shell=desktop\] \.home-wordmark \{ display: none; \}/);
});

test('SEENIT-UX-026 #467 fiche média : deux colonnes sur desktop, ordre mobile inchangé', () => {
  const view = read('src/screens/ShowDetailView.tsx');
  assert.match(view, /: <>\{detailLead\}\{detailActions\}\{detailSynopsis\}\{detailSeasons\}\{detailWhere\}\{detailTail\}<\/>\}/);
  assert.match(view, /<div className="mdx-desktop__main">\{detailLead\}\{detailSynopsis\}\{detailSeasons\}\{detailTail\}<\/div>/);
  assert.match(view, /<aside className="mdx-desktop__aside" aria-label="Suivi et visionnage">\{detailActions\}\{detailWhere\}<\/aside>/);
});

test('SEENIT-UX-026 #467 Réglages en deux volets : la liste reste utilisable quand un réglage est ouvert (revue Codex #1130)', () => {
  const layer = read('src/components/ui/DialogLayer.tsx');
  // Seul un sous-écran Réglages non bloquant épargne la liste des Réglages, et seulement sur grand écran : le mobile reste inchangé.
  assert.match(layer, /if \(active\.dataset\.dialogBlocking === 'false' && active\.hasAttribute\('data-settings-subscreen'\) && child\.hasAttribute\('data-settings-root'\)\s+&& document\.documentElement\.dataset\.shell === 'desktop'\) continue;/);
  assert.match(read('src/components/settings/SettingsUi.tsx'), /blocking=\{false\}\s+data-settings-layer=""\s+data-settings-subscreen=""/);
  assert.match(read('src/screens/ProfileScreen.tsx'), /data-settings-root=""/);
});

test('SEENIT-UX-026 #467 changer de shell resynchronise les surfaces inertes (revue Codex #1130)', () => {
  assert.match(read('src/components/ui/DialogLayer.tsx'), /new MutationObserver\(\(\) => syncBackground\(\)\)\.observe\(document\.documentElement, \{ attributes: true, attributeFilter: \['data-shell'\] \}\);/);
});

test('SEENIT-UX-026 #467 le compte de la barre latérale ouvre toujours les Réglages, même avec « Moi » déjà monté (revue Codex #1130)', () => {
  // changeTab ferme les superpositions (app-close-modals) avant ; l'ouverture explicite arrive ensuite.
  assert.match(read('src/App.tsx'), /onOpenSettings=\{\(\) => \{ handleTabChange\('settings'\); requestAnimationFrame\(\(\) => window\.dispatchEvent\(new CustomEvent\('profile-open-settings'\)\)\); \}\}/);
  assert.match(read('src/screens/ProfileScreen.tsx'), /const open = \(\) => setShowSettings\(true\);\s+window\.addEventListener\('profile-open-settings', open\);/);
  assert.match(read('src/features/navigation/useNavigation.ts'), /const changeTab = useCallback\(\(tab: AppTab\) => \{\s+window\.dispatchEvent\(new CustomEvent\('app-close-modals'\)\);/);
});

test('SEENIT-UX-026 #467 Téléchargements : deux colonnes pour les cartes, grilles d’affiches pleine largeur (revue Codex #1130)', () => {
  const css = read('src/components/desktopShell.css');
  assert.match(css, /:root\[data-shell=desktop\] \.downloads-section:not\(\.downloads-recent\) \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.doesNotMatch(css, /\.downloads-section \{ display: grid/);
  assert.match(read('src/components/RecentImportsRail.tsx'), /className=\{`downloads-section downloads-recent/);
});
