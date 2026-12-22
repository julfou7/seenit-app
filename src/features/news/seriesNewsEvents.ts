import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { appLogger } from '../../store/logStore';
import { newsEventId } from './newsEventId';

type UpcomingEpisode = { season_number: number; episode_number: number; air_date: string };

/**
 * Actualités d'une série produites par la synchro des détails (annulation, fin, nouvelle saison, date annoncée,
 * dernière saison). #437 : chargé à la demande pour ne pas alourdir le démarrage ; chaque actualité porte un
 * identifiant stable (`newsEventId`) pour que la PWA et l'APK du même compte ne la dupliquent pas.
 */
export async function recordSeriesNews(params: {
  userUid: string;
  showId: string;
  showToSync: { title: string; tmdbStatus?: string; nextEpisodeToAir?: { air_date?: string | null; season_number?: number } | null };
  details: { status?: string; number_of_seasons?: number; type?: string };
  nextEpisodeToAir: UpcomingEpisode | null | undefined;
  isEnded: boolean;
  lastSeasonNum: number;
}): Promise<void> {
  const { userUid, showId, showToSync, details, nextEpisodeToAir, isEnded, lastSeasonNum } = params;
  // 1. DÉTECTION D'ANNULATION
  if (showToSync.tmdbStatus !== 'Canceled' && details.status === 'Canceled') {
    try {
      await setDoc(doc(db, 'users', userUid, 'news', newsEventId('CANCELED', String(showId))), {
        type: 'CANCELED',
        showId: showId,
        showTitle: showToSync.title,
        message: 'La série a été officiellement annulée.',
        description: `La production a officiellement arrêté « ${showToSync.title} ». Il n'y aura malheureusement pas de nouveaux épisodes.`,
        createdAt: Date.now()
      });
    } catch (newsErr) {
      appLogger.error('system', '[SyncWorker] Error adding CANCELED news:', { error: newsErr instanceof Error ? newsErr.message : String(newsErr) });
    }
  }

  // 1b. DÉTECTION DE FIN DE SÉRIE
  if (showToSync.tmdbStatus !== 'Ended' && details.status === 'Ended') {
    try {
      await setDoc(doc(db, 'users', userUid, 'news', newsEventId('ENDED', String(showId))), {
        type: 'ENDED',
        showId: showId,
        showTitle: showToSync.title,
        message: 'La série est officiellement terminée.',
        description: `La série « ${showToSync.title} » est arrivée à son terme et s'est officiellement achevée après ${details.number_of_seasons || lastSeasonNum} saisons.`,
        createdAt: Date.now()
      });
    } catch (newsErr) {
      appLogger.error('system', '[SyncWorker] Error adding ENDED news:', { error: newsErr instanceof Error ? newsErr.message : String(newsErr) });
    }
  }

  // 2. DÉTECTION DE DATE D'EPISODE / NOUVELLE SAISON / DERNIÈRE SAISON
  if (nextEpisodeToAir && nextEpisodeToAir.air_date) {
    const hadNoAirDate = !showToSync.nextEpisodeToAir || !showToSync.nextEpisodeToAir.air_date;
    const isNewerSeason = showToSync.nextEpisodeToAir &&
      typeof showToSync.nextEpisodeToAir.season_number === 'number' &&
      nextEpisodeToAir.season_number > showToSync.nextEpisodeToAir.season_number;

    if (hadNoAirDate || isNewerSeason) {
      try {
        const isFinal = isEnded && (lastSeasonNum > 1 || details.type === 'Miniseries');
        const newsType = isFinal
          ? 'FINAL_SEASON'
          : (nextEpisodeToAir.episode_number === 1 ? 'NEW_SEASON' : 'DATE_ANNOUNCED');
        const msg = isFinal
          ? `La Saison ${nextEpisodeToAir.season_number} sera la dernière de la série !`
          : `La Saison ${nextEpisodeToAir.season_number} arrive le ${nextEpisodeToAir.air_date}.`;
        const desc = isFinal
          ? `Il a été officiellement confirmé que la Saison ${nextEpisodeToAir.season_number} sera l'ultime chapitre qui conclura « ${showToSync.title} ».`
          : (nextEpisodeToAir.episode_number === 1
              ? `Une nouvelle saison arrive prochainement pour « ${showToSync.title} ». Le premier épisode est prévu pour le ${nextEpisodeToAir.air_date}.`
              : `La diffusion se poursuit avec l'épisode ${nextEpisodeToAir.episode_number} de la saison ${nextEpisodeToAir.season_number} prévu le ${nextEpisodeToAir.air_date}.`);

        const docData: Record<string, unknown> = {
          type: newsType,
          showId: showId,
          showTitle: showToSync.title,
          message: msg,
          description: desc,
          createdAt: Date.now(),
          // #1211 : l'écran Actualités date la carte (et la retire une fois passée) sans relire le texte.
          seasonNumber: nextEpisodeToAir.season_number,
          episodeNumber: nextEpisodeToAir.episode_number,
          airDate: nextEpisodeToAir.air_date
        };

        // Firestore n'accepte pas de champs undefined, nettoyer tout champ indéfini par sécurité
        Object.keys(docData).forEach(key => {
          if (docData[key] === undefined) {
            delete docData[key];
          }
        });

        // #437 : même événement = même document, que la PWA ou l'APK le détecte (l'état « lu » le suit).
        const eventKey = `S${nextEpisodeToAir.season_number}E${nextEpisodeToAir.episode_number}`;
        await setDoc(doc(db, 'users', userUid, 'news', newsEventId(newsType, String(showId), eventKey)), docData);
      } catch (newsErr) {
        appLogger.error('system', '[SyncWorker] Error adding DATE_ANNOUNCED/NEW_SEASON/FINAL_SEASON news:', { error: newsErr instanceof Error ? newsErr.message : String(newsErr) });
      }
    }
  }

}
