# Audit des données Firestore — 2026-12-20

- **Identifiant** : AUD-FS-2026-12-20
- **Date** : 2026-12-20, lecture seule de la base de production `default` (projet `gen-lang-client-0201895414`, eur3)
- **Baseline** : `main` à `d97abf9`, APK publiée v1.4.36x
- **Rapport détaillé** : [Audit des données Firestore SeenIt](https://claude.ai/artifact/WZNK3ru4k27cK4S8E6r3TE)
- **Statut** : ouvert, un constat par issue ; dernière vérification 2026-12-20

## Périmètre et limites

Toutes les collections racines (`users` et neuf collections réservées au SDK Admin) et toutes les
sous-collections des trois comptes porteurs de données : forme des champs, types, valeurs hors contrat,
volumes, horodatages, secrets et caches sans purge. Les données de l'appareil (IndexedDB, préférences
natives) et Firebase Auth sont hors périmètre, sauf le nombre de comptes.

## Méthode et preuves reproductibles

Scripts Node lancés depuis Cloud Shell avec `@google-cloud/firestore` et les identifiants par défaut :
`listDocuments()` avec `select()` puis `ref.get()` séquentiels (les `where().get()` volumineux calent),
comptes par `count()` sur les collections de chaque compte. Aucune écriture pendant l'audit ; les
corrections de données ultérieures sont sauvegardées avant application (statuts : sauvegarde JSON dans
Cloud Shell, `status-backup-2026-12-20-applied.json`).

## Points solides à préserver

Règles déployées identiques à `firestore.rules` ; collections serveur fermées aux clients ; documents
`users/{uid}` volontairement fantômes ; sauvegarde quotidienne planifiée (rétention 7 jours) activée le
même jour ; lectures quotidiennes très en dessous du quota gratuit.

## Décisions

- Chaque constat a sa propre issue GitHub, traitée l'une après l'autre (demande `USR-2026-12-20-001`).
- Secrets de téléchargement : chiffrement par compte côté serveur, un hachage étant impossible car
  l'appareil appelle Sonarr, Radarr, qBittorrent et Plex directement (`USR-2026-12-20-002`).

## Matrice exhaustive

| Constat | Priorité | Impact | Issue | Statut au 2026-12-20 |
|---|---|---|---|---|
| AUD-FS-01 | P1 | 192 séries avec un statut TMDB dans `status`, invisibles des filtres | [#1163](https://github.com/julfou7/seenit-app/issues/1163) | corrigé : données migrées, garde `SEENIT-DATA-009` (PR #1180) |
| AUD-FS-02 | P1 | Identifiants Arr/qBittorrent/C411 et jeton Plex en clair dans `settings` | [#1164](https://github.com/julfou7/seenit-app/issues/1164) | secrets de téléchargement : `SEENIT-SECURITY-006` (PR #1185) ; jeton Plex : `SEENIT-SECURITY-007` |
| AUD-FS-03 | P1 | `downloadWebhooks.secret` en clair | [#1165](https://github.com/julfou7/seenit-app/issues/1165) | corrigé : `SEENIT-SECURITY-005` (PR #1183) |
| AUD-FS-04 | P2 | Cache `publicParentalRatingEvidence` jamais purgé | [#1166](https://github.com/julfou7/seenit-app/issues/1166) | code : `expireAt` (PR #1189) ; TTL Firestore à activer |
| AUD-FS-05 | P2 | Deux formes de détail sous le même `schemaVersion` | [#1167](https://github.com/julfou7/seenit-app/issues/1167) | corrigé : schéma v2 (PR #1190) |
| AUD-FS-06 | P2 | Accusés de notification conservés indéfiniment | [#1168](https://github.com/julfou7/seenit-app/issues/1168) | code : `expireAt` (PR #1191) ; TTL Firestore à activer |
| AUD-FS-07 | P2 | `tvDeviceLinks` expirés jamais supprimés | [#1169](https://github.com/julfou7/seenit-app/issues/1169) | plus aucun écrivain ; 2 documents expirés à purger |
| AUD-FS-08 | P2 | 2 `downloadRequests` bloquées (expiration `MAX_SAFE_INTEGER`) | [#1170](https://github.com/julfou7/seenit-app/issues/1170) | corrigé : attente 90 j, erreur 30 j (`SEENIT-DOWNLOAD-012`) |
| AUD-FS-09 | P2 | `settings/plex.resolutionCache` sans plafond (182 Ko) | [#1171](https://github.com/julfou7/seenit-app/issues/1171) | corrigé : plafond réellement appliqué (PR #1192) |
| AUD-FS-10 | P2 | `readNewsIds` garde des ids supprimés | [#1172](https://github.com/julfou7/seenit-app/issues/1172) | corrigé : ids orphelins retirés (PR #1193) |
| AUD-FS-11 | P2 | Champs dépréciés ou hors type dans `shows` | [#1173](https://github.com/julfou7/seenit-app/issues/1173) | corrigé côté code (PR #1194) ; champs existants à purger |
| AUD-FS-12 | P2 | Redondances `lastSyncedAt`/`detailsSyncedAt` et `id` | [#1174](https://github.com/julfou7/seenit-app/issues/1174) | corrigé : `id` plus recopié (`SEENIT-DATA-010`) ; les deux horodatages ont des rôles distincts |
| AUD-FS-13 | P2 | `plexWatchState` ne contient que des `false` | [#1175](https://github.com/julfou7/seenit-app/issues/1175) | corrigé : miroir supprimé (`SEENIT-PLEX-006`) ; champs existants à purger |
| AUD-FS-14 | P2 | Le type `Show` ne décrit pas toutes les valeurs écrites | [#1176](https://github.com/julfou7/seenit-app/issues/1176) | corrigé : type `Show` aligné (`SEENIT-DATA-011`) |
| AUD-FS-15 | P2 | `episodeRecords` sans entrée `seenEpisodes` (4 séries) | [#1177](https://github.com/julfou7/seenit-app/issues/1177) | cause corrigée (`SEENIT-DATA-012`) ; 19 enregistrements orphelins à réconcilier |
| AUD-FS-16 | P2 | Horodatages mixtes, `air_date`, `fcmToken` factice | [#1178](https://github.com/julfou7/seenit-app/issues/1178) | corrigé : convention `SEENIT-DATA-013`, plus de `fcmToken` factice |

Chaque issue porte la preuve chiffrée, la cause racine, la classe affectée et ses critères de sortie.
