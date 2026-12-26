import type { Show } from '../../types';

/**
 * « Remettre dans À voir » (#1177, AUD-FS-15) : la progression et son historique
 * partent ensemble. Vider `seenEpisodes` en gardant `episodeRecords` laissait des
 * visionnages orphelins comptés par l'historique et les stats mais absents de la
 * progression. L'annulation restaure les deux.
 */
export function planToWatchReset(show: Pick<Show, 'status' | 'seenEpisodes' | 'episodeRecords' | 'pastViewings' | 'isArchived'>, now = Date.now()) {
  return {
    updates: { status: 'plan_to_watch' as const, seenEpisodes: [] as string[], episodeRecords: {} as Show['episodeRecords'], pastViewings: {} as NonNullable<Show['pastViewings']>, isArchived: false, updatedAt: now },
    rollback: { status: show.status, seenEpisodes: show.seenEpisodes || [], episodeRecords: show.episodeRecords || {}, pastViewings: show.pastViewings || {}, isArchived: show.isArchived }
  };
}
