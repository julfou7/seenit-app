import type { Show } from '../types';
import { CALENDAR_DATES_REVISION, needsCalendarDatesRefresh } from '../features/shows/calendarDatesRevision';
import { appLogger } from '../store/logStore';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { getPlexSyncRetryAt } from '../features/plex/plexSyncRetry';
import { useEffect, useRef } from 'react';
import { type InactivityArchiveFields, inactivityArchiveNotification, isNewInactivityArchive, reconcileArchive, reconcileSeriesStatus, selectFinishedShowsToRecheck } from '../features/shows/seriesRevival';
import { buildSeasonProgressEvidence, needsSeasonProgressRefresh, hasSeasonReleaseDue } from '../features/shows/seasonProgressEvidence';
import { readEffectiveNotificationPreferences } from '../features/notifications/notificationPreferences.ts';
import { readUserScopedJson } from '../lib/userIsolation';
import { lastAutoSyncRun, writeAutoSyncRun } from '../lib/autoSyncThrottle';
import { isFirestoreReadBrakeEngaged } from '../lib/firestoreReadBudget';
import { meterOneShotRead } from '../lib/firestoreReadMeter';
import { db, auth, sendNativeNotification } from '../lib/firebase';
import { doc, updateDoc, getDoc, getDocs, collection, addDoc, deleteField } from 'firebase/firestore';
import { tmdb } from '../features/shows/tmdb';
import { getNextEpisodeNumber, computeAutoArchiveStatus, getTodayStr } from '../lib/utils';
import { useSyncStore } from '../store/syncStore';
import { useShowsStore } from '../store/showsStore';
import { performPlexSync } from '../features/plex/syncPlex';
import { getPlexLastSyncTimestamp, getStoredPlexToken } from '../features/plex/plexStorage';
import { PLEX_AUTO_SYNC_INTERVAL_MS, PLEX_AUTO_SYNC_RETRY_MS } from '../features/plex/plexAutoSync';
import { buildNewsNotificationVisual } from '../features/notifications/newsNotificationVisual';

/** `complete: false` : au moins une série n'a pas pu être lue (fournisseur indisponible, quota) ; le passage sera retenté. */
/** Saison TMDB détaillée gardée pendant une synchro : seuls ces champs sont lus avant l'écriture. */
type TmdbSeasonPayload = { season_number: number; episode_count: number; episodes?: Array<{ episode_number: number; air_date?: string | null; episode_type?: string | null; name?: string; runtime?: number | null; still_path?: string | null }> } & Record<string, unknown>;

