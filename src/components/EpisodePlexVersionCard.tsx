import { lazy, Suspense, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useDownloadConfigStore } from '../store/downloadConfigStore';
import { isDownloadFeatureEnabled } from '../features/downloads/downloadFeatureVisibility';
import { episodePresenceKey } from '../features/downloads/episodePresenceKey';
import { presentEpisodeItem } from '../features/downloads/plexVersionReplacement';
import type { MediaPresenceData } from '../store/mediaPresenceStore';
const AlternativeReleaseModal = lazy(() => import('./AlternativeReleaseModal').then(module => ({ default: module.AlternativeReleaseModal })));

/**
 * #1204 — Retour terrain du 21/12/2026 (« mon épisode n'était pas lisible sur Plex, j'ai voulu télécharger une autre
 * version, impossible ») : sur la fiche d'un épisode déjà présent dans Sonarr, « Autre version » ouvre les versions de
 * Sonarr pour cet épisode exact ; la version choisie remplace celle de Plex une fois téléchargée.
 */
export function EpisodePlexVersionCard({ title, tmdbId, tvdbId, imdbId, season, episode, episodeTitle, presence, posterPath }: { title: string; tmdbId?: number | string; tvdbId?: number | string; imdbId?: string; season: number; episode: number; episodeTitle?: string; presence: MediaPresenceData; posterPath?: string | null }) {
  const available = useDownloadConfigStore(state => isDownloadFeatureEnabled(state) && Boolean(state.sonarrUrl && state.sonarrApiKey));
  const [open, setOpen] = useState(false);
  if (!available || !(Number(tmdbId) > 0) || presence.episodesHasFile?.[episodePresenceKey(season, episode)] !== true) return null;
  const code = `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  const item = presentEpisodeItem({ title, tmdbId: Number(tmdbId), tvdbId: Number(tvdbId) || undefined, imdbId, season, episode, episodeTitle, posterPath: posterPath || undefined });
  return <section data-episode-plex-version={code} className="rounded-2xl p-3 bg-[#141417] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] flex items-center gap-3">
    <p className="flex-1 min-w-0 text-[13px] leading-snug text-zinc-400"><span className="block text-[13.5px] font-bold text-zinc-100">Fichier illisible sur Plex ?</span>Télécharge une autre version, elle remplacera l’actuelle.</p>
    <button type="button" onClick={() => setOpen(true)} aria-label={`Autre version de ${code}`} className="shrink-0 min-h-11 px-3.5 rounded-xl bg-[#1C1C1F] text-[13.5px] font-extrabold text-[#F2C36B] shadow-[inset_0_0_0_1px_rgba(229,169,61,0.4)] flex items-center gap-1.5"><RefreshCw size={15} aria-hidden="true" />Autre version</button>
    {open && <Suspense fallback={<span role="status">Ouverture des versions…</span>}><AlternativeReleaseModal item={item} replaceOnPlex onClose={() => setOpen(false)} /></Suspense>}
  </section>;
}