export async function performDetailsSync(forceAll = false): Promise<{ success: boolean; syncedCount: number; complete?: boolean; error?: string }> {
  const setSyncStatus = useSyncStore.getState().setSyncStatus;
  const setQuotaExceeded = useSyncStore.getState().setQuotaExceeded;

  if (forceAll) {
    useSyncStore.getState().resetQuotaError();
  }

  const isQuotaExceeded = useSyncStore.getState().isQuotaExceeded;
  if (isQuotaExceeded) {
    setSyncStatus(null);
    return { success: false, syncedCount: 0, error: 'Quota Firestore dépassé' };
  }

  const user = auth.currentUser;
  if (!user) {
    setSyncStatus(null);
    return { success: false, syncedCount: 0, error: 'Utilisateur non connecté' };
  }

  const userUid = user.uid;
  let changesMade = false;
  let syncedCount = 0;

  try {
    // Fetch shows ONCE for sync purposes instead of depending on the live store
    const showsSnap = await getDocs(collection(db, 'users', userUid, 'shows'));
    meterOneShotRead(userUid, 'shows:detailsSync', showsSnap);
    if (showsSnap.empty) {
      setSyncStatus(null);
      return { success: true, syncedCount: 0 };
    }

    const shows = showsSnap.docs.map(doc => ({ ...doc.data(), id: String(doc.id) } as Show & { tmdb_id?: number; seasons?: unknown[] }));

    // 0. MASS UPDATE PASS: Auto-archive or unarchive existing TV shows
    // Retour du 25/11 : seule cette passe archive une série inactive depuis 3 ans, et elle seule l'annonce.
    const inactivityArchived: typeof shows = [];
    for (const s of shows) {
      if (s.mediaType !== 'tv') continue;
      // SEENIT-DATA-008 : une archive manuelle n'est jamais levée par le calcul automatique.
      const passNow = Date.now();
      const computedArchived = reconcileArchive(s, computeAutoArchiveStatus(s), { now: passNow, archiveInactive: true });
      if (s.isArchived !== computedArchived) {
        appLogger.info('system', `[SyncWorker] Mise à jour de l'archive de « ${s.title} » : isArchived = ${computedArchived}`);
        const forInactivity = isNewInactivityArchive(s, computedArchived, passNow);
        try {
          await updateDoc(doc(db, 'users', userUid, 'shows', String(s.id)), {
            isArchived: computedArchived,
            ...(forInactivity ? { archiveSource: 'inactivity', inactivityArchivedAt: passNow } : !computedArchived && (s as InactivityArchiveFields).archiveSource === 'inactivity' ? { archiveSource: null } : {}),
            updatedAt: passNow
          });
          s.isArchived = computedArchived;
          if (forInactivity) inactivityArchived.push(s);
          changesMade = true;
        } catch (err) {
          appLogger.error('system', `[SyncWorker] Error mass updating ${s.title}:`, { error: err instanceof Error ? err.message : String(err) });
        }
      }
    }

    if (inactivityArchived.length) await announceInactivityArchives(userUid, inactivityArchived);

    // SEENIT-DATA-008 (#333) : une série terminée/archivée est revérifiée tous les 14 jours (12 par passage) pour
    // découvrir une nouvelle saison ; sans cela elle restait « Revoir la série » malgré des épisodes diffusés.
    const finishedToRecheck = new Set(selectFinishedShowsToRecheck(shows.map(show => ({ ...show, id: String(show.id) }))).map(show => show.id));

    const tvShowsToSync = shows.filter(s => {
      if (s.mediaType !== 'tv') return false;

      // Ne pas resynchroniser les séries abandonnées
      if (s.status === 'dropped') return false;

      if (finishedToRecheck.has(String(s.id))) return true;

      if (forceAll) {
        // En synchronisation forcée (ex: pull-to-refresh), on prend toutes les séries TV
        return true;
      }

      if (needsSeasonProgressRefresh(s)) return true;
      if (hasSeasonReleaseDue(s)) return true;

      // En mode automatique, pas les séries archivées, terminées ou avec statut finalisé
      if (s.isArchived || s.seriesEnded || s.tmdbStatus === 'Ended' || s.tmdbStatus === 'Canceled' || s.status === 'completed') {
        return false;
      }

      // #407 : une série copiée avec l'ancien +1 jour est resynchronisée une fois, même si son prochain
      // épisode (décalé) paraît futur — sinon « dans 7 jours » resterait faux jusqu'à cette fausse date.
      if (needsCalendarDatesRefresh(s)) return true;

      const now = Date.now();

      // RÈGLE D'OR DU AIR_DATE : vérification stricte avant tout appel API
      const airDates = [
        s.nextEpisodeToWatch?.air_date,
        s.nextEpisodeToAir?.air_date
      ].filter(Boolean);

      if (airDates.length > 0) {
        // Si TOUTES les dates de diffusion connues pour le prochain épisode sont dans le futur (air_date > now) :
        // ANNULER L'APPEL API, on sait déjà qu'il n'y a rien de nouveau.
        const hasFutureReleaseOnly = airDates.every(airDateStr => {
          const airMs = new Date(airDateStr).getTime();
          return !isNaN(airMs) && airMs > now;
        });

        if (hasFutureReleaseOnly) {
          return false;
        }

        // Si la date de diffusion est passée ou correspond à aujourd'hui (air_date <= now) :
        // On AUTORISE l'appel API uniquement si on n'a pas encore resynchronisé depuis cette date de diffusion.
        const hasAiredNotSynced = airDates.some(airDateStr => {
          const airMs = new Date(airDateStr).getTime();
          return !isNaN(airMs) && airMs <= now && (!s.lastSyncedAt || s.lastSyncedAt < airMs);
        });

        if (hasAiredNotSynced) {
          return true;
        }

        // Déjà resynchronisé après la diffusion de l'épisode, inutile d'appeler l'API
        return false;
      }

      // Si pas de date de prochain épisode (série en pause / TBA) ou pas encore initialement synchro
      // On fait un check de sécurité tous les 7 jours maximum
      const lastSyncDate = s.lastSyncedAt || 0;
      const daysSinceLastSync = (now - lastSyncDate) / (1000 * 3600 * 24);

      if (!s.isSynced || daysSinceLastSync >= 7) {
        return true;
      }

      return false;
    });

    if (tvShowsToSync.length === 0) {
      setSyncStatus(null);
      return { success: true, syncedCount: 0 };
    }

    const totalTvShows = tvShowsToSync.length;
    let interrupted = false;

    for (let i = 0; i < tvShowsToSync.length; i++) {
      const showToSync = tvShowsToSync[i];
      const showId = showToSync.id;

      const currentQuotaExceeded = useSyncStore.getState().isQuotaExceeded;
      if (currentQuotaExceeded) {
         interrupted = true;
         setSyncStatus(null);
         break;
      }

      setSyncStatus({
        current: showToSync.title,
        total: totalTvShows,
        pending: tvShowsToSync.length - i
      });

      const tmdbIdNum = Number(showToSync.tmdbId || showToSync.tmdb_id);
      appLogger.info('system', `[SyncWorker] Synchronisation de la série ${showToSync.title} (ID ${showId}, TMDB ${tmdbIdNum})`);

      if (!tmdbIdNum || isNaN(tmdbIdNum)) {
        appLogger.warn('system', `[SyncWorker] Missing valid tmdbId for ${showToSync.title}`);
        continue;
      }

      try {
        // 1. Fetch main TV show details from TMDB
        const detailsRes = await tmdb.getMediaDetails(tmdbIdNum, showToSync.mediaType || 'tv', true);
        if (!detailsRes.ok) {
          const errMsg = 'error' in detailsRes ? (typeof detailsRes.error === 'object' && detailsRes.error !== null && 'message' in detailsRes.error ? detailsRes.error.message : String(detailsRes.error)) : 'Unknown error';
          appLogger.warn('system', `[SyncWorker] Could not fetch details for ${showToSync.title}: ${errMsg}`);
          interrupted = true;
          continue;
        }

        const details = detailsRes.value;
        const seasons = (details.seasons || []).filter((s: { season_number: number }) => s.season_number > 0);

        // 2. Fetch details for each season to populate the episodes list
        const seasonsCache: TmdbSeasonPayload[] = [];
        for (const season of seasons) {
          await new Promise(resolve => setTimeout(resolve, 200));
          const seasonDetailsRes = await tmdb.getSeasonDetails(tmdbIdNum, season.season_number, true);
          if (seasonDetailsRes.ok) {
            seasonsCache.push({
              ...seasonDetailsRes.value,
              episode_count: season.episode_count || 0
            });
          } else {
            throw new Error(`Saison ${season.season_number} indisponible : progression conservée`);
          }
        }

        seasonsCache.sort((a, b) => a.season_number - b.season_number);

        const nextEp = getNextEpisodeNumber(seasonsCache, showToSync.seenEpisodes || []);
        const isEnded = details.status === 'Ended' || details.status === 'Canceled';
        const seasonProgress = buildSeasonProgressEvidence(seasonsCache, isEnded, getTodayStr());
        const lastSeasonNum = Math.max(...seasonsCache.map(s => s.season_number), 0);
        const isFinalSeason = (sNum: number) => (sNum === lastSeasonNum) && (isEnded && (lastSeasonNum > 1 || details.type === 'Miniseries'));

        const todayStr = getTodayStr();
        const seasonForNextEp = nextEp ? seasonsCache.find(s => s.season_number === nextEp.season) : null;
        let airedEpisodesInSeason = seasonForNextEp?.episode_count || 1;
        if (seasonForNextEp?.episodes && seasonForNextEp.episodes.length > 0) {
          airedEpisodesInSeason = seasonForNextEp.episodes.filter((ep: { air_date?: string | null }) => ep.air_date && ep.air_date <= todayStr).length;
        }
        if (details.next_episode_to_air && details.next_episode_to_air.season_number === nextEp?.season && typeof details.next_episode_to_air.episode_number === 'number') {
          if (details.next_episode_to_air.air_date && details.next_episode_to_air.air_date > todayStr) {
            const airedBeforeNextToAir = Math.max(0, details.next_episode_to_air.episode_number - 1);
            airedEpisodesInSeason = Math.min(airedEpisodesInSeason, airedBeforeNextToAir);
          }
        }

        const nextEpisodeToWatch = nextEp ? {
          ...seasonProgress[String(nextEp.season)],
          season_number: nextEp.season,
          episode_number: nextEp.episode,
          air_date: nextEp.episodeData?.air_date || null,
          name: nextEp.episodeData?.name || null,
          still_path: nextEp.episodeData?.still_path || null,
          episode_count: seasonForNextEp?.episode_count || null,
          aired_episodes_in_season: airedEpisodesInSeason,
          is_final_season: isFinalSeason(nextEp.season),
          series_ended: isEnded
        } : null;

        let nextEpisodeToAir: (Record<string, unknown> & { season_number: number; episode_number: number; air_date: string }) | null = null;
        if (details.next_episode_to_air && (!details.next_episode_to_air.air_date || details.next_episode_to_air.air_date >= todayStr)) {
          const sNum = details.next_episode_to_air.season_number;
          nextEpisodeToAir = {
            ...seasonProgress[String(sNum)],
            season_number: sNum,
            episode_number: details.next_episode_to_air.episode_number,
            air_date: details.next_episode_to_air.air_date,
            name: details.next_episode_to_air.name,
            still_path: details.next_episode_to_air.still_path || null,
            episode_count: seasonsCache.find(s => s.season_number === sNum)?.episode_count || null,
            is_final_season: isFinalSeason(sNum),
            series_ended: isEnded
          };
        } else {
          const futureEpisodes: Array<Record<string, unknown> & { season_number: number; episode_number: number; air_date: string }> = [];
          for (const s of seasonsCache) {
            for (const ep of s.episodes || []) {
              if (ep.air_date && ep.air_date >= todayStr) {
                futureEpisodes.push({
                  ...seasonProgress[String(s.season_number)],
                  season_number: s.season_number,
                  episode_number: ep.episode_number,
                  air_date: ep.air_date,
                  name: ep.name,
                  still_path: ep.still_path || null,
                  episode_count: s.episode_count || null,
                  is_final_season: isFinalSeason(s.season_number),
                  series_ended: isEnded
                });
              }
            }
          }
          if (futureEpisodes.length > 0) {
            futureEpisodes.sort((a, b) => new Date(a.air_date + 'T00:00:00').getTime() - new Date(b.air_date + 'T00:00:00').getTime());
            nextEpisodeToAir = futureEpisodes[0];
          }
        }

        // 1. DÉTECTION D'ANNULATION
        if (showToSync.tmdbStatus !== 'Canceled' && details.status === 'Canceled') {
          try {
            await addDoc(collection(db, 'users', userUid, 'news'), {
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
            await addDoc(collection(db, 'users', userUid, 'news'), {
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
                createdAt: Date.now()
              };

              // Firestore n'accepte pas de champs undefined, nettoyer tout champ indéfini par sécurité
              Object.keys(docData).forEach(key => {
                if (docData[key] === undefined) {
                  delete docData[key];
                }
              });

              await addDoc(collection(db, 'users', userUid, 'news'), docData);
            } catch (newsErr) {
              appLogger.error('system', '[SyncWorker] Error adding DATE_ANNOUNCED/NEW_SEASON/FINAL_SEASON news:', { error: newsErr instanceof Error ? newsErr.message : String(newsErr) });
            }
          }
        }

        const totalEpisodes = details.number_of_episodes || seasonsCache.reduce((sum, s) => sum + (s.episode_count || 0), 0);

        const todayStr2 = getTodayStr();
        let totalAiredEpisodes = 0;
        for (const s of seasonsCache) {
          if (s.season_number > 0) {
            for (const ep of s.episodes || []) {
              if (ep.air_date && ep.air_date <= todayStr2) {
                totalAiredEpisodes++;
              }
            }
          }
        }

        const shouldBeArchived = computeAutoArchiveStatus({
          mediaType: 'tv',
          status: showToSync.status,
          tmdbStatus: details.status,
          seriesEnded: isEnded,
          nextEpisodeToWatch,
          nextEpisodeToAir
        });

        // SEENIT-DATA-008 : archive manuelle respectée ; `completed` redevient `watching` si un épisode diffusé reste à voir.
        // Codex #1108 : la réconciliation lit l'état TMDB frais (pointeurs, statut, saisons), pas l'ancien document,
        // sinon une série dormante qui reçoit un épisode resterait archivée jusqu'à la synchro suivante.
        const finalArchived = reconcileArchive({ ...showToSync, nextEpisodeToWatch, nextEpisodeToAir, tmdbStatus: details.status, seriesEnded: isEnded, seasonProgress }, shouldBeArchived);
        const finalStatus = reconcileSeriesStatus(showToSync.status, nextEpisodeToWatch, todayStr2);
        const hasStatusChanged = finalStatus !== showToSync.status;

        const hasNextToWatchChanged = JSON.stringify(showToSync.nextEpisodeToWatch || null) !== JSON.stringify(nextEpisodeToWatch || null);
        const hasNextToAirChanged = JSON.stringify(showToSync.nextEpisodeToAir || null) !== JSON.stringify(nextEpisodeToAir || null);
        const hasTotalChanged = showToSync.totalEpisodes !== totalEpisodes || showToSync.totalAiredEpisodes !== totalAiredEpisodes;
        const hasSeasonsCacheToDelete = !!showToSync.seasonsCache || JSON.stringify(showToSync.seasonProgress || {}) !== JSON.stringify(seasonProgress);
        const hasArchivedChanged = showToSync.isArchived !== finalArchived;
        const hasSeriesEndedChanged = showToSync.seriesEnded !== isEnded;
        const hasTmdbStatusChanged = showToSync.tmdbStatus !== (details.status || null);

        // Retour terrain du 15/11 (#443) : l'actualité développée montre l'image paysage de la série, l'affiche
        // reste la vignette ; sans image paysage connue, l'affiche entière reste le repli.
        const newsVisual = buildNewsNotificationVisual(showToSync.posterPath, showToSync.backdropPath || details.backdrop_path);
        const allowNews = readEffectiveNotificationPreferences(readUserScopedJson(userUid, 'notifications', null), Capacitor.getPlatform()).news
          && !showToSync.isArchived && showToSync.status !== 'dropped' && showToSync.notificationsEnabled !== false;
        // Notification pour les saisons renouvelées
        if (allowNews && showToSync.tmdbStatus && (showToSync.tmdbStatus === 'Ended' || showToSync.tmdbStatus === 'Canceled') && details.status === 'Returning Series') {
           sendNativeNotification(showToSync.title, {
             body: `Bonne nouvelle ! La série a été renouvelée pour une suite.`,
             tag: `notif_${showId}_news`,
             ...newsVisual,
             showId,
             tmdbId: tmdbIdNum,
             mediaType: 'tv'
           });
        } else if (allowNews && nextEpisodeToAir && !showToSync.nextEpisodeToAir && nextEpisodeToAir.season_number > 1 && (!showToSync.seasons || showToSync.seasons.length < nextEpisodeToAir.season_number)) {
           // Détection d'une nouvelle saison annoncée via un prochain épisode
           sendNativeNotification(showToSync.title, {
             body: `La saison ${nextEpisodeToAir.season_number} a été annoncée et est prévue pour le ${new Date(nextEpisodeToAir.air_date).toLocaleDateString('fr-FR')} !`,
             tag: `notif_${showId}_news`,
             ...newsVisual,
             showId,
             tmdbId: tmdbIdNum,
             mediaType: 'tv'
           });
        }

        const docRef = doc(db, 'users', userUid, 'shows', showId);

        if (!hasNextToWatchChanged && !hasNextToAirChanged && !hasTotalChanged && !hasSeasonsCacheToDelete && !hasArchivedChanged && !hasSeriesEndedChanged && !hasTmdbStatusChanged && !hasStatusChanged) {

           await updateDoc(docRef, {
             isSynced: true,
             lastSyncedAt: Date.now(),
             calendarDatesRevision: CALENDAR_DATES_REVISION,
             seriesEnded: isEnded,
             tmdbStatus: details.status || null,
             isArchived: finalArchived
           });
           changesMade = true;
           syncedCount++;

           await new Promise(resolve => setTimeout(resolve, 500));
           continue;
        }

        const updatePayload: Record<string, unknown> = {
          seasonProgress,
          nextEpisodeToWatch: nextEpisodeToWatch || null,
          nextEpisodeToAir: nextEpisodeToAir || null,
          totalEpisodes: totalEpisodes,
          totalAiredEpisodes: totalAiredEpisodes,
          networks: details.networks || null,
          detailsSyncedAt: Date.now(),
          isSynced: true,
          lastSyncedAt: Date.now(),
          calendarDatesRevision: CALENDAR_DATES_REVISION,
          updatedAt: Date.now(),
          seriesEnded: isEnded,
          tmdbStatus: details.status || null,
          isArchived: finalArchived,
          ...(hasStatusChanged ? { status: finalStatus } : {})
        };

        // #1173 : champ déprécié supprimé du document au lieu d'y rester à null.
        updatePayload['seasonsCache'] = deleteField();

        await updateDoc(docRef, updatePayload);
        if (auth.currentUser?.uid === userUid) useShowsStore.getState().updateShowOptimistic(showId, { ...updatePayload, seasonsCache: undefined });
        changesMade = true;
        syncedCount++;

        appLogger.info('system', `[SyncWorker] Détails synchronisés : ${showToSync.title}`);

        // Add a delay between shows to not hammer TMDB/Firestore
        await new Promise(resolve => setTimeout(resolve, 500));

      } catch (err: unknown) {
        interrupted = true;
        appLogger.error('system', `[SyncWorker] Error syncing details for ${showToSync.title}:`, { error: err instanceof Error ? err.message : String(err) });
        const errStr = err instanceof Error ? err.message : String(err);
        const isQuotaError =
          (err && typeof err === 'object' && 'code' in err && err.code === 'resource-exhausted') ||
          errStr.toLowerCase().includes('quota exceeded') ||
          errStr.toLowerCase().includes('quota-exceeded') ||
          errStr.toLowerCase().includes('resource-exhausted') ||
          errStr.toLowerCase().includes('resource_exhausted');

        if (isQuotaError) {
          appLogger.warn('system', "[SyncWorker] Firestore quota exhausted. Stopping synchronizer.");
          setQuotaExceeded(true);
          setSyncStatus(null);
          break;
        }
      }
    }

    setSyncStatus(null);
    return { success: true, syncedCount, complete: !interrupted };
  } catch (err: unknown) {
    appLogger.error('system', "[SyncWorker] Error fetching shows to sync:", { error: err instanceof Error ? err.message : String(err) });
    setSyncStatus(null);
    return { success: false, syncedCount, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Retour du 25/11 : une actualité par série dans la cloche, et une seule notification système (groupée au-delà
 * d'une série) qui dit que la série a été archivée automatiquement pour inactivité.
 */
async function announceInactivityArchives(userUid: string, archived: readonly Show[]) {
  const description = (title: string) => `Aucun épisode de « ${title} » vu depuis plus de 3 ans : la série a été archivée automatiquement. Elle revient dès que tu regardes un épisode.`;
  for (const show of archived) {
    try {
      await addDoc(collection(db, 'users', userUid, 'news'), { type: 'AUTO_ARCHIVED', showId: String(show.id), showTitle: show.title, message: 'Archivée automatiquement pour inactivité', description: description(show.title), createdAt: Date.now() });
    } catch (newsErr) {
      appLogger.error('system', '[SyncWorker] Error adding AUTO_ARCHIVED news:', { error: newsErr instanceof Error ? newsErr.message : String(newsErr) });
    }
  }
  if (!readEffectiveNotificationPreferences(readUserScopedJson(userUid, 'notifications', null), Capacitor.getPlatform()).news) return;
  const notification = inactivityArchiveNotification(archived);
  if (!notification) return;
  const { title, ...rest } = notification;
  const [first] = archived;
  sendNativeNotification(title, archived.length === 1
    ? { ...rest, ...buildNewsNotificationVisual(first.posterPath, first.backdropPath), tmdbId: Number(first.tmdbId), mediaType: 'tv', allowUnarchive: true, reminderPurpose: 'inactivity_archive' }
    : rest);
}

export function useDetailsSyncWorker() {
  const lastRunRef = useRef(new Map<string, number>());
  const lastPlexRunRef = useRef(new Map<string, number>());
  const runningDetailsRef = useRef(new Set<string>());
  useEffect(() => {
    let disposed = false;
    let nativeActive = true;
    let plexTimer: ReturnType<typeof setTimeout> | null = null;
    let detailsTimer: ReturnType<typeof setTimeout> | null = null;
    const visible = () => !disposed && nativeActive && document.visibilityState === 'visible';
    const logWorkerError = (error: unknown) => appLogger.warn('system', 'Synchronisation automatique interrompue', { error: error instanceof Error ? error.message : 'Erreur inconnue' });
    const cancelPending = () => {
      if (plexTimer !== null) clearTimeout(plexTimer);
      if (detailsTimer !== null) clearTimeout(detailsTimer);
      plexTimer = null; detailsTimer = null;
    };
    const runSync = () => {
      const uid = auth.currentUser?.uid;
      if (!uid || !visible() || runningDetailsRef.current.has(uid)) return;
      // SEENIT-COST-001 (#23) : au-delà du budget de lectures du jour, la synchro automatique attend le lendemain.
      if (isFirestoreReadBrakeEngaged(uid)) return;
      // Retour terrain v1.4.308 : le dernier passage est mémorisé par compte, pas seulement pour la session.
      const now = Date.now(), last = lastAutoSyncRun(uid, 'details', lastRunRef.current.get(uid));
      if (last !== undefined && now - last < 60_000) return;
      const boundaryDue = useShowsStore.getState().shows.some(show => show.mediaType === 'tv' && show.status !== 'dropped' && (needsSeasonProgressRefresh(show, now) || hasSeasonReleaseDue(show, now)));
      if (last !== undefined && now - last < 12 * 60 * 60 * 1000 && !boundaryDue) return;
      lastRunRef.current.set(uid, now);
      runningDetailsRef.current.add(uid);
      void performDetailsSync(false).then(result => { if (result.success && result.complete !== false) writeAutoSyncRun(uid, 'details'); }).catch(logWorkerError).finally(() => runningDetailsRef.current.delete(uid));
    };
    const runPlexSync = () => {
      const uid = auth.currentUser?.uid;
      if (!uid || !visible() || !getStoredPlexToken(uid) || getPlexSyncRetryAt(uid) || isFirestoreReadBrakeEngaged(uid)) return;
      const now = Date.now(), lastSuccess = getPlexLastSyncTimestamp(uid), lastAttempt = lastAutoSyncRun(uid, 'plex', lastPlexRunRef.current.get(uid));
      if (lastSuccess && now - lastSuccess < PLEX_AUTO_SYNC_INTERVAL_MS) return;
      if (lastAttempt !== undefined && now - lastAttempt < PLEX_AUTO_SYNC_RETRY_MS) return;
      lastPlexRunRef.current.set(uid, now);
      writeAutoSyncRun(uid, 'plex', now);
      void performPlexSync({ delta: true, silent: false }).catch(logWorkerError);
    };
    const schedule = () => {
      if (!visible() || !auth.currentUser) { cancelPending(); return; }
      if (plexTimer === null) plexTimer = setTimeout(() => { plexTimer = null; runPlexSync(); }, 2000);
      if (detailsTimer === null) detailsTimer = setTimeout(() => { detailsTimer = null; runSync(); }, 5000);
    };
    const unsubscribe = auth.onAuthStateChanged(() => { cancelPending(); schedule(); });
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    const nativeListener = Capacitor.isNativePlatform() ? CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (disposed) return;
      nativeActive = isActive; schedule();
    }) : null;
    const interval = setInterval(schedule, 15 * 60 * 1000);
    return () => {
      disposed = true; cancelPending(); unsubscribe(); clearInterval(interval);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
      void nativeListener?.then(listener => listener.remove()).catch(logWorkerError);
    };
  }, []);
}

export async function syncSingleItem(showId: string, silent: boolean = false): Promise<{ success: boolean; title?: string; error?: string }> {
  const setSyncStatus = useSyncStore.getState().setSyncStatus;
  const user = auth.currentUser;
  if (!user) {
    return { success: false, error: 'Utilisateur non connecté' };
  }

  const userUid = user.uid;
  try {
    const localShow = useShowsStore.getState().shows.find(s => s.id === showId);
    const showRef = doc(db, 'users', userUid, 'shows', showId);
    const showSnap = await getDoc(showRef);
    if (!showSnap.exists() && !localShow) {
      return { success: false, error: 'Élément introuvable dans votre bibliothèque' };
    }

    const dbShow = showSnap.exists() ? { ...showSnap.data(), id: String(showSnap.id) } : {};
    const showToSync = {
      ...dbShow,
      ...(localShow || {}),
      seenEpisodes: localShow?.seenEpisodes?.length ? localShow.seenEpisodes : (dbShow as Partial<Show>).seenEpisodes || [],
      episodeRecords: localShow?.episodeRecords ? localShow.episodeRecords : (dbShow as Partial<Show>).episodeRecords || {}
    } as Show & { tmdb_id?: number | string; runtime?: number; genres?: unknown[]; releaseDate?: string; voteAverage?: number; overview?: string; tagline?: string };
    if (!silent) setSyncStatus({ current: showToSync.title || 'Mise à jour', total: 1, pending: 1 });

    const tmdbIdNum = Number(showToSync.tmdbId || showToSync.tmdb_id);
    if (!tmdbIdNum || isNaN(tmdbIdNum)) {
      if (!silent) setSyncStatus(null);
      return { success: false, error: 'Identifiant TMDB invalide' };
    }

    if (showToSync.mediaType === 'movie') {
      const detailsRes = await tmdb.getMovieDetails(tmdbIdNum);
      if (!detailsRes.ok) {
        if (!silent) setSyncStatus(null);
        return { success: false, error: 'Erreur lors de la récupération des détails TMDB' };
      }
      const details = detailsRes.value;
      const now = Date.now();
      const movieUpdatePayload = {
        runtime: details.runtime || showToSync.runtime || 0,
        genres: details.genres || showToSync.genres || [],
        releaseDate: details.release_date || showToSync.releaseDate || '',
        voteAverage: details.vote_average || showToSync.voteAverage || 0,
        overview: details.overview || showToSync.overview || '',
        tagline: details.tagline || showToSync.tagline || '',
        detailsSyncedAt: now,
        isSynced: true,
        lastSyncedAt: now,
        updatedAt: now
      };
      await updateDoc(showRef, movieUpdatePayload);
      useShowsStore.getState().updateShowOptimistic(showId, movieUpdatePayload);
      if (!silent) setSyncStatus(null);
      return { success: true, title: showToSync.title };
    }

    // TV Show Sync
    const detailsRes = await tmdb.getShowDetails(tmdbIdNum, true);
    if (!detailsRes.ok) {
      if (!silent) setSyncStatus(null);
      return { success: false, error: 'Erreur lors de la récupération des détails TMDB' };
    }

    const details = detailsRes.value;
    const seasons = (details.seasons || []).filter((s: { season_number: number }) => s.season_number > 0);

    const seasonsCache: TmdbSeasonPayload[] = [];
    for (const season of seasons) {
      await new Promise(resolve => setTimeout(resolve, 150));
      const seasonDetailsRes = await tmdb.getSeasonDetails(tmdbIdNum, season.season_number, true);
      if (seasonDetailsRes.ok) {
        seasonsCache.push({
          ...seasonDetailsRes.value,
          episode_count: season.episode_count || 0
        });
      } else {
        throw new Error(`Saison ${season.season_number} indisponible : progression conservée`);
      }
    }

    seasonsCache.sort((a, b) => a.season_number - b.season_number);

    const nextEp = getNextEpisodeNumber(seasonsCache, showToSync.seenEpisodes || []);
    const isEnded = details.status === 'Ended' || details.status === 'Canceled';
    const seasonProgress = buildSeasonProgressEvidence(seasonsCache, isEnded, getTodayStr());
    const lastSeasonNum = Math.max(...seasonsCache.map(s => s.season_number), 0);
    const isFinalSeason = (sNum: number) => (sNum === lastSeasonNum) && (isEnded && (lastSeasonNum > 1 || details.type === 'Miniseries'));

    const todayStr = getTodayStr();
    const seasonForNextEp = nextEp ? seasonsCache.find(s => s.season_number === nextEp.season) : null;
    let airedEpisodesInSeason = seasonForNextEp?.episode_count || 1;
    if (seasonForNextEp?.episodes && seasonForNextEp.episodes.length > 0) {
      airedEpisodesInSeason = seasonForNextEp.episodes.filter((ep: { air_date?: string | null }) => ep.air_date && ep.air_date <= todayStr).length;
    }
    if (details.next_episode_to_air && details.next_episode_to_air.season_number === nextEp?.season && typeof details.next_episode_to_air.episode_number === 'number') {
      if (details.next_episode_to_air.air_date && details.next_episode_to_air.air_date > todayStr) {
        const airedBeforeNextToAir = Math.max(0, details.next_episode_to_air.episode_number - 1);
        airedEpisodesInSeason = Math.min(airedEpisodesInSeason, airedBeforeNextToAir);
      }
    }

    const nextEpisodeToWatch = nextEp ? {
      ...seasonProgress[String(nextEp.season)],
      season_number: nextEp.season,
      episode_number: nextEp.episode,
      air_date: nextEp.episodeData?.air_date || null,
      name: nextEp.episodeData?.name || null,
      still_path: nextEp.episodeData?.still_path || null,
      episode_count: seasonForNextEp?.episode_count || null,
      aired_episodes_in_season: airedEpisodesInSeason,
      is_final_season: isFinalSeason(nextEp.season),
      series_ended: isEnded
    } : null;

    let nextEpisodeToAir: (Record<string, unknown> & { season_number: number; episode_number: number; air_date: string }) | null = null;
    if (details.next_episode_to_air && (!details.next_episode_to_air.air_date || details.next_episode_to_air.air_date >= todayStr)) {
      const sNum = details.next_episode_to_air.season_number;
      nextEpisodeToAir = {
        ...seasonProgress[String(sNum)],
        season_number: sNum,
        episode_number: details.next_episode_to_air.episode_number,
        air_date: details.next_episode_to_air.air_date,
        name: details.next_episode_to_air.name,
        still_path: details.next_episode_to_air.still_path || null,
        episode_count: seasonsCache.find(s => s.season_number === sNum)?.episode_count || null,
        is_final_season: isFinalSeason(sNum),
        series_ended: isEnded
      };
    } else {
      const futureEpisodes: Array<Record<string, unknown> & { season_number: number; episode_number: number; air_date: string }> = [];
      for (const s of seasonsCache) {
        for (const ep of s.episodes || []) {
          if (ep.air_date && ep.air_date >= todayStr) {
            futureEpisodes.push({
              ...seasonProgress[String(s.season_number)],
              season_number: s.season_number,
              episode_number: ep.episode_number,
              air_date: ep.air_date,
              name: ep.name,
              still_path: ep.still_path || null,
              episode_count: s.episode_count || null,
              is_final_season: isFinalSeason(s.season_number),
              series_ended: isEnded
            });
          }
        }
      }
      if (futureEpisodes.length > 0) {
        futureEpisodes.sort((a, b) => new Date(a.air_date + 'T00:00:00').getTime() - new Date(b.air_date + 'T00:00:00').getTime());
        nextEpisodeToAir = futureEpisodes[0];
      }
    }

    const totalEpisodes = details.number_of_episodes || seasonsCache.reduce((sum, s) => sum + (s.episode_count || 0), 0);

    const todayStr2 = getTodayStr();
    let totalAiredEpisodes = 0;
    for (const s of seasonsCache) {
      if (s.season_number > 0) {
        for (const ep of s.episodes || []) {
          if (ep.air_date && ep.air_date <= todayStr2) {
            totalAiredEpisodes++;
          }
        }
      }
    }

    const shouldBeArchived = computeAutoArchiveStatus({
      mediaType: 'tv',
      status: showToSync.status,
      tmdbStatus: details.status,
      seriesEnded: isEnded,
      nextEpisodeToWatch,
      nextEpisodeToAir
    });

    const updatePayload: Record<string, unknown> = {
      seasonProgress,
      nextEpisodeToWatch: nextEpisodeToWatch || null,
      nextEpisodeToAir: nextEpisodeToAir || null,
      totalEpisodes: totalEpisodes,
      totalAiredEpisodes: totalAiredEpisodes,
      networks: details.networks || null,
      detailsSyncedAt: Date.now(),
      isSynced: true,
      lastSyncedAt: Date.now(),
      calendarDatesRevision: CALENDAR_DATES_REVISION,
      updatedAt: Date.now(),
      seriesEnded: isEnded,
      tmdbStatus: details.status || null,
      isArchived: reconcileArchive({ ...showToSync, nextEpisodeToWatch, nextEpisodeToAir, tmdbStatus: details.status, seriesEnded: isEnded, seasonProgress }, shouldBeArchived)
    };
    // SEENIT-DATA-008 : même réconciliation que la synchronisation automatique (archive manuelle respectée,
    // `completed` → `watching` si un épisode déjà diffusé reste à voir).
    const reconciledStatus = reconcileSeriesStatus(showToSync.status, nextEpisodeToWatch, todayStr2);
    if (reconciledStatus !== showToSync.status) updatePayload.status = reconciledStatus;

    updatePayload['seasonsCache'] = deleteField();

    await updateDoc(showRef, updatePayload);
    useShowsStore.getState().updateShowOptimistic(showId, { ...updatePayload, seasonsCache: undefined });
    if (!silent) setSyncStatus(null);
    return { success: true, title: showToSync.title };
  } catch (err) {
    appLogger.error('system', `[SyncWorker] Error syncing single item ${showId}:`, { error: err instanceof Error ? err.message : String(err) });
    if (!silent) setSyncStatus(null);
    return { success: false, error: err?.message || String(err) };
  }
}
