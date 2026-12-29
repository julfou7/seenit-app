# SeenIt — Spécification fonctionnelle et technique vivante

Dernière mise à jour : 23 octobre 2026
Version applicative : **1.4.402**
Plateformes : **PWA Web** et **APK Android Capacitor**
Statut : source de vérité active ; les audits datés restent des archives de décision.

## 1. Vision produit

SeenIt est une application personnelle de suivi de films et séries. Elle centralise la
bibliothèque, la progression, la découverte, la synchronisation Plex et le parcours de
téléchargement C411/Sonarr/Radarr/qBittorrent. Un compte Google SeenIt représente l'unique
propriétaire logique de ses données, quel que soit l'appareil utilisé.

Les objectifs prioritaires sont la fiabilité des identités média, l'absence de fuite entre
utilisateurs, la cohérence PWA/APK, une synchronisation explicable et une interface mobile
rapide. Une donnée incertaine doit rester non résolue plutôt que produire un faux positif.

- **SEENIT-FUNCTIONAL-001** — La carte complète du produit, de ses écrans, parcours, données et
  différences PWA/APK vit dans [`functional-reference.md`](./functional-reference.md). Elle est lue
  avant toute intervention et mise à jour dans la même livraison dès qu'un résultat fonctionnel
  observable est ajouté, retiré, déplacé ou modifié. Un écart entre code et SPEC reste explicitement
  relié à une issue priorisée ; il ne devient jamais une règle implicite.

## 2. Règles de plateforme

- **SEENIT-PLATFORM-001** — La PWA canonique servie depuis `seenit.cloud.run` conserve les routes
  SeenIt relatives au même domaine. L'APK et tout preview AI Studio dont un label d'hôte commence
  par `ais-dev-*` ciblent explicitement `https://seenit.cloud.run` pour les routes `/api/*` afin de
  partager le même backend canonique. Les requêtes authentifiées cross-origin de ces surfaces doivent
  réussir leur preflight CORS avec tous les en-têtes SeenIt effectivement émis.
  Un comportement commun partage la même logique métier, mais le transport et l'ouverture d'applications
  peuvent être adaptés par la plateforme. Dans l'APK,
  une panne réseau temporaire ou une résolution DNS impossible de cette origine primaire déclenche
  de façon bornée l'URL Cloud Run Google vérifiée du **même service canonique** ; ce secours n'est
  jamais utilisé après une réponse HTTP fonctionnelle et ne modifie ni authentification, ni corps,
  ni données utilisateur. La PWA reste en même origine et n'utilise pas ce secours natif.
- La PWA doit fonctionner installée ou dans un navigateur mobile/desktop.
- L'APK doit gérer explicitement reprise d'activité, bouton Retour Android, safe areas,
  notifications FCM et intents vers les applications natives.
- Le CTA Plex ouvre la fiche universelle Plex Discover strictement résolue depuis le TMDB ID,
  sous la forme `https://watch.plex.tv/movie|show/<slug>`. Dans l'APK, ce lien universel privilégie
  l'application Android Plex puis retombe sur le Web ; la PWA ouvre la même fiche Web officielle.
  Une disponibilité personnelle `serverId + ratingKey` reste une preuve de présence/couverture mais
  ne pilote plus la navigation. Aucun titre, année ou accueil Plex n'est utilisé comme fallback.
- La status bar Android est edge-to-edge : la WebView s'étend derrière une barre transparente avec
  icônes claires. Sur Android 15/16 avec Capacitor 8, `SystemBars.insetsHandling` reste `disable` et
  l'edge-to-edge natif interdit tout padding supérieur du parent WebView ; les insets système/cutout
  sont exposés au Web via `--seenit-safe-area-*`, avec `env(safe-area-inset-*)` comme fallback CSS.
  Le plugin `@capacitor/status-bar` conserve `Style.Dark` / `DARK` comme garde de compatibilité ;
  `Style.Light` / `LIGHT`, une barre opaque ou un padding natif révélant le fond de fenêtre sont interdits.
  La barre de navigation basse reste sombre et conserve la même politique de safe area.

### 2.1 Contrat APK immuable

- **SEENIT-APK-001** — L'identité APK conserve obligatoirement `applicationId=com.seenit.app`, le
  schéma `com.seenit.app`, le nom SeenIt et la clé release dédiée `seenit`, devenue l'unique identité
  de signature active après validation de `v1.4.112`. Cette clé PKCS12 n'est jamais suivie dans Git :
  la CI la matérialise uniquement depuis `SEENIT_ANDROID_RELEASE_KEYSTORE_B64`, vérifie le SHA-256
  exact du conteneur et exige les mots de passe fournis par `SEENIT_ANDROID_RELEASE_STORE_PASSWORD`
  et `SEENIT_ANDROID_RELEASE_KEY_PASSWORD`. Son alias, son type de store et les empreintes SHA-1/SHA-256
  du certificat sont verrouillés dans `docs/specifications/android-contract.json`. Toute future release
  doit conserver exactement cette signature ; son remplacement exige une nouvelle migration explicite.
- **SEENIT-APK-002** — L'icône SeenIt ne peut être supprimée, remplacée ou vidée par une évolution,
  une résolution de conflit ou `cap sync`. Le manifeste conserve les références `ic_launcher` et
  `ic_launcher_round`, toutes les densités Android existent avec leurs dimensions attendues et les
  icônes Web canoniques conservent leur empreinte. Une refonte volontaire doit régénérer toutes les
  densités, mettre à jour le contrat et obtenir une validation visuelle explicite.
- **SEENIT-APK-003** — Avant toute publication APK, la CI télécharge la dernière release stable
  strictement antérieure depuis le dépôt SeenIt officiel et vérifie sa paire APK/SHA-256. Le préflight
  compare package, versions et certificats réels avec `apksigner` et exige que la baseline comme la
  candidate portent exactement la signature release active. Le smoke suit exclusivement le parcours
  normal : installation N, sentinelles de données/session, `adb install -r` de N+1 sans désinstallation,
  puis preuve de conservation des données, de l'icône, des notifications, du launcher et du deep link.
  Toute divergence de signature, réinstallation fraîche ou branche de désinstallation est bloquante.
  Android 12 reste un TNR de compatibilité explicite, déclenchable manuellement ou périodiquement et
  recommandé pour tout changement natif à risque ; il n'est pas une seconde matrice bloquante par
  défaut à chaque release. Aucun compte Google personnel ni service externe privé n'est utilisé par
  les smokes. La compilation du harnais cible exclusivement le module Gradle `:app` afin de ne pas
  fabriquer les APK de test des plugins Capacitor. Le préflight archive les sorties brutes de
  `aapt`/`apksigner`, les valeurs package/version/signature et nomme précisément l'invariant fautif.
- **SEENIT-APK-004** — L'identité Firebase Android conserve le projet `gen-lang-client-0201895414`, le
  package `com.seenit.app` et le `mobilesdk_app_id` publié. `docs/specifications/android-contract.json`
  est la source canonique suivie ; `android/app/google-services.json` est git-ignoré et matérialisé de
  façon déterministe avant les contrôles/builds. Le contrat contient un **unique client OAuth Android
  actif**, associé à l'empreinte SHA-1 du certificat release `seenit`. L'ancien client de rollback a
  été supprimé après validation terrain de `v1.4.112`. Le client OAuth Web servant de
  `default_web_client_id` reste inchangé. Une suppression ou régénération AI Studio ne peut donc plus
  devenir une migration implicite. Le même matérialiseur normalise `android/gradlew` exécutable avant
  validation/Gradle. Toute nouvelle modification de ces valeurs canoniques reste une migration Firebase
  Android explicite et testée.
- **SEENIT-APK-005** — Le lancement Android n'affiche qu'un seul branding de démarrage : le splash
  animé Web `src/components/SplashScreen.tsx`. Le splash système imposé par Android 12+ reste
  visuellement neutre, avec fond `#040406`, icône transparente et animation native nulle ; il n'est
  masqué qu'après le premier rendu du splash Web afin d'éviter tout flash vide. Après lancement, la
  status bar overlay la WebView avec un fond transparent et des icônes claires. Sur Android 15/16,
  Capacitor `SystemBars` est explicitement configuré sans gestion native des insets et l'activité force
  l'edge-to-edge : aucun inset supérieur ne devient un padding du parent WebView. Les insets système et
  cutout alimentent les variables CSS `--seenit-safe-area-*`, utilisées par les écrans racine avant le
  fallback `env(safe-area-inset-*)`. La réintroduction d'un logo natif distinct, de `Style.Light` /
  `LIGHT`, de `SystemBars.insetsHandling='css'`, de `overlaysWebView=false`, d'un padding natif de la
  WebView ou d'une status bar opaque constitue une régression TNR bloquée par les tests.
- **SEENIT-APK-006** — SeenIt peut rester distribuée directement hors Google Play. Pour ce canal,
  Android Developer Verification enregistre l'identité du développeur, `com.seenit.app` et l'empreinte
  SHA-256 du certificat release canonique sans changer `SEENIT-APK-001..005`. Cette vérification de
  propriété et d'identité est distincte de la réputation Play Protect : « Analyse d'appli recommandée »
  signifie qu'Android/Google propose d'analyser une application ou un binaire encore inconnu, et SeenIt
  laisse cette analyse système s'exécuter. Aucune désactivation, aucun contournement, aucune rotation de
  package ou de signature n'est admis pour éviter le dialogue. Une nouvelle APK peut à nouveau nécessiter
  une analyse et aucune disparition systématique du dialogue n'est promise. Le runbook
  `docs/process/play-protect-sideload.md` fixe l'enregistrement initial et la preuve terrain à conserver.
- **SEENIT-APK-007** — Au premier plan, SeenIt demande à Android le mode d'affichage le plus rapide à
  résolution identique (`preferredDisplayModeId`), à la création puis à chaque reprise de l'activité :
  sans préférence explicite, certains constructeurs laissent la WebView à 60 Hz sur un écran 120 Hz. Un
  écran sans mode plus rapide ne change pas, une erreur garde le taux par défaut du système, et ni le
  package, ni la signature, ni les permissions ne changent (`SEENIT-APK-001..005`).
- Le fichier `docs/specifications/android-contract.json` fixe les invariants natifs vérifiables :
  identité, signature, version, icônes, permissions, deep link, origine API, safe areas et canal APK.
- Lors d'une release APK, le contrôle Android s'exécute avant et après `npx cap sync android` afin de
  détecter une mutation générée par Capacitor avant la compilation.

### 2.2 Cycle de vie Android obligatoire

- Un démarrage à froid, une reprise après mise en arrière-plan et une reconnexion réseau ne doivent
  pas dupliquer les listeners, polls, notifications ou mutations.
- Le bouton Retour ferme d'abord le dialogue ou la fiche courante, revient ensuite à l'onglet racine,
  puis quitte seulement depuis la racine. Un changement d'onglet ne doit jamais quitter l'application.
- Les intents Plex, Reddit, Magnet et installateur APK utilisent les API Capacitor natives, avec un
  message lisible lorsqu'aucune application ne peut traiter l'intent.
- Les validations terrain couvrent Android cible à chaque release et Android 12 lors des TNR manuels,
  périodiques ou des changements natifs à risque.

### 2.3 Runtime backend canonique

- **SEENIT-RUNTIME-001** — `/api/health` reste une route légère et indépendante des services privés,
  désactive le cache et identifie explicitement le backend `canonical`. Une réponse API SeenIt `2xx`
  en `text/html` est considérée comme une panne de routage et jamais comme un succès métier.
- Les handlers Express asynchrones transmettent leurs rejets au middleware d'erreur API ; une erreur
  Firebase ou service externe répond en JSON générique sans laisser la requête tomber dans le fallback
  SPA et sans terminer le process backend.
- Une bascule de runtime est non destructive : déployer le remplaçant, vérifier `/api/health`, exécuter
  un smoke métier, basculer le mapping/domaine, revalider les transports Sonarr/Radarr/qBittorrent/Plex,
  puis seulement retirer l'ancien runtime. L'ancien service n'est jamais supprimé avant preuve du
  remplaçant. Le runbook `docs/runtime-cutover.md` décrit ce séquencement et son rollback.

## 3. Compte, données et isolation

- **SEENIT-DATA-001** — Tout cache local contenant des données utilisateur est indexé par UID.
  Un cache ancien sans propriétaire prouvé est supprimé, jamais attribué au compte courant.
- **SEENIT-DATA-002** — Les téléchargements, intentions partagées, réglages Sonarr/Radarr/
  qBittorrent, sessions et états hors ligne sont isolés par UID et identité de configuration.
- **SEENIT-DATA-003** — Les journaux techniques persistés localement sont partitionnés par UID.
  L'ancien journal global est supprimé et aucun log collecté avant authentification n'est persisté.
- **SEENIT-DATA-004** — Lorsqu'une assertion interne Firestore indique une corruption de la
  persistance IndexedDB, SeenIt cible exclusivement la base locale correspondant au `projectId` et au
  `databaseId` réellement configurés. Une seule tentative automatique est autorisée pendant cinq
  minutes et son état est partagé par `localStorage` : en PWA, les autres onglets libèrent leur client
  Firestore avant la suppression puis ne rechargent qu'après le signal de succès ; dans l'APK, la même
  garde s'applique à l'unique WebView. Un diagnostic visible précède tout rechargement et une seconde
  erreur dans la fenêtre de garde interrompt l'autatisme afin d'éviter une boucle. Les autres bases
  IndexedDB de l'origine ne sont jamais supprimées.
- **SEENIT-DATA-005** — La base Firestore applicative SeenIt est exactement `default`. Le client
  PWA/APK la sélectionne explicitement et Firebase Admin utilise explicitement `getFirestore('default')`.
  Le dépôt canonique ne déclare aucun champ `firestoreDatabaseId` dans `firebase-applet-config.json` ;
  toute réinjection de cette métadonnée par AI Studio est rejetée et ne peut jamais piloter le runtime.
  `(default)`, une initialisation Admin implicite ou tout autre databaseId sont refusés hors migration
  de données explicitement approuvée, sauvegardée, testée et réversible.
- **SEENIT-DATA-006** — La base Firestore canonique `default` conserve Delete Protection activée afin
  d’empêcher sa suppression accidentelle. Aucun import/sync AI Studio, script ou agent ne désactive
  automatiquement cette protection. Une désactivation exige une opération de migration/suppression
  explicitement approuvée par l’utilisateur, précédée d’une sauvegarde et accompagnée d’un rollback.
  L’unique migration de quota gratuit autorisée est en plus sérialisée par #23, verrouille temporairement
  les accès client et backend, exporte puis restaure en répétition **chaque** base supprimée, compare un
  digest exhaustif des documents sans journaliser leur contenu, refuse tout trigger Firestore non inventorié
  et recrée `default` en Standard `eur3` avec Delete Protection avant de rétablir le trafic. Une erreur après
  le début de la bascule conserve le service en maintenance tant que `default` n’est pas restaurée et vérifiée.
  (#504) Un préflight en lecture seule évalue d’abord **toutes** les préconditions connues en une passe, dont le
  mode d’invocation réel de Cloud Run et `/api/health` ; un seul échec bloque avant la première ressource créée.
  Un lancement manuel ne peut exécuter que ce préflight. Une reprise ne rejoue que la restauration de `default`
  depuis l’export et le digest du checkpoint, et refuse un service déjà rouvert.
- **SEENIT-DATA-007** — Une date TMDB `YYYY-MM-DD` est une date calendaire, copiée telle quelle dans la
  bibliothèque : aucun décalage n’est déduit du réseau de diffusion (#407, MobLand sur Paramount+). Une
  série enregistrée avant la révision de dates 2 (`calendarDatesRevision` absent ou inférieur) est
  resynchronisée une fois depuis TMDB, même si son prochain épisode paraît futur, et chaque écriture de
  synchronisation marque la révision 2 ; aucune autre donnée de progression n’est modifiée par ce rattrapage.
- **SEENIT-DATA-008** — (retour du 14/11 : le passage automatique des métadonnées — au plus toutes les 12 h hors épisode attendu — est mémorisé par compte, sinon chaque lancement revérifiait douze séries finies de plus.) Une série terminée, archivée ou `completed` qui reprend l'antenne redevient active
  (#333, signalement terrain du 14/09 : *La Chute de Paris*, saison 2 diffusée mais « Revoir la série »).
  Cause : la synchronisation automatique excluait ces séries et ne les revérifiait jamais auprès de TMDB.
  Désormais : (1) toute série terminée/archivée/`completed`, non abandonnée, est revérifiée au plus tous les
  14 jours, 12 par passage au plus, les plus anciennes d'abord (coût TMDB borné) ; (2) quand la synchronisation
  trouve un premier épisode non vu **déjà diffusé** (`air_date` ≤ aujourd'hui), `status` redevient `watching`
  (la progression est conservée intégralement, aucun « Revoir » implicite) et l'archive **automatique** est
  levée ; un épisode seulement annoncé ne réactive rien (#304) ; (3) une archive **manuelle** est une intention
  distincte, mémorisée par `archiveSource: 'manual'` à l'archivage explicite et effacée au désarchivage ou au
  « Revoir » : la synchronisation ne la lève jamais, mais corrige tout de même `status`. Les séries archivées
  avant cette règle n'ont pas de provenance : elles sont traitées comme automatiques.
  Décision du 25/11 : (4) une série commencée dont un épisode déjà diffusé reste à voir et dont aucun épisode n'a
  été vu depuis 3 ans (trois années civiles comptées depuis le dernier épisode vu, jamais 3 × 365 jours ; une
  série jamais commencée, terminée sans épisode restant ou sans date de visionnage connue n'est jamais concernée)
  est archivée automatiquement pour inactivité (`archiveSource: 'inactivity'`,
  `inactivityArchivedAt`) par la seule passe de masse de la synchronisation, qui l'annonce : une actualité
  « Archivée automatiquement pour inactivité » par série dans la cloche et une notification système (groupée
  au-delà d'une série) si les actualités sont activées. Elle reste archivée tant qu'aucun épisode n'est vu, revient
  dès qu'un épisode l'est, et n'est jamais réarchivée pour la même inactivité si l'utilisateur la désarchive.
  Décision du 27/11 : « Désarchiver » est proposé sur l'actualité « ARCHIVÉE », comme action de la notification
  Android d'une série, et sur la fiche à la place de « Revoir la série » (qui remet la progression à zéro) ; il lève
  l'archive sans toucher à la progression, garde `inactivityArchivedAt` pour que la synchronisation ne la réarchive
  pas, et un toast permet d'annuler. L'annonce native reste dans le panneau tant que la série est archivée et en est
  retirée dès qu'elle revient ;
  (5) une série à jour, sans épisode annoncé, non déclarée finie par TMDB et dont le dernier épisode connu date
  de plus de 3 ans (même borne civile) est archivée en silence, et réactivée dès qu'un épisode est annoncé ou diffusé. L'identité est
  `mediaType + TMDB ID`, jamais le titre ; la réconciliation est idempotente et identique sur PWA et APK
  (même document Firestore).
- **SEENIT-DATA-009** — `status` décrit uniquement le suivi de l'utilisateur (`watching`, `completed`,
  `plan_to_watch`, `dropped`) ; l'état de diffusion TMDB vit dans `tmdbStatus` (#1163, audit Firestore du
  20/12/2026 : 192 séries importées portaient `Ended`/`Canceled` dans `status` et sortaient de toutes les sections).
  Toute valeur `Ended`/`Canceled` trouvée dans `status` est convertie à la lecture de la bibliothèque et avant
  chaque envoi groupé vers Firestore : `completed` si la série est à jour ou n'a plus de prochain épisode à voir,
  sinon `watching`, et l'ancienne valeur est reportée dans `tmdbStatus` s'il est vide. Les données existantes ont
  été migrées le 20/12/2026 avec la même règle ; aucun autre champ n'est modifié par cette conversion.
- **SEENIT-DATA-010** — L'identifiant d'une fiche est la clé de son document `users/{uid}/shows/{id}` : toute
  lecture le dérive de la clé, et aucune écriture complète (ajout, annulation d'un retrait, envoi groupé, Plex) ne le
  recopie dans le corps (#1174, audit AUD-FS-12). `lastSyncedAt` et `detailsSyncedAt` ne sont pas un doublon :
  `lastSyncedAt` date chaque passage de synchronisation TMDB, même sans changement, et décide du prochain passage ;
  `detailsSyncedAt` ne bouge que lorsque les détails changent et sert de révision des métadonnées du profil
  (le remplacer par `lastSyncedAt` relancerait les lectures TMDB du profil à chaque passage).
- **SEENIT-DATA-011** — Le type `Show` décrit tout ce que l'application écrit dans une fiche (#1176, audit
  AUD-FS-14) : `archiveSource` vaut `manual`, `inactivity` ou `null` une fois l'archivage automatique levé,
  `inactivityArchivedAt` date cet archivage, `calendarDatesRevision` trace la version des règles de dates, et
  `networks` vaut `null` quand TMDB ne connaît aucun diffuseur. Le prochain épisode à voir est toujours un
  épisode précis (saison et numéro). Un ajout n'écrit jamais `null` à la place d'un champ absent.
- **SEENIT-DATA-012** — Un visionnage enregistré (`episodeRecords`) correspond toujours à un épisode vu
  (`seenEpisodes`) : retirer un vu retire son enregistrement, et « Remettre dans À voir » depuis un profil d'acteur
  vide la progression et son historique ensemble, l'annulation restaurant les deux (#1177, audit AUD-FS-15 :
  19 enregistrements orphelins sur 4 séries ; cette remise à zéro était la seule écriture qui vidait l'un sans l'autre).
- **SEENIT-DATA-013** — Conventions des données Firestore (#1178, audit AUD-FS-16) : les dates applicatives sont des
  millisecondes epoch (`number`, ex. `updatedAt`, `createdAt`, `watchedAt`) ; un `Timestamp` Firestore n'est utilisé
  que pour un champ lu par une politique TTL (`expireAt`) ou pour une collection écrite seulement par le backend
  (appareils, accusés, webhooks). Les champs sont en camelCase, sauf les champs recopiés tels quels d'un fournisseur
  et interrogés sous ce nom (`air_date` des rappels, requête du serveur). Aucune valeur factice : un rappel ne stocke
  plus de jeton (`fcmToken` valait `''` ou un marqueur), le serveur envoyant aux appareils enregistrés du compte.
  Toute nouvelle collection suit ces règles ; les anciennes s'y alignent au fil des évolutions.
- Une réponse asynchrone capture l'UID et un epoch ; elle est ignorée si le compte change avant
  son écriture.
- La PWA et l'APK d'un même UID partagent Firestore et convergent vers les mêmes données, sans
  partager les secrets ou caches avec un autre UID.
- La déconnexion arrête les listeners, polls et abonnements, révoque l'appareil de notification
  courant et purge l'état mémoire du compte précédent.

### 3.0 Actualités

- **SEENIT-NEWS-001** — #437, demande du 22/12/2026 (`USR-2026-12-22-001`) : une actualité de série (annulée,
  terminée, nouvelle saison, date annoncée, dernière saison) n'attend plus la resynchro complète, qui ne relit une
  série qu'à la sortie d'un épisode connu ou tous les 7 jours (14 pour une série terminée). À chaque passage
  automatique de la synchro des détails (au plus toutes les 12 h), les séries suivies déjà synchronisées, hors
  abandonnées, que ce passage ne relit pas et qui n'ont été ni synchronisées ni contrôlées depuis 12 h sont
  contrôlées par leur seule fiche TMDB, 40 au plus, les moins récemment contrôlées d'abord (sans lecture Firestore).
  Seule une série dont le statut, le prochain épisode annoncé ou le nombre d'épisodes contredit sa dernière synchro
  est resynchronisée ; un champ absent ou une panne TMDB ne prouve aucun changement. Une même actualité porte un
  identifiant de document stable (type, série, épisode annoncé), si bien que la PWA et l'APK du même compte ne la
  dupliquent pas et que son état « lu » la suit. Les articles de presse (casting, interviews) restent hors périmètre
  (API payantes, objectif 0 €).
- **SEENIT-NEWS-002** — #1211, demande du 22/12/2026 (`USR-2026-12-22-003`, « Tout : TMDB + scoops presse ») :
  l'écran Actualités ajoute aux faits SeenIt des scoops presse et les bandes-annonces récentes, toujours à 0 €.
  Le backend lit uniquement les flux RSS publics AlloCiné et TVLine (Deadline refuse les lecteurs automatiques,
  Google Actualités l'interdit), 3 Mo et 8 s au plus par flux, cache 20 min par source, liste connue gardée en
  cas de panne avec nouvel essai à 5 min, articles de 7 jours au plus ; seuls les liens https du domaine de la
  source sont gardés et le texte est réduit à du texte brut. `GET /api/news/scoops` exige l'authentification et
  ne reçoit aucune donnée de la bibliothèque : le rattachement à une série suivie (hors abandonnées et archivées)
  se fait sur l'appareil, par titre, **à titre de lien éditorial uniquement** (aucune donnée de série, Plex ou
  téléchargement n'en dépend, §5.1 inchangé) : catégorie du flux égale au titre, titre d'article commençant par
  la série suivi de « : », « - » ou « saison », ou mention exacte en mots entiers d'un titre d'au moins deux mots
  et huit caractères ; la série dérivée plus précise l'emporte. Les vidéos sont les Trailer/Teaser YouTube de la
  fiche TMDB déjà mise en cache, publiées depuis 21 jours au plus, pour 30 séries au plus. Scoops et vidéos sont
  rafraîchis au plus toutes les 30 minutes (copie locale par compte). Leur état lu est borné aux 400 derniers
  identifiants, hors `readNewsIds` (élagué par la cloche). Pas de « Terminée » pour une série vue en entier, rien
  pour une série abandonnée ou archivée (sauf « Archivée », qui propose de la ressortir).
  Retour terrain du 22/12/2026 (1.4.387 : doublons, dates passées, presque aucun scoop) : une seule carte de sortie
  par série (la plus récente) et une par statut, jamais une date de sortie passée, date en français (« Saison 4 le
  15 février 2027 », « Reprise de la saison 2 (épisode 4) le … »), statut (annulée, renouvelée, terminée) gardé
  60 jours ; une nouvelle actualité de sortie porte `seasonNumber`, `episodeNumber` et `airDate`. Sources : AlloCiné
  (rubrique séries et actualités), Écran Large (séries) et TVLine, un article présent dans deux flux une seule fois.
  AlloCiné nomme rarement la série dans son titre : le flux garde aussi les noms d'œuvres cités (guillemets du
  résumé, premier lien d'œuvre du contenu, jamais le texte) et le chapô que le flux destine aux lecteurs RSS
  (220 caractères, affiché sous le titre), rapprochés à l'égalité ou à la franchise d'une série
  dérivée suivie (« Prison Break » → « Prison Break: Black Creek »). Un scoop peut viser une série terminée ou
  archivée (reboot, suite), jamais une abandonnée. Chaque rafraîchissement ajoute les nouveaux scoops aux
  précédents sur l'appareil : 7 jours, 300 au plus.
  Second retour terrain du 22/12/2026 (1.4.388 : « un résumé sans ouvrir le site », « plus d'infos ») : toucher un
  scoop ouvre son résumé dans l'application (chapô puis accroche que l'éditeur publie dans son flux, entités
  décodées, 700 caractères au plus, coupés sur un mot), avec « Lire l'article sur … » et « Voir la série » ; la page
  de l'article n'est jamais lue. Le sujet d'un article est le premier nom entre guillemets du résumé et le premier
  lien d'œuvre (un article sur la série Warcraft citant les producteurs de « Westworld » n'est plus rattaché à
  Westworld). Mesure sur la liste réelle : Collider, ScreenRant, TV Insider, SpoilerTV, Écran Large films et
  AlloCiné cinéma n'apportent presque aucun scoop rattachable (et du bruit), ils ne sont pas ajoutés. Les films à
  voir (30 au plus, fiche TMDB en cache) ajoutent leurs bandes-annonces de moins de 21 jours et une carte de sortie
  en France (cinéma, plateforme avec son nom, télé ; ni avant-première ni copie physique) : la sortie des 14
  derniers jours, sinon la prochaine annoncée, sans âge affiché. Le filtre « Saisons » devient « Sorties ». Une
  affiche absente (série annoncée sans affiche TMDB) laisse place à la grande image, sinon aux initiales.
  Troisième retour terrain du 22/12/2026 (1.4.389 : « pas d'anglais », « un swipe à droite pour supprimer comme
  pour les notifs ») : sources en français seulement (TVLine retiré, un scoop anglais en copie locale n'est plus
  montré), bandes-annonces en VF seulement. Glisser une carte vers la droite la retire, avec le geste et le toast
  « Annuler » des notifications (#876) ; la carte est aussi marquée lue. Les retraits (identifiants d'affichage,
  400 derniers) sont gardés sur l'appareil (`dismissed_news_ids`) et dans `news_preferences.dismissedIds`,
  fusionnés à l'ouverture : une carte retirée ne revient ni à l'actualisation ni sur un autre appareil, et ne
  compte plus dans le badge.
  Quatrième retour terrain du 22/12/2026 (« appui long sur l'icône pour masquer les actualités, Ludo n'aime pas ») :
  un appui long (550 ms) sur le bouton Actualités d'À voir le masque, avec un toast « Annuler » ; rien n'est plus
  chargé ni compté. L'interrupteur « Actualités » de Réglages → Application les remet (drapeau par compte
  `home_news_visible`, affiché par défaut).
  Nouveau design du 22/12/2026 (maquette A « À la une » choisie par Julian) : sur « Tout », le scoop de moins de
  7 jours le plus récent s'affiche en grand avec la photo jointe par le flux (`enclosure` AlloCiné, https et domaine
  de la source ou CDN acsta.net seulement), puis une rangée « Bandes-annonces » (miniatures YouTube), une rangée
  « Prochaines sorties » (affiche + pastille de date, la plus proche d'abord), puis une liste compacte avec image.
  Plusieurs scoops sur la même fiche suivie (jamais par titre) forment une seule carte « +N » ; la lire ou la
  retirer vaut pour tous ses articles, et son résumé liste les autres. Les filtres gardent la liste seule.

### 3.1 Amis

- **SEENIT-SOCIAL-001** — Décision du 02/12/2026 : un utilisateur voit où en sont ses amis SeenIt, pour en parler.
  L'amitié est réciproque et naît d'une demande acceptée : chacun a un code ami de 8 caractères sans caractère
  ambigu (affiché `ABCD-2345`) ; entrer le code d'un autre lui envoie une demande, qu'il accepte ou refuse ; deux
  demandes croisées deviennent une amitié. Retirer un ami, refuser une demande ou annuler une demande envoyée
  supprime le lien des deux côtés. Une demande seule ne donne accès à rien. Au plus 50 amis et 50 demandes en
  attente. Le prénom affiché vient du compte Google, jamais de l'adresse e-mail. L'avatar d'un ami est la photo de
  son compte Google (claim `picture` du jeton vérifié, seulement en https sur `*.googleusercontent.com`), recopiée
  dans son graphe, ses liens et sa carte ; l'initiale colorée reste le repli sans photo ou si l'image ne charge pas.
  Pour les comptes déjà créés, l'appli recopie au démarrage la photo du fournisseur Google dans le profil Firebase
  quand il n'en a pas, et le backend l'ajoute à la carte déjà publiée (retour du 07/12).
  Chaque utilisateur publie une **carte d'activité** unique (`friendCards/{uid}`) : au plus 300 titres, les plus
  récents, avec titre, affiche et image de fond TMDB (chemin court, même si la bibliothèque garde l'URL complète),
  statut, dernier épisode vu, nombre d'épisodes vus et diffusés, note et date de dernière activité, plus ses 40
  derniers visionnages à heure réelle (série, saison, épisode ou film, jamais un horaire deviné ni un titre
  d'épisode). Jamais de téléchargement, Plex ni appareil. Le graphe d'amitié
  (`friendGraph/{uid}`, `friendCodes/{code}`) et les cartes sont des collections serveur : les règles Firestore
  restent fermées au client et tout passe par `/api/friends` authentifié, qui ne renvoie que les cartes des amis
  réciproques qui partagent leur activité. Coût : une lecture du graphe plus une par ami et par rafraîchissement,
  au plus toutes les 20 minutes (ou à l'ouverture de Réglages > Amis, et de la liste ou de la fiche d'un ami si la
  vue a plus de 30 s) ; la carte n'est republiée qu'une minute après la dernière modification de la bibliothèque,
  seulement si son contenu a changé et qu'au moins une personne (ami ou demande) peut la lire, sauf la toute
  première publication, faite après 3 s. Un ami sans carte publiée est présenté comme « Activité pas encore
  reçue », distinct d'un ami qui a coupé le partage. La fiche d'un ami ouverte depuis la liste masque cette liste,
  que Retour fait réapparaître.
  Réglages > Amis porte l'interrupteur « Activer les amis », activé par défaut et mémorisé par appareil et par
  UID (désactivé : rien n'est affiché ni chargé), les demandes, la liste d'amis, le code ami et « Partager mon
  activité » (désactivé : la carte publiée est vidée ; seul ce réglage explicite change le consentement, une
  publication automatique d'un autre appareil applique le réglage enregistré côté serveur). Les amis apparaissent sans prendre de place : avatar sur la
  barre de saison des cartes À voir à l'épisode où l'ami s'est arrêté (plus de bouton Amis dans l'en-tête d'À voir,
  retour du 07/12 : l'accès est Moi > Amis et une demande reçue met une pastille sur l'onglet Moi), carte « amis » sur les fiches série et film (position relative, dernier épisode vu de chacun, date du dernier
  visionnage, « Recommander à » pour un ami qui n'a pas le titre ; ni note ni « En parler », retour du 04/12), pastille
  dans la liste des épisodes, et page d'un ami en plein écran (retour du 03/12), faite des composants existants :
  « En même temps » (mes cartes Reprendre des séries que nous regardons tous les deux, l'ami posé sur la barre,
  qui est devant et de combien), « Vous avez vu le même épisode », « Son historique » (lignes et frise de
  l'Historique, où j'en suis à chaque ligne), « Il regarde, pas toi » (la grille et les cartes d'Explorer :
  note, diffuseur, Série/Film, année, Ajouter), « Vous attendez tous les deux » (carte d'À venir) et « À recommander »
  (mes titres likés qu'il n'a pas commencés, même s'ils sont dans sa liste à voir). Retour du 04/12 : la page prend
  l'en-tête et les marges d'un écran des Réglages, garde la barre du bas (toucher un onglet la referme) et finit par
  un « Retirer … de mes amis » discret ; Moi a une entrée Amis qui ouvre la liste. Les codes
  d'épisode s'écrivent `S04 | E06`. Le titre d'un épisode n'est montré que si je l'ai vu. Aucun point « en
  ligne » : SeenIt ne sait pas si un ami a l'appli ouverte à l'instant.
  Recommander un titre range une recommandation dans le graphe de l'ami (30 au plus, une seule par titre et par
  ami, effacée si l'amitié cesse, lue avec ses amis sans lecture en plus) et lui envoie un push « <prénom> te
  recommande … ». Une demande d'ami et son acceptation envoient aussi un push. Recommandations et demandes reçues
  rejoignent la page Notifications ; toucher une recommandation ouvre son titre, une demande ouvre la liste des
  amis.

## 4. Identité des médias

- **SEENIT-IDENTITY-001** — Une identité de film ou série SeenIt est canonique par **TMDB ID**.
  TVDB/IMDb peuvent exister comme métadonnées techniques, mais doivent être résolus vers TMDB avant
  toute association média. Le titre, le titre original, l'année, la popularité, le nom de fichier,
  le nom de release ou la position d'un résultat ne sont jamais une preuve d'identité.
- **SEENIT-METADATA-001** — Le titre éditorial d'un film ou d'une série privilégie le `title`/`name`
  de la fiche TMDB demandée en `fr-FR`. Un `title` déjà persisté dans le suivi reste un fallback avant
  ou hors hydratation TMDB, jamais une autorité supérieure à la métadonnée localisée fraîche. Après
  résolution du média exact par `mediaType + TMDB ID`, SeenIt peut faire converger uniquement le champ
  `title` du document suivi et de son cache UID vers cette valeur ; cette convergence ne réécrit ni
  progression, statut, favori, note, provenance, ni timestamp métier. Si TMDB ne fournit aucun titre
  localisé exploitable, SeenIt conserve le meilleur titre disponible sans traduction inventée et sans
  utiliser un titre pour retrouver ou désambiguïser l'identité.
- Pour les téléchargements, un transfert physique ne se fusionne que par `requestId`, infohash/downloadId
  ou alias exact, ou chemin de transfert exact. Une taille, un titre ou un nom de release, même combinés,
  ne suffisent jamais ; une ambiguïté reste non résolue.
- Pour un épisode Plex, l'identité de série provient exclusivement de la série parente.

## 5. Bibliothèque et progression

- Films et séries proviennent de TMDB et sont stockés sous une clé stable liée au type et au
  TMDB ID.
- Une synchronisation externe ne déduit jamais une suppression depuis une simple absence. Une source
  explicitement bidirectionnelle peut toutefois appliquer un état contraire lorsqu’elle fournit une preuve
  autoritative. Pour Plex PMS, l’état courant **non vu** est confirmé sur l’identité technique exacte
  lorsque la métadonnée existe encore et n’expose aucun compteur de vue positif. Plex peut encoder ce zéro
  soit par `viewCount=0`, soit en omettant `viewCount` sur la réponse exacte `/library/metadata/{ratingKey}`.
  Ce signal vaut état non vu en full comme en delta, sous réserve de la propriété Plex définie par
  `SEENIT-PLEX-006`. Un 404, un timeout, un serveur ignoré ou une simple absence du snapshot ne valent
  jamais confirmation non vue.
- Les écritures doivent rester idempotentes et la signature de bibliothèque indépendante de
  l'ordre reçu.
- Les écrans lourds sont chargés à la demande ; les listes conservent des clés et un ordre
  visuel stables.

### 5.1 Accueil « À regarder » — classement des séries

Le classement actuel des séries sur la page d'accueil utilise un seuil de **60 jours**, et non de
30 jours. Il s'applique après le filtrage des séries encore candidates à un visionnage :

- **SEENIT-UX-021** — **Nouveautés** est prioritaire et réservé, depuis le retour terrain du 08/11
  (`USR-2026-11-08-006`), à une saison dont tu en es à l'**épisode 1** : nouvelle saison, ou série pas encore
  commencée, dont cet épisode est sorti depuis 60 jours ou moins. L'épisode est celui de la carte
  (`resolveWatchCardResume`), jamais la seule date de première diffusion de la série : un épisode 5 qui sort
  dans une série lancée il y a 20 jours n'est pas une nouveauté.
- **Continuer à regarder** contient une série déjà commencée, non classée dans « Nouveautés », lorsque
  son dernier visionnage connu date de **60 jours ou moins** (`<= 60 jours`), ou lorsqu'un nouvel épisode,
  sorti depuis ce dernier visionnage, a 60 jours ou moins (tu étais à jour, il t'attend). La date privilégiée est
  le `watchedAt` le plus récent d'un épisode réellement présent dans `seenEpisodes`; en l'absence de
  preuve explicite exploitable, `lastWatchedAt` puis `createdAt` servent de repli pour les données legacy.
  Ordre : la dernière activité en tête — le dernier visionnage, ou la sortie d'un nouvel épisode depuis ce
  visionnage : un épisode sorti aujourd'hui passe devant ce qui a été vu avant, et ce qu'on regarde ensuite
  (ici ou ailleurs) repasse devant lui (`SEENIT-UX-018`).
- **SEENIT-UX-024** — **Bientôt disponible** (`USR-2026-11-27-001`, maquette validée ; nommée « Ça revient » jusqu'au retour du 17/12, qui la renomme car elle annonce aussi des premières), entre « Continuer à regarder »
  et « Nouveautés » : les séries de la liste, ni archivées ni abandonnées, dont le prochain épisode annoncé
  (`nextEpisodeToAir`) sort dans 1 à 45 jours et qui entrent dans l'un de ces cas :
  **retour** (épisode 1 d'une saison 2 ou plus, la saison précédente vue en entier — par son total prouvé,
  sinon parce qu'il ne reste rien de sorti à voir), **première** (épisode 1 de la saison 1, aucun épisode vu) ou
  **finale** (dernier épisode, prouvé, d'une saison dont tous les épisodes précédents sont vus). La sortie la plus
  proche d'abord, huit cartes au plus (`SEENIT-UX-025`) ; section masquée si vide. Depuis le retour terrain du 03/12 (`USR-2026-12-03-001`), la
  section a la présentation des autres sections d'À regarder (titre, compteur, bascule carrousel / liste) et
  chaque carte est celle de l'onglet À venir, de même gabarit que Continuer à regarder : affiche, code de
  l'épisode qui revient et sa date, progression de la saison, et « J-N » qui porte la cloche de cet épisode
  (`SEENIT-NOTIFICATION-009`) ; la carte ouvre cet épisode, et la tuile de fin « Tout À venir » ouvre l'onglet
  À venir. Le jour de la sortie, la série n'y est plus : elle suit les règles
  ci-dessus (Nouveautés ou Continuer à regarder).
  Une section « Bientôt disponible » non vide compte comme du contenu : À voir n'affiche pas « Rien à regarder
  pour le moment » à côté (revue Codex #1140).
- **SEENIT-UX-025** — **Bientôt disponible, sur les vraies données** (`USR-2026-11-27-003`) : un **retour** où la saison
  précédente est vue en entier s'annonce jusqu'à **120 jours** (les nouvelles saisons se datent des mois à
  l'avance) ; première et finale restent à 45 jours. Sous 45 jours, un **retour** dont la saison précédente est
  commencée mais pas finie, ou une **finale** d'une saison commencée où il reste des épisodes sortis, entre aussi,
  avec « N à rattraper » après la date de la carte — seulement quand le total de la saison est
  prouvé. Toujours la sortie la plus proche d'abord, désormais **huit cartes** au plus.
- **SEENIT-UX-026** — **PWA grand écran** (`USR-2026-12-03-002`, #467) : la PWA Web, hors APK, passe en
  shell desktop à partir de **1024 px** de large (`<html data-shell="desktop">`). Une **barre latérale** (À voir,
  Explorer, Téléchargements si activé, Moi, amis, compte) remplace la barre basse ; fiches série et film en deux
  colonnes, **Réglages en deux volets** (la liste reste utilisable quand un réglage est ouvert), feuilles et pages
  de versions en panneaux à droite. Toute règle de style desktop dépend de `data-shell` : le mobile ne change pas.
- **SEENIT-UX-027** — **Mise à jour des séries** (`USR-2026-12-23-003`, #1228) : l'actualisation TMDB des séries a son
  propre indicateur sur l'accueil, le logo TMDB dans un anneau vert, visible seulement pendant qu'elle tourne et
  quel que soit le serveur associé. Sa fenêtre « Synchro TMDB » dit ce que SeenIt fait, la série en cours, le rang et le pourcentage, et
  se ferme avec la fin. Le raccourci Plex ne parle que de Plex et n'apparaît jamais sur un compte sans Plex. Les trois
  indicateurs tiennent à 360 px.
- **Pas vu depuis un moment** contient les séries candidates qui ne sont ni dans « Nouveautés » ni dans
  « Continuer à regarder ». Pour une série déjà commencée, cela correspond donc à un dernier visionnage
  **strictement supérieur à 60 jours** (`> 60 jours`). Une série jamais commencée et devenue trop ancienne
  pour « Nouveautés » peut également apparaître dans cette section ; son intitulé ne signifie donc pas
  que chaque carte a forcément déjà été visionnée.
- La frontière est inclusive côté « Continuer à regarder » : à exactement 60 jours la série y reste ;
  elle bascule dans « Pas vu depuis un moment » seulement au-delà, sous réserve des autres règles de
  classement. Ainsi une série affichée « il y a 38/39 jours » dans « Continuer à regarder » est conforme
  au comportement attendu.

### 5.2 Explorer « Au cinéma » — preuve théâtrale France

- **SEENIT-DISCOVER-003** — Refonte mobile Explorer E-01 à E-33 ([handoff](../design/explorer-refonte-2026-10-28.md), #787). Hero 368 px uniquement sur Tout sans filtre ; commandes et catégories collantes. Recherche dédiée en liste : bibliothèque locale instantanée sans filtres, puis TMDB et personnes ; identités type+ID, surlignage insensible aux accents et ajout plan_to_watch. Clavier à 8 px ; après fermeture avec texte, champ à 30 px + safe area et nav cachée ; sans texte, sortie et restauration exacte du scroll. Navigation identique sur les onglets, sans loupe annexe. Filtres directs par onglets et pastilles, préférences plateformes isolées par UID. Aperçu vidéo muet, trois actions verticales. Les personnages sans source restent masqués ; commandes YouTube natives conservées, aucune progression fictive. Choix ouverts validés par le propriétaire le29/10 : bouton +, hero masqué avec filtres, retrait du synopsis et du bouton Remonter. E-18 : toasts au-dessus du dock réel ; E-19 : ouverture clavier fermé et retour à la requête. Aucun APK demandé pour ce lot.

- **SEENIT-DISCOVER-004** — Recherche et fiche de personnages de fiction E-40..49 / P-01..12 : [complément4c](../design/explorer-personnage-2026-10-29.md), #398/#787. Source validée : bibliothèque et univers reliés prouvés, index public borné côté backend, cache et quotas ; personnages distincts des acteurs. La recherche filtre un index local des distributions publiques par titre (14 j, IndexedDB, sans donnée privée) alimenté par `/api/media/characters/index` (24 titres par lot, cache serveur compact partagé, échecs et délai de reprise signalés) : une frappe ne relance aucun balayage de la bibliothèque et un quota atteint produit une couverture partielle signalée puis reprise, jamais une liste vide silencieuse. La route historique `/api/media/characters` reste servie pour les APK installées. Progression privée et favoris locaux par UID. Les ratios vus et co-crédits exigent les identités exactes des épisodes ; les calculs incomplets sont signalés, jamais fabriqués depuis aggregate_credits seul. Fiche personnage (#872) : le nom d'univers ne vient que d'une source exacte (collection TMDB, ou l'œuvre elle-même) ; un groupe du catalogue sans nom propre masque l'univers au lieu d'emprunter le titre de son premier membre. Tant que les apparitions ne sont pas toutes vérifiées, « vus par toi » affiche au moins les vus déjà prouvés (« ≥ N »), jamais « — » quand un épisode vu est connu. La fiche, ouverte depuis la recherche, occupe tout l'écran et défile jusqu'en bas même si la zone visible a été mesurée clavier ouvert : une couche de dialogue ne suit le clavier que pendant une saisie. Retour du 21/11 : la fiche réserve la barre système Android en bas (`safe-area-inset-bottom`), sinon sa dernière carte reste cachée sans pouvoir défiler ; dans la recherche, deux personnages de même nom et de deux univers restent distincts, et l'œuvre où il apparaît remplace l'univers quand celui-ci n'a pas de nom. Retour du 21/11 (refonte) : la fiche garde la barre de navigation ; la photo de l'interprète principal (et des suivants en médaillons) remplace les initiales ; un interprète affiche un décompte (« 8 films ») ou son titre seul, jamais la liste des titres ; le parcours reprend les cartes de l'Historique (affiche, titre or, année · durée, statut, Vu à droite) ; le total dit « films », « épisodes » ou « apparitions » quand films et séries se mêlent.

- **SEENIT-DISCOVER-008** — Recherche sur l'image à la une ([handoff](../design/refonte-moi-films-explorer-2026-11-11.md), #942).
  Tant que l'image à la une est visible, un champ « Rechercher un film, une série… » posé en haut de
  l'image ouvre la recherche (même entrée que la loupe), sans hauteur ajoutée ; la loupe ronde de la barre
  collante est alors masquée et revient dès que ce champ sort de l'écran, si bien qu'un seul contrôle de
  recherche est visible et qu'E-03 (recherche à toute profondeur) reste vraie. Le rang « #N » quitte le coin
  haut de l'image et se place à droite des badges.
- **SEENIT-DISCOVER-007** — Explorer reste frais et fluide (#853) :
  - **Tendances du jour.** « Tout », « Films » et « Séries » partent de la tendance TMDB du jour,
    complétée par celle de la semaine, sans doublon. Le complément « populaire » ne garde que les
    nouveautés : films sortis depuis 18 mois, séries dont un épisode a été diffusé ces 60 derniers jours.
    Un titre y est retenu dès 10 votes TMDB, au lieu de 50, pour que les sorties de la semaine
    remontent. Les titres déjà vus restent masqués et les personnes de la tendance « all » restent dans
    leur rangée dédiée, jamais dans la grille des titres.
  - **Défilement infini sans attente.** Dès qu'une page est affichée, la suivante est préparée quand le
    fil principal est libre (sources TMDB et preuves « Au cinéma » comprises), puis reprise telle quelle
    une seule fois. Elle est rechargée après 10 minutes ou si un filtre change. Le déclenchement a lieu à
    1 200 px du bas ; le libellé « Chargement… » n'apparaît qu'au-delà de 250 ms.
  - **Filtre d'âge.** Il garde son anticipation dédiée (sources Discover, âges de la page suivante) et
    n'utilise pas ce préchargement, car il publie des résultats partiels pour la page en cours.

- **SEENIT-DISCOVER-001** — La catégorie Explorer **« Au cinéma »** et tout badge portant ce libellé
  exigent une preuve TMDB de sortie théâtrale en France : une entrée `release_dates` de pays `FR` et de
  type `2` (Theatrical limited) ou `3` (Theatrical), dans la fenêtre courante de J-75 à J+10. Une date
  générique `release_date` / `primary_release_date` ne suffit jamais ; une sortie uniquement numérique
  (`type=4`), physique (`type=5`) ou TV (`type=6`) est exclue.
- La liste Explorer utilise `discover/movie` avec `region=FR`, `with_release_type=2|3` et des bornes
  `release_date.gte/lte` uniquement comme **préfiltre de candidats**. Avant tout badge ou inclusion finale
  dans « Au cinéma », ces candidats sont enrichis en lot avec leurs `release_dates` France détaillées puis
  repassent dans le résolveur canonique. Un marqueur inline issu du Discover ne constitue jamais une preuve
  suffisante à lui seul, notamment pour les projections événementielles terminées.
- Les autres listes Explorer enrichissent elles aussi en lot leurs films avant le rendu final des cartes :
  un même film aboutit donc à la même décision sur Tout/Films/recherche/« Au cinéma » et sur sa fiche, sans
  appel TMDB unitaire par carte. Les fiches détaillées utilisent les `release_dates` déjà récupérées avec
  les détails du film. La logique est commune à la PWA et à l'APK.
- Sur la fiche Film, cette même décision canonique remplace le libellé générique du chip principal par
  **« AU CINÉMA »** dans le même emplacement, en conservant la durée lorsqu'elle est connue. Aucun second
  badge cinéma n'est rendu plus bas ; un film hors cinéma conserve le chip **« FILM »**. La ligne de
  métadonnées reste repliable sans chevauchement sur les largeurs mobiles usuelles et le shell froid
  conserve sa géométrie stable.
- TMDB permet de distinguer théâtral et digital mais ne constitue pas une base temps réel des séances :
  « Au cinéma » signifie ici sortie théâtrale française dans cette fenêtre, pas présence garantie dans
  au moins une salle aujourd'hui.
- **SEENIT-DISCOVER-002** — Explorer permet de filtrer les **films** selon une année de sortie minimale
  exclusive. Une sélection « Sortis après Y » signifie strictement `année > Y` : elle force le type
  **Films** et transmet à TMDB `primary_release_date.gte=(Y+1)-01-01` sur chaque page Discover. Une date
  absente ou invalide est exclue quand le filtre est actif. Le seuil se combine en ET avec plateforme,
  genre, âge conseillé, note et tri ; le cache/préchargement progressif d'âge inclut ce seuil dans son
  identité afin qu'un changement d'année ne réutilise jamais une page source d'un autre filtre.
  En recherche texte, le même seuil est vérifié localement sur `release_date`, sans requête
  supplémentaire. « Réinitialiser » et le reset complet d'Explorer remettent l'année à « Toutes ».

### 5.2.1 Classification parentale et âge conseillé

- **SEENIT-PARENTAL-001** — La classification d'âge SeenIt est conservatrice et commune à la PWA et
  à l'APK. La seule source automatique est une **certification US explicite de TMDB** : `release_dates`
  pour un film et `content_ratings` pour une série. Une certification française, un genre, un titre,
  un synopsis, une plateforme, une popularité ou une date ne sert jamais à inventer ou abaisser un âge.
  SeenIt ne scrape ni Apple TV, ni Netflix, ni une autre plateforme pour déterminer cette donnée.
- Le résolveur conserve la certification originale et sa provenance : `G`, `TV-Y` et `TV-G` valent
  « Tous publics » ; `TV-Y7` vaut `7+` ; `PG` et `TV-PG` valent `10+` ; `PG-13` vaut `13+` ; `TV-14`
  vaut `14+` ; `R` vaut `17+` ; `NC-17`, `TV-MA` et une certification numérique explicite `18` valent
  `18+`. Une valeur absente, vide ou non reconnue devient **« Âge à vérifier »**, jamais « Tous publics ».
  L'affichage automatique expose la preuve sous une forme du type `PG-13 · US · 13+` afin de ne jamais
  faire passer cette traduction pour une classification CNC française.
- Les éventuelles corrections personnelles historiques déjà stockées pour un média exact
  (`mediaType + TMDB ID`) restent lisibles sous le même UID Firestore afin de ne pas casser les données
  existantes et conservent leur priorité sur TMDB lorsqu'elles existent. **SeenIt n'expose plus aucun
  contrôle dans la fiche permettant de créer, modifier ou supprimer une correction d'âge personnelle.**
  Ces données legacy ne modifient jamais la donnée TMDB source et ne sont jamais retrouvées par titre
  ou année.
- Le filtre Explorer est nommé **« Âge conseillé »**. Il représente une borne maximale cumulative :
  par exemple `10 ans` conserve les classifications explicites « Tous publics », `7+` et `10+`, mais
  exclut `13+`, `14+`, `17+`, `18+` et toute valeur « Âge à vérifier ». Le mode « Tous » ne filtre pas.
- Explorer résout cette preuve via les payloads TMDB minimaux `release_dates` ou `content_ratings`.
  Une page `Tout` complète est coalescée dans un transport backend streamé. Avec le tri **Populaires**,
  les classifications sûres sont rendues progressivement sur la première page comme sur les suivantes :
  dès qu'une carte sûre apparaît, sa position relative est figée pour la génération courante et les
  nouvelles cartes sûres s'ajoutent sans déplacer celles déjà visibles ; le résultat complet conserve
  ce même ordre de présentation stable. Avec un tri explicite par note, date ou titre, la page attend sa
  résolution parentale complète avant d'afficher ses nouveaux résultats afin de respecter exactement le
  tri choisi sans réordonner une grille en cours de chargement. La concurrence fournisseur reste bornée :
  24 appels constituent la fenêtre nominale et, si cette fenêtre reste bloquée, seule la queue de la page
  courante peut être admise après 1 s, sans jamais dépasser 40 appels pour cette page. Une fiche média
  complète ne doit jamais être hydratée uniquement pour appliquer le filtre d'âge.
- Pour un filtre strict inférieur à 18 ans, Explorer peut pousser la borne **film** dans
  `discover/movie` via les certifications US TMDB afin d'éviter de charger des candidats déjà hors
  limite. Ce préfiltre n'est qu'une optimisation : le résolveur SeenIt reste la validation finale et il
  est désactivé dès qu'un choix personnel admissible pourrait sauver un film exclu par TMDB. Aucun
  paramètre de certification n'est supposé filtrer `discover/tv`.
- Une réponse TMDB parentale réussie est mémorisée sous `mediaType + TMDB ID` dans un cache public
  local borné pendant 7 jours et dans un index backend partagé Firestore de même durée ; chaque preuve
  persistée porte un `expireAt` (Timestamp) que la politique TTL Firestore utilise pour la supprimer une
  fois périmée, afin que la collection ne grossisse pas sans fin (#1166). Le document porte une seule
  forme par `schemaVersion` : la version 2 contient les détails compacts actuels ; une preuve d'une autre
  version est ignorée puis recalculée (#1167). Une absence
  explicite de certification US y reste une preuve « Âge à vérifier » et évite le même appel répété.
  Une erreur réseau, un timeout ou une réponse invalide n'est jamais transformé en preuve et n'est
  jamais persisté. Les caches conservent la preuve brute TMDB, pas l'âge calculé, afin qu'une évolution
  du mapping SeenIt soit appliquée immédiatement.
- Pendant un filtre d'âge actif, Explorer maintient une **fenêtre bornée de deux pages Discover source
  en avance**. Dès qu'une page est résolue, les preuves TMDB de la page suivante sont aussi lues en
  tâche de fond, sous les mêmes caches, bornes et quotas (#853). Cette anticipation n'assouplit jamais
  la classification : le résolveur reste seul juge. La page atteinte réutilise la lecture en cours au
  lieu d'en ouvrir une seconde ; un changement ou le retrait du filtre l'annule (#855). Le quota de classifications
  manquantes passe de 240 à 480 par compte et par minute, car les preuves « Au cinéma » le partagent. Une page préchargée est réutilisée exactement une fois par la
  pagination normale, l'ordre des pages reste inchangé et un changement de filtre invalide
  immédiatement la fenêtre.
- La fiche, les cartes et Explorer réutilisent le même résolveur ; aucune copie locale de mapping ou
  heuristique de genre n'est autorisée.
- Le diagnostic de performance du filtre peut corréler temporairement son chemin client/backend avec un
  UUID éphémère par génération. Les traces peuvent mesurer page, seuil d'âge, volumes, concurrence,
  attente d'authentification/transport, ordre du stream, durées fournisseur et annulation, mais **jamais**
  journaliser le jeton Firebase, un en-tête `Authorization`, l'UID, l'email, le titre, l'ID TMDB ni le
  payload d'un média. Cette instrumentation n'altère ni le résultat, ni l'ordre, ni la source de vérité
  parentale et reste distincte de l'auditeur d'incidents à haute confiance. Dans un navigateur ou le
  preview AI Studio, les événements sont émis avec `console.log` et conservés dans un buffer borné
  `window.__SEENIT_AGE_TRACE__` (dump texte via `window.__SEENIT_AGE_TRACE_DUMP__()`). Le transport
  NDJSON peut également renvoyer au client les seules métriques backend autorisées (file, durée,
  outcome, concurrence et synthèse), sans identifiant média ni donnée d'authentification.

### 5.2.2 Notes TMDB uniques

- **SEENIT-RATING-001** — Les notes publiques affichées par SeenIt proviennent exclusivement de TMDB :
  `vote_average` / `vote_count` du film, de la série ou de l'épisode exact. SeenIt ne normalise et ne
  substitue jamais une note IMDb à une note TMDB.
- Les graphiques de notes d'une série utilisent uniquement les valeurs TMDB disponibles : **Moyenne par
  saison** (`seasons[].vote_average`), moyenne de la carte saison et notes de la fiche épisode
  (`episode.vote_average`). Une note absente est ignorée, jamais estimée. Ils vivent dans la section
  saisons de la fiche série et dans la fiche épisode (`SEENIT-UX-019`), conservent les nombres comme
  information principale et utilisent la couleur seulement comme renfort. Chaque épisode reste atteignable
  par une cible d'au moins 44 × 44 CSS px : sa ligne et sa coche dans la fiche série, sa case dans la
  fiche épisode, en plus de Précédent / Suivant.
- OMDb n'est plus un fournisseur SeenIt : aucune route, clé, requête ou cache OMDb/IMDb ne participe au
  runtime. Un identifiant IMDb peut continuer à transiter comme identifiant technique exact pour les
  résolutions Plex ou TVDB autorisées ; il ne produit jamais une note.

### 5.2.3 Réactions Reddit d'un épisode

- **SEENIT-COMMUNITY-001** — Les réactions Reddit d'un épisode restent verrouillées tant que cet épisode
  n'est pas marqué vu. Une fois déverrouillées, SeenIt ouvre la recherche Reddit standard avec une
  requête naturelle courte de la forme `English title S3 E1`. Le titre d'affichage SeenIt reste localisé
  en `fr-FR`, mais il n'est plus assimilé au titre de recherche communautaire.
- Au moment exact où l'utilisateur ouvre Reddit, SeenIt demande à TMDB le titre `en-US` du média identifié
  par son **TMDB ID exact** et l'utilise lorsqu'il est disponible. Ce choix vise le libellé majoritaire du
  corpus Reddit pour les séries internationales sans modifier les métadonnées persistées. Le terrain
  `Berlin et La Dame à l'hermine` a montré que le seul titre FR pouvait ramener surtout des discussions
  générales alors que Reddit emploie largement `Berlin and the Lady with an Ermine`.
- Si la résolution anglaise échoue ou retourne un titre vide, SeenIt garde le titre visible comme premier
  fallback puis le titre original. Saison et épisode restent deux termes séparés utilisant leurs numéros
  humains **sans padding**. Aucun `AND` / `OR`, `title:`, guillemet/parenthèse de filtrage, nom
  d'épisode ou consigne IA n'est ajouté.
- Si le bloc IA n'est pas proposé ou échoue, les résultats standards restent le fallback permanent.
  SeenIt ne force ni onglet spécialisé, ni langue, ni action **« Demander »** et n'injecte aucune phrase
  de résumé dans `/search/?q=`.
- Aucun client ID/secret Reddit, Data API, scraping, contournement anti-bot ni API IA payante n'est requis.
  La PWA et l'APK ouvrent la même URL HTTPS ; le transport de plateforme existant décide nouvel onglet,
  application Reddit associée ou Custom Tab sans modifier la requête.

### 5.2.4 Réactions Reddit d'un film

- **SEENIT-COMMUNITY-002** — Une fiche Film ouvre Reddit avec la requête média la plus courte possible :
  le titre communautaire anglais seul, par exemple `The Tinder Swindler` ou `Oppenheimer`. Aucun suffixe
  éditorial `official discussion` ou `movie discussion` n'est ajouté. Le terrain v1.4.185 sur
  *The Tinder Swindler* a prouvé qu'imposer le patron r/movies `Official Discussion` pouvait déclencher
  la surface IA tout en l'empêchant de recevoir des publications pourtant pertinentes dans d'autres
  subreddits ou sous d'autres conventions de titre.
- Le titre d'affichage SeenIt reste localisé en `fr-FR`. Au moment exact du clic Reddit, le TMDB ID
  canonique du film résout séparément son titre `en-US` ; aucun titre n'est utilisé comme identité média.
  Si cette résolution échoue ou reste vide, la recherche retombe sur le titre visible puis le titre original.
- SeenIt n'ajoute ni cas spécial par film, ni table de traduction, ni `title:`, guillemet/parenthèse,
  `AND` / `OR`, année inventée, suffixe de type de thread, scraping ou consigne IA. Reddit conserve la
  responsabilité du ranking et de sa synthèse IA ; les résultats standards restent le fallback permanent.

### 5.3 Machine d'états canonique

Le statut, la progression et les intentions secondaires sont des dimensions différentes :

| Dimension | Valeur | Sens autoritatif |
|---|---|---|
| Existence | Non suivi | Absence de document sous `users/{uid}/shows`; ce n'est jamais une valeur de `status`. |
| Statut | `plan_to_watch` | Média suivi sans progression : « À voir » / « À commencer ». |
| Statut | `watching` | Série commencée avec au moins une progression et encore un épisode à voir. La reprise explicite d'une série à revoir peut temporairement porter cet état avant S1E1. |
| Statut | `completed` | Film vu, ou série dont la progression couvre tous les épisodes connus à regarder. |
| Statut | `dropped` | Série abandonnée volontairement ; sa progression est conservée. Ce n'est pas l'état normal d'un film. |
| Progression | `seenEpisodes` | `movie` pour un film vu ; clés `SxE` normalisées sous forme `saison x épisode` pour une série. |
| Preuve | `episodeRecords` | Métadonnées de visionnage, dont `watchedAt`, note/émotion éventuelle et provenance `plexImported`. |
| Présentation | À jour | État calculé d'une série dont tous les épisodes diffusés sont vus ; ce n'est pas un statut stocké. |
| Intention | `isArchived` | Retrait du parcours actif sans effacement de la fiche/progression. Peut être automatique seulement pour une série finie et complète. |
| Intention | `isFavorite` | Favori indépendant de la progression ; l'activation autorise aussi les notifications du média. |
| Intention | `notificationsEnabled` | Choix de rappel du média, partagé par le compte mais délivré à chaque appareil autorisé. |

La règle d'état initial est unique : **tout ajout ou suivi sans progression commence en
`plan_to_watch`**, quel que soit l'écran d'origine ou la source. L'écart de code historique où certains
points d'entrée créent `watching` sans épisode est suivi par
[#93](https://github.com/julfou7/seenit-app/issues/93) et ne modifie pas cette règle.

### 5.4 Transitions Film et Série

#### Films

| État avant | Événement | État après | Effets / garde-fous |
|---|---|---|---|
| Non suivi | Ajouter aux films à voir / Watchlist Plex ajoutée | `plan_to_watch` | Crée la fiche TMDB sans progression. La provenance Watchlist doit être explicite. |
| Non suivi ou `plan_to_watch` | Marquer vu, manuellement ou par preuve Plex | `completed` | Ajoute `movie`, `episodeRecords.movie.watchedAt`; `plexImported=true` seulement si Plex a créé la progression. |
| `completed` | Marquer non vu dans SeenIt | `plan_to_watch` | Retire `movie` et son record ; favori/note/rappel restent indépendants. |
| `completed` | Non-vu Plex exact | `plan_to_watch` ou inchangé | Retire seulement une progression dont `plexImported=true`; une preuve SeenIt/legacy reste vue. |
| `plan_to_watch` | Retirer du suivi | Non suivi | Suppression explicite si aucune autre intention durable ne doit être conservée ; action annulable. |
| Tout état suivi | Archiver/désarchiver, noter, favoriser | Même statut | Ne crée ni ne retire de progression. |

#### Séries

| État avant | Événement | État après | Effets / garde-fous |
|---|---|---|---|
| Non suivie | Suivre / Watchlist Plex ajoutée | `plan_to_watch` | Crée la fiche TMDB, progression vide. |
| `plan_to_watch` | Premier épisode vu | `watching` | Ajoute l'épisode/record, `lastWatchedAt`, recalcule le prochain épisode. |
| `watching` | Épisode ou saison vu(e) | `watching` ou `completed` | Une saison manuelle ne marque que les épisodes déjà diffusés lorsque TMDB les distingue. |
| `completed` | Un épisode repasse non vu | `watching` | Désarchive si nécessaire et désigne le premier épisode restant. |
| `plan_to_watch` ou `watching` | Abandonner | `dropped` | Conserve progression, note, favori et métadonnées. |
| `dropped` | Reprendre | `plan_to_watch` si aucune progression, sinon `watching` | Conserve la progression existante et recalcule l'état actif. |
| `completed` / archivée | Revoir | `watching` | Réinitialise la progression, garde les visionnages faits (`SEENIT-PROFILE-008`), désarchive et positionne le prochain épisode sur S1E1. |
| Série terminée/annulée et complète | Calcul automatique | `completed` + `isArchived=true` | L'archive automatique exige l'état TMDB final et aucune progression restante. |
| Série `completed` / archivée automatiquement | La synchronisation trouve un épisode déjà diffusé et non vu | `watching`, archive automatique levée | Progression conservée ; archive manuelle respectée ; épisode seulement annoncé sans effet (`SEENIT-DATA-008`). |
| Sans progression | Retirer du suivi | Non suivie | Supprime la fiche après confirmation ; une synchronisation externe ne le déduit pas d'une absence ambiguë. |
| Tout état suivi | Archiver/désarchiver, noter, favoriser | Même statut | Ces intentions ne prouvent aucun visionnage. |

Une action répétée qui ne change pas l'état final est idempotente. Les mises à jour optimistes doivent
être annulables ou rechargées depuis Firestore en cas d'échec, sans fusion par titre.

### 5.5 Événements Plex → effets SeenIt

| Événement Plex autoritatif | Effet SeenIt | Full / Delta | Cas sans effet |
|---|---|---|---|
| Watchlist Plex ajoutée, média absent | Crée `plan_to_watch` avec provenance Watchlist | Même état final | Identité non résolue vers TMDB. |
| Watchlist Plex déjà présente | Aucun doublon | Idempotent | Média déjà suivi : ne remplace ni progression ni intention SeenIt. |
| Watchlist Plex retirée | Redevient Non suivi seulement si la provenance prouve que la Watchlist avait seule créé la fiche, sans progression/favori/note/rappel/archive ni autre intention SeenIt | Même état final sur un snapshot Watchlist complet | Provenance absente, identité non résolue ou collecte incomplète/partielle = aucun effet. |
| Film `viewCount>0` / userState vu exact | Film `completed`, record `movie` marqué `plexImported` si créé par Plex | Même état final | Watchlist ou activité Cloud ambiguë seule. |
| Épisode `viewCount>0` exact | Ajoute l'épisode, recalcule `watching`/`completed`, provenance Plex | Même état final | Saison conteneur, épisode sans série parente résolue, identité ambiguë. |
| Film/épisode exact actuellement non vu | Retire uniquement la progression possédée par Plex et recalcule l'état | Full ou recheck Delta exact | 404, timeout, serveur ignoré, disparition seule, progression SeenIt/legacy. |
| Inventaire de bibliothèque | Reconstruit la disponibilité et les locators PMS exacts servant de preuve/couverture | Full ; cache réutilisé ensuite | La présence ne marque jamais vu. |
| Serveur hors ligne | Continue avec les autres serveurs | Full/Delta | Aucun état connu n'est supprimé ; serveur journalisé comme ignoré. |
| Source/cursor incomplet | Conserve le curseur pertinent pour nouvel essai | Full/Delta | Aucune suppression ou non-vu dérivé. |

Full et Delta peuvent collecter différemment mais n'ont pas deux sémantiques métier : avec les mêmes
preuves complètes, ils doivent converger vers la même bibliothèque.

### 5.6 Relations entre médias : ordre de visionnage et franchise / univers

- **SEENIT-RELATION-001** — SeenIt limite volontairement les relations visibles sur une fiche aux
  liens réellement utiles :
  - **Film** : **Ordre de visionnage** depuis TMDB, puis **Franchise / univers** depuis TVDB ;
  - **Série** : **Franchise / univers** depuis TVDB uniquement ;
  - les sections **Films similaires** et **Séries similaires** sont supprimées des fiches. Les
    recommandations contextuelles et la découverte restent dans **Explorer**.
  - révision du 03/11/2026 (`USR-2026-11-03-005`) : la fiche **Film** propose **Similaires, et pourquoi**
    après la saga et la franchise. Un titre n'y figure que s'il porte une raison prouvée par TMDB et
    rapprochée par identifiant : même réalisateur (crédit `Director`), même acteur principal (deux premiers
    du casting) ou même genre principal. Sans raison prouvée, pas de carte ; le film courant, sa collection,
    les titres sans affiche, adultes ou non-films sont écartés. Cette section n'est jamais un repli d'une
    relation TVDB manquante et aucun titre ni année ne sert à rapprocher deux œuvres.

L'identité d'une œuvre est toujours le couple `mediaType + tmdbId`, sérialisé sous la forme
`movie:<tmdbId>` ou `tv:<tmdbId>`. Les espaces d'identifiants Film et Série sont distincts : `movie:42`
et `tv:42` ne sont jamais fusionnés, y compris dans la navigation, les badges, les caches et la
déduplication.

#### Ordre de visionnage des films — TMDB uniquement

L'**Ordre de visionnage** provient exclusivement d'une **collection TMDB explicite** rattachée au
film. TMDB est l'autorité normale et suffisante de cette section.

- L'ordre de la collection TMDB devient l'ordre de la saga affichée.
- Aucune série n'est ajoutée dans cette section.
- Aucun catalogue SeenIt, groupe TVDB, Wikidata ou rapprochement par titre ne complète une collection
  TMDB absente ou incomplète.
- Si TMDB ne fournit aucune collection exploitable, la section est masquée.
- Affichage (saga v3, #871 puis #885) : frise de repères numérotés 1…N (gris plein si vu, contour gris sinon,
  or plein avec halo pour le film affiché), repère, affiche et texte centrés sur le même axe, trait gris clair
  entre deux films vus ; en-tête « X / N vus » (compteur blanc) et barre segmentée (vus en gris clair, film
  affiché en or). L'or est réservé au film affiché : son titre est en or, les autres titres sont clairs (gris
  si vus) ;
  la ligne du film affiché est encadrée d'or avec « TU ES ICI » et garde son statut vu. Un film vu porte le
  tampon VU de l'accueil sur son affiche (annoncé « vu » aux lecteurs d'écran), un film non vu « À voir » ;
  métadonnées « année · durée » quand TMDB fournit la durée. Rendu seul : ni source ni identité ne changent.

#### Franchise / univers — TVDB comme source normale

**TVDB devient la source normale des relations de franchise / univers pour les films comme pour les
séries.** La résolution part toujours de l'identité SeenIt exacte et respecte le chemin suivant :

1. obtenir depuis TMDB les identifiants externes exacts du média, en priorité le TVDB ID lorsqu'il
   existe et l'IMDb ID comme pont technique si nécessaire ;
2. rejoindre TVDB uniquement par cet identifiant externe exact : **aucune recherche du média par titre** ;
3. examiner uniquement les listes déjà rattachées à cette œuvre TVDB : **aucune recherche globale de listes** ;
4. retenir **au maximum une liste officielle** admissible représentant une franchise ou un univers ;
   il n'y a **plus aucune fusion de plusieurs listes** pour élargir artificiellement un groupe ;
5. si plusieurs listes officielles admissibles restent réellement ambiguës, ne rien afficher plutôt
   que choisir arbitrairement ;
6. résoudre chaque membre de la liste vers un `movie:<tmdbId>` ou `tv:<tmdbId>` exact avant affichage.

Le **libellé d'une liste TVDB déjà atteinte depuis l'identité exacte** peut uniquement **qualifier sa
nature** pour l'interface : une franchise s'affiche sous **« Dans la même franchise »**, un univers
explicite sous **« Dans le même univers »**. Le nom de liste ne sert jamais à identifier une œuvre, à
chercher une liste globale ou à rattacher un membre.

Titre, titre original, année, popularité, genres, mots-clés, casting, studio, marque et premier résultat
d'une recherche ne prouvent jamais l'identité ou l'appartenance d'un membre. Une panne ou une ambiguïté
TVDB masque seulement la section relationnelle ; elle ne déclenche aucun fallback par titre.

#### Priorité et déduplication

Pour un film, la priorité est **Ordre de visionnage** puis **Franchise / univers**. La section TVDB est
**dédupliquée** après la collection TMDB par `mediaType + tmdbId` : un média déjà présent dans la saga
n'est pas répété dans la franchise. Pour une série, seule la section TVDB existe.

La fiche courante peut apparaître comme repère dans un vrai groupe, mais toute section qui ne laisse
aucun autre média affichable est masquée. Toute navigation transmet explicitement `mediaType` et
`tmdbId`, et une réponse obsolète d'une fiche précédente ne peut pas remplacer la fiche courante.

#### Sources retirées du chemin normal

Wikidata, Kometa, MDBList, AniList/AniDB et tout pipeline multi-source destiné à construire une
encyclopédie SeenIt des univers ne font plus partie de la stratégie normale des fiches. Le catalogue
relationnel SeenIt historique est **hors du chemin runtime normal**. Un éventuel override futur ne peut
être qu'une exception rare, versionnée, fondée sur des `mediaKey` exactes et tracée dans une issue ; il
ne redevient jamais une stratégie d'enrichissement continu.

Un cas nommé dans un signalement — House of the Dragon, Yellowstone, Breaking Bad, Harry Potter,
Punisher ou MCU — sert uniquement de scénario de TNR. Aucune branche, regex, table par titre ou exception
nominative n'est admise dans le résolveur de production.

#### Performance et résilience

- Le résultat TVDB peut être mis en cache par identifiant de liste/groupe et réutilisé pour ses membres.
- Les requêtes distantes restent bornées, annulables lors de la navigation et compatibles avec le cache
  chaud de `SEENIT-PERF-001`.
- Une relation absente, ambiguë ou indisponible est masquée plutôt que complétée par supposition.

Les TNR de contrat couvrent au minimum : House of the Dragon / Game of Thrones, Breaking Bad,
Yellowstone, Harry Potter avec ordre TMDB puis franchise TVDB sans doublons, MCU, un média indépendant
sans section, la collision `movie:42`/`tv:42`, l'absence de recherche par titre, l'absence de fusion de
plusieurs listes TVDB et la suppression des similaires des fiches.

La décision produit complète et les décisions remplacées sont figées dans
[`docs/decisions/media-relations-2026-09-06.md`](../decisions/media-relations-2026-09-06.md). La migration
du runtime est suivie dans [#130](https://github.com/julfou7/seenit-app/issues/130) ; cette architecture
n'est rouverte que par une nouvelle décision produit explicite.

### 5.6.1 Fiches série, film et épisode — prototype du 24/10/2026

- **SEENIT-UX-019** — Depuis le 09/11 (`USR-2026-11-09-005`, « absence de nav bar sur la fiche épisode »), la
  fiche épisode garde la barre de navigation comme la fiche média, d'où qu'elle soit ouverte (À voir, fiche
  série) ; changer d'onglet la ferme. Les fiches suivent le prototype « SeenIt Prototype » (24/10/2026) dans un seul
  défilement, sans onglets : hero (affiche de fond, titre en or, années · saisons · genres ou année ·
  durée · genres), puis :
  - **Série** : carte de progression (épisodes vus, temps restant, un segment par saison), bouton or
    **Marquer SxxEyy vu** qui marque directement le prochain épisode, une seule tuile diffuseur
    (`SEENIT-PROVIDER-003`) ; chips note TMDB, âge et bande-annonce ; synopsis ; **Moyenne par saison**
    (retour terrain du 18/11, « autant fusionner les deux » : à deux ou trois saisons, la tuile de chaque saison est aussi
    sa pastille, « Saison 1 (2025) » à deux et « S1 (2025) » à trois, l'année seulement si TMDB la donne ; depuis le
    retour suivant (`USR-2026-11-18-004` : « trop de couleurs », « reprendre les segments des cartes », « mieux identifier
    les saisons vues ») : note en blanc et étoile or, évolution en % par rapport à la saison notée précédente, en vert ou
    en rouge, segments d'épisode de l'accueil (vu, prochain, non vu, à venir), et pour une saison vue l'anneau Vu au bout
    des segments (sans « Vue », doublon) ; à partir de quatre saisons, courbe si quatre
    saisons au moins sont notées) ;
    pastilles de saison (sélection, jamais fermeture ; saison finie = anneau Vu de SeenIt, saison choisie
    cerclée d'or sur fond sombre, « Bientôt » en bleu) ; saison sans carte (retour du 18/11, « bloc sur bloc ») : titre
    « Saison N · vus/total », moyenne seulement si la saison n'est pas déjà dans **Moyenne par saison**, petite pastille
    bande-annonce de saison (cible 44 px), puis **Tout marquer vu / non vu** en texte seul (sans icône) en tête de liste,
    au-dessus de la colonne des coches et masqué en mode téléchargement ; plus de barres de notes par épisode) et lignes d'épisode
    (vignette libre de tout
    repère, code « Sxx | Eyy » en or, sorti ou pas, gris vu, puis durée et, à venir, date ; les notes d'épisode se lisent sur la
    fiche épisode ; coche 44 px ; retour v1.4.300 : une note d'épisode portée par moins de 3 votes TMDB ne compte
    pas dans la moyenne ; sans note fiable, la carte dit « notes insuffisantes », et la note du titre en
    haut de fiche suit la même règle (« Notes TMDB insuffisantes ») ; dans l'ordre de visionnage, un titre pas encore sorti
    ou sans date est « À venir », jamais « À voir ») ; **Où regarder** en lignes ; **Personnages** (personnage,
    épisodes, présence, interprète ; six, puis dix par dix) ; univers TVDB ; Reddit.
  - **Film** : **Marquer vu** (annulable), signet **À voir**, bande-annonce ; « Si tu lances maintenant ·
    Fin à HH:MM » tant que le film est sorti, non vu et hors salle ; chips ; synopsis ; Où regarder ;
    saga TMDB en frise (Vu, Tu es ici, À venir) ; franchise ; **Similaires, et pourquoi** ; casting ; Reddit.
  - **Épisode** : code, titre, date de diffusion, durée et bouton **Vu** ; « Si tu lances maintenant »
    pour trois épisodes diffusés et non vus (durées TMDB, aucune durée inventée) ; courbe des notes de la
    saison et cases d'épisode ; résumé masqué tant que l'épisode précédent n'est pas vu, révélable au
    toucher ; **Vu, puis Ex** ; réaction 👎 👍 ❤️ une fois vu (enregistrée dans l'épisode) ; Où regarder ;
    Reddit verrouillé avant visionnage ; Précédent / Suivant, swipe et flèches (`SEENIT-UX-008`).
  Les actions de cycle de vie (partager, synchroniser, abandonner/reprendre, retirer, supprimer) et
  l'entrée existante **Téléchargement** restent dans le menu ⋮. Hors du mode téléchargement
  (`SEENIT-DOWNLOAD-014`, #879), une fiche n'expose aucune commande de téléchargement par ligne ou par
  saison : seulement le bouton ⬇ de la carte de progression d'une série, sous le gate personnel. Dans la
  liste d'une saison, toutes les lignes gardent la même taille et leur photo : un épisode vu a sa photo
  grisée, le tampon VU de l'accueil, son titre barré et sa date de visionnage quand elle est connue ; un
  épisode à venir dit sous son titre quand il sort, sans bouton Vu. Depuis le 18/11/2026 (`USR-2026-11-18-002`,
  « les tailles des épisodes varient, ce n'est pas homogène » ; « la forme arrondie fait bloc sur bloc ») : toutes les
  lignes font exactement deux lignes de texte (titre sur une ligne, infos sur une ligne), à plat, sans fond ni arrondi,
  séparées par un filet. Depuis `USR-2026-11-18-004` (« pas cohérent ») : la ligne d'infos a une seule forme, « code ·
  durée », suivie pour un épisode à venir de sa date de sortie (« S02 | E04 · 50 min · dim. 22 nov. », le jour de la
  semaine s'effaçant sous 380 px), en bleu, sans délai relatif ; le code « Sxx | Eyy » reste en or, sorti ou pas (gris une fois
  vu) ; seule la cloche reste à droite, sans rond (« trop imposant »), au trait de l'anneau Vu et de Télécharger,
  or quand les rappels sont actifs, grise sinon, alignée sur la colonne des coches. Les cibles tactiles restent d'au moins 44 px.
  Retours terrain v1.4.247 (03/11/2026) :
  - le bouton or de la série est **Voir SxxEyy** : il ouvre la fiche du prochain épisode à voir, sans
    le marquer ; on le marque depuis cette fiche ;
  - genres et thèmes forment une rangée de pastilles alignées (32 px) ; depuis le 18/11 (« les thèmes sont déjà en haut
    de la page, inutile de les répéter »), elle n'est plus sous le synopsis : les genres du haut de fiche (▾) l'ouvrent
    sous le hero, avec tous les genres puis les thèmes secondaires, et la referment ;
  - tout est en français : genres traduits par identifiant TMDB (« Reality » → « Téléréalité ») et rôles
    génériques traduits et accordés (« Self » → « Lui-même » / « Elle-même », « (voice) » → « · voix ») ;
  - **Où regarder** dédoublonne les plateformes par nom (« Netflix » et « Netflix Standard with Ads » ne
    font qu'un), sur la fiche comme sur l'épisode ; depuis le 18/11/2026 (`USR-2026-11-18-003`, Dexter: Resurrection :
    « Apple TV n'est pas du tout diffuseur », « Prime ne fait que du on demand »), une chaîne vendue par une boutique
    (« Paramount+ Amazon Channel », « Paramount Plus Apple TV Channel », Roku, YouTube) est le service qu'elle vend :
    elle prend son nom et se range sous lui, le service direct gardant son logo et son identifiant ; la boutique
    (Prime Video, Apple TV+) n'apparaît jamais à ce titre ;
  - **SEENIT-PLEX-013** (#255) — la ligne Plex d'une **série** porte sa couverture : « Sur <serveur> · 1 épisode
    sur 34 » quand le serveur possède moins d'épisodes que TMDB n'en a diffusé (hors spéciaux), « · 34
    épisodes » sinon, rien quand le décompte est inconnu. Le mot « complet » n'est jamais affiché : le décompte
    Plex inclut les spéciaux et ne prouve pas chaque épisode. La couverture vient d'un seul appel PMS
    `/library/metadata/<clé exacte de la série>/allLeaves` sur le serveur où l'identité exacte a été trouvée,
    jamais d'un appel par épisode ; un échec, un timeout ou une liste tronquée laisse la couverture inconnue.
    Sur la fiche **épisode**, Plex n'est proposé que si cet épisode précis figure dans la liste ; liste
    inconnue (ancien cache, lecture échouée) = comportement antérieur, sans conclusion d'absence. La synchro
    Plex reconstruit les entrées sans couverture (une liste conservée pourrait masquer un épisode tout juste
    importé) : l'ouverture d'une fiche relit alors une fois la couverture, jamais depuis une carte. #1207 : de même,
    quand Sonarr a le fichier d'un épisode que la couverture en cache (24 h) dit absent et que cette couverture a
    plus de 2 minutes, la fiche la relit une fois avant de masquer Plex. Tous les
    serveurs sont interrogés en parallèle et un serveur **possédé par le compte** (`owned` de plex.tv) l'emporte
    toujours ; une copie partagée n'est retenue que si aucun serveur possédé ne l'a, et un serveur en échec ne
    masque jamais une copie accessible ailleurs. Sur la fiche épisode, **Lire** ouvre l'épisode précis par son
    `ratingKey` (lu dans le même `allLeaves`) sur ce serveur ; sans clé prouvée, la série s'ouvre comme avant,
    jamais l'URL de la série présentée comme celle de l'épisode. Les films restent binaires ;
  - la fiche média garde la barre de navigation ; seuls les dialogues plein écran la masquent ;
  - une seule fiche acteur dans toute l'app : fiches, Explorer, Moi et À voir ouvrent celle des billets ;
    retour v1.4.295 : comme les fiches média et épisode, elle laisse la barre de navigation au-dessus d'elle
    (couche non bloquante) et changer d'onglet la ferme ; « Vus ensemble » et la filmographie utilisent la carte
    habituelle d'Explorer (titre au jeton or, badge FILM/SÉRIE, état Vu actuel), avec le rôle dessous ;
    les filtres Tout · Films · Séries · Non vus reprennent les pastilles de l'accueil (or quand elles sont actives) ;
    retour v1.4.297 : la couche porte `data-media-layer` (sans lui, la barre est masquée par toute couche de dialogue)
    et seuls les titres de section sont grands, le titre des cartes garde la taille d'Explorer ;
    depuis #958 (`USR-2026-12-01-001`), la filmographie est une frise par année (récent d'abord, dates inconnues
    à la fin, lots de douze) précédée du rail « Incontournables » : six titres sortis au plus, choisis par la place
    du rôle (ordre au casting, épisodes) et la notoriété/note TMDB, marqués d'une étoile or dans la frise ;
    documentaires, talk-shows, téléréalité, actualités et apparitions « Lui-même » sont masqués par défaut
    derrière la pastille « Docs et émissions · N » et ne comptent pas dans « N vus sur M »
    s'ils n'ont pas été vus ; la décision lit les genres et champs TMDB, jamais le titre ; depuis le retour
    v1.4.357 (`USR-2026-12-01-002`), plus rien au-dessus de la frise que l'en-tête (« N vus sur M » sous le nom)
    et « Incontournables » : l'anneau, « À voir avec… », « Vus ensemble » et la section « Bientôt » sont retirés ;
    la frise s'ouvre sur « À venir » (pointillés, J-xx, cloche), le jalon « Aujourd'hui » puis « Au cinéma » (preuve
    TMDB `release_dates` FR via `isMovieAtCinema`, sondée pour les films sortis depuis 18 mois) avant les années ;
  - le squelette de chargement reprend le gabarit des nouvelles fiches (même hero, mêmes cartes).
  Retours terrain v1.4.251 (04/11/2026, #857) :
  - la rangée note TMDB, âge et **Bande-annonce** passe au-dessus du bouton principal, au-dessus de
    **Marquer vu** pour un film et de la carte de progression pour une série. Le film reprend le bouton
    **Bande-annonce** entier de la série, à la place de l'icône ▶ ;
  - un film se **suit** et se **marque vu** en un clic chacun : **Suivre le film** (puis « ✓ Suivi »)
    est un bouton aussi large que **Marquer vu**, et non plus un signet discret ;
  - la carte « Fin à » ne montre plus l'heure courante (« il est HH:MM », auparavant affichée deux fois),
    ni « Fini X min avant minuit ». Seuls restent l'heure de fin, la barre et le repère de minuit, et la
    carte de soirée de l'épisode n'affiche pas non plus l'heure courante ;
  - le bouton **Vu** des lignes d'épisode et celui de la fiche épisode sont le bouton de l'Accueil
    (anneau SeenIt et son animation), sans pictogramme TV. Un épisode à venir ouvre d'abord la
    confirmation, sans animation tant qu'il n'est pas marqué ;
  - un épisode à venir n'est plus à moitié grisé : sa ligne est nette, bordée d'or, avec un libellé
    relatif (« Demain », « Dans 5 jours ») et daté au-delà d'une semaine (« Dans 12 jours · 16 nov. ») ;
  - le squelette de la fiche épisode reprend le gabarit actuel : image, en-tête avec l'anneau Vu, carte
    « Fin à », courbe de saison, résumé, et les mêmes boutons flottants que la page.
  Retours terrain v1.4.252 (04/11/2026, #859) :
  - le film n'a plus qu'**un seul bouton**, suivi des tuiles du diffuseur et de Plex comme la série :
    **Suivre le film**, puis **Marquer vu** (ou « Pas encore sorti ») une fois suivi, puis le **logo Vu
    de SeenIt** (anneau or et coche, suivi de « Vu » ; retour terrain du 07/11, plus de « ✓ Vu · annuler »).
    Toucher ce bouton annule toujours le Vu. Ne plus suivre reste dans le menu ⋮ ;
  - dans les fiches, le bouton **Vu** anime dès le toucher (retiré si l'enregistrement échoue), ne
    s'atténue pas pendant l'attente, et dessine l'anneau puis la coche par des calques animés en
    transform/opacity (compositeur), sans saccade quand la fiche se re-rend. L'Accueil garde son
    animation actuelle.
  - le menu ⋮ d'une fiche est un menu ancré sous son bouton, aligné sur le bord de la fiche (#879) : plus de
    feuille qui monte du bas ; toucher à côté le ferme. Téléchargement y indique le mode et les
    téléchargements en cours, et les actions de cycle de vie sont séparées en bas ;
  - une fiche média garde la barre de navigation quel que soit son point d'entrée (#870). Le dock de
    recherche d'Explorer ne remplace la barre que tant qu'aucune fiche n'est ouverte par-dessus : une fiche
    ouverte depuis les résultats de recherche affiche la barre, qui disparaît de nouveau au retour à la
    recherche.

### 5.7 Réouverture et cache chaud d'une fiche média

Les grandes bibliothèques de l’accueil sont aussi couvertes : Historique classe les visionnages par période en une passe mémorisée, réutilise ses formateurs de date et ne rescane pas toutes les lignes à chaque rendu ou bascule. Les totaux portent sur la période complète, les lignes restent paginées et les mises à jour Vu/non Vu/date invalident les données concernées. Le panneau masqué conserve son état et suspend ses effets ; une bascule à chaud ne relance ni indexation ni hydratation terminée. Le TNR de terrain utilise le composant réel avec plus de6300visionnages et des bascules répétées.

- **SEENIT-PERF-001** — Les métadonnées publiques TMDB déjà résolues utilisent une couche de cache
  commune, bornée et typée. Les détails média sont indexés par `mediaType + tmdbId`; les requêtes
  Discover et Search utilisent une clé normalisée (chemin + paramètres triés). Les requêtes identiques
  en vol partagent une seule Promise, y compris lorsqu'elles viennent de surfaces différentes.
- Le cache chaud mémoire reste prioritaire. Les détails média sont persistés dans IndexedDB pendant
  24 h comme valeur fraîche et restent utilisables jusqu'à 30 jours uniquement en `stale-if-error`.
  Le cache chaud mémoire suit la même fraîcheur de 24 h (#755) : au-delà, le premier rendu garde le
  détail connu pendant qu'une seule révalidation partagée (single-flight) interroge TMDB. En cas de
  panne, ce détail connu (similaires compris) reste servi et une nouvelle tentative n'est permise
  qu'après 5 minutes, sans rafale d'appels ni lecture Firestore. Une fiche restée ouverte au-delà de
  cette échéance se relit d'elle-même, à l'échéance ou au retour au premier plan (heure murale, car la
  veille gèle les minuteurs), et affiche le détail révalidé ; tant que TMDB est en panne, la relecture est
  retentée toutes les 5 minutes au premier plan, jamais en arrière-plan (#851).
  En complément, chaque détail résolu produit un **snapshot de premier rendu** public, typé et compact
  (`detail_render`) qui conserve les champs immédiatement visibles — titre, synopsis, affiche/fond,
  catégories, thèmes, quelques logos/vidéos et les métadonnées structurelles légères. Ce snapshot est
  borné à 80 entrées mémoire, partage les limites globales IndexedDB et reste persistable même lorsque
  le payload TMDB complet dépasse la limite individuelle de 1 Mio. Il conserve également un aperçu
  **strictement borné aux 12 premiers interprètes utiles** (identité, portrait et rôle nécessaires au
  premier rendu) afin que l'onglet Casting et sa première vue ne soient pas ajoutés tardivement. Il ne
  contient jamais le casting massif, les listes d'images complètes, les similaires ni les recommandations.
  Les pages Discover restent fraîches 2 minutes et stale 30 minutes afin d'accélérer retour écran,
  annulation/réapplication de filtres et pages déjà parcourues sans figer durablement popularité ou notes.
  Les saisons déjà ouvertes rejoignent la même couche : fraîcheur 2 heures, repli stale-if-error jusqu'à
  24 heures, persistance bornée et single-flight partagé. Le payload brut TMDB est mis en cache avant
  l'ajustement européen des dates afin que chaque lecture puisse appliquer les métadonnées réseau les plus
  récentes connues pour la série. Les détails d'épisode restent volontairement mémoire-only tant que les
  métriques ne justifient pas leur persistance : TTL 30 minutes et LRU strictement borné à 120 entrées.
  Les recherches restent en mémoire 5 minutes et ne sont pas persistées, car leur clé contient le texte
  saisi par l'utilisateur. Le stockage persistant public est borné à 320 entrées et 32 Mio ; un payload individuel supérieur à
  1 Mio reste uniquement en mémoire. Il ne contient ni UID,
  progression, préférences, token Plex ni autre donnée privée.
- Pour un média suivi, la **progression utilisateur** repart du dernier état déjà persisté dans le store
  UID-scopé (`seenEpisodes`, compteurs d'épisodes et prochain épisode connus). Marquer un épisode ou une
  saison vu/non vu applique uniquement ce delta et ses champs directement dérivables ; cette mutation
  n'invalide pas à elle seule les métadonnées fournisseur et ne déclenche pas un rechargement TMDB de
  toutes les saisons. Les changements de catalogue/diffusion restent rafraîchis par le worker de
  métadonnées lorsqu'une date de diffusion, un refresh manuel, une échéance de fraîcheur ou une réparation
  le justifie. Le détail TMDB frais peut compléter un compteur absent, mais il ne remplace pas au premier
  rendu un total utilisateur déjà connu.
- Le skeleton de page est réservé au premier chargement réellement froid. Le parcours A → B → A, y
  compris après une réouverture récente de l'application, résout d'abord **cache-only** le snapshot
  `detail_render` correspondant avant de monter la fiche. Il n'existe plus de timeout arbitraire qui
  laisse monter une fiche chaude comme froide : la lecture locale ciblée est attendue, ne déclenche aucun
  fournisseur, puis le détail complet se rafraîchit en arrière-plan. Si un ancien cache ne possède pas
  encore de `detail_render`, un détail IndexedDB frais est converti localement et rétro-remplit ce
  snapshot sans réseau. Ainsi une fiche dont le payload complet dépasse 1 Mio conserve malgré tout
  titre, synopsis, catégories et thèmes au premier rendu après restart. En cas d'échec réseau, la dernière
  valeur complète reste affichable (`stale-if-error`).
- L'ouverture d'un **détail d'épisode** suit la même règle de stabilité : un hit du cache mémoire
  épisode est utilisé synchroniquement ; sinon la modal réserve immédiatement la géométrie finale sans
  afficher de titre, visuel ou synopsis inventé pendant la requête. Le remplacement par le détail TMDB
  complet se fait avant peinture via le même composant monté. Le backdrop et la modal entrent ensemble,
  sans frame où seul l'écran inférieur flouté est visible.
- Le passage **épisode → fiche série** dépile d'abord l'état historique de la modal tout en la laissant
  visuellement en place, puis ouvre la fiche série et retire la modal dans la même transition React.
  L'écran À voir/Historique sous-jacent ne doit donc jamais réapparaître entre les deux. La fiche média
  possède une seule animation d'entrée portée par son conteneur ; le contenu interne et le shell froid
  ne rejouent pas une seconde animation.
- Les listes médias visibles d'Explorer, y compris le chemin par défaut **Tout** construit avec
  `trending` et `popular`, passent par la même famille de cache **Discover** (2 min frais / 30 min
  stale). Les catégories Top 100, Pépites et Documentaires réutilisent cette politique via leurs helpers
  de listes. La recherche reste mémoire-only et les personnes ne sont pas persistées côté client.
- L'inventaire des familles TMDB, leur TTL, la baseline avant/après et la justification des caches
  spécialisés sont figés dans
  [l'audit #410 du 19 septembre 2026](../audits/tmdb-cache-architecture-2026-09-19.md).
- Le proxy backend conserve son cache TMDB générique et sa déduplication en vol. Un diagnostic agrégé
  `TMDB_REQUEST_CACHE_SUMMARY` mesure par famille les requêtes servies en mémoire, coalescées ou réellement
  transmises à TMDB, sans journaliser ID média, texte recherché, UID, token ou paramètres utilisateur.
- Le titre **« Où regarder »** est un libellé produit stable : il reste toujours rendu et n'est jamais
  remplacé par un skeleton pendant la résolution. Le chargement de cette zone emploie un seul libellé
  lisible, puis aboutit à un diffuseur, à Plex ou à un état d'indisponibilité explicite.
- Un CTA de diffuseur n'est qualifié d'ouverture directe vers une **fiche média** que si SeenIt transporte
  une identité fournisseur prouvée. Pour **CANAL/myCANAL**, SeenIt ne résout pas publiquement
  `mediaType + tmdbId` vers l'identifiant CANAL propriétaire : il ne fabrique donc aucun lien de recherche
  ni faux deep link média. Le diffuseur reste affiché **« Canal »** et reste ouvrable : dans l'APK Android,
  le tap lance explicitement le package officiel `com.canal.android.canal`; en PWA/Web, il ouvre le site
  CANAL+. Cette ouverture d'application/site est un fallback de service, pas une promesse de fiche exacte.
  Une recherche par titre, une arrivée Live TV ou l'accueil ne sont jamais présentés comme une résolution
  du média, et SeenIt ne scrape pas CANAL pour fabriquer cette correspondance.
- Les diffuseurs TMDB publics sont persistés par `mediaType + tmdbId` dans deux compartiments bornés :
  120 entrées de découverte et 240 entrées réservées aux médias suivis. Explorer ne peut donc jamais
  évincer le diffuseur d'un film de Ma Liste. Une entrée reste fraîche pendant 6 heures et réutilisable
  en `stale-if-error` pendant 7 jours au maximum. Le cache mémoire de session reste prioritaire et aucune
  donnée utilisateur ou secret Plex n'est stocké dans ce cache. Seul le territoire `FR` effectivement
  consommé par SeenIt est persisté ; les autres pays du payload TMDB restent hors du stockage local.
- **SEENIT-PROVIDER-002** — Les diffuseurs des cartes Explorer sont demandés **par écran**, plus par
  carte (#853) :
  - **Requête groupée.** Les cartes devenues visibles ensemble partagent une requête authentifiée
    `/api/media/watch-providers` de 40 titres au plus, regroupée en 24 ms. Le backend lit
    `watch/providers` de TMDB, inclus dans la fiche des séries (8 appels simultanés, quota de 600 titres manquants par compte et par
    minute), ne renvoie que la région FR et met le résultat en cache 6 h. Une erreur fournisseur n'est
    jamais mise en cache : la carte concernée redemande seule, comme avant. Un backend sans cette route
    garde le même repli.
  - **Préchargement effectif.** La liste d'Explorer se déclare racine d'observation, si bien que la
    marge de 200 px précharge réellement les logos avant leur arrivée à l'écran.
  - **Caches.** Le cache local garde 400 titres (région FR seulement) et le cache mémoire 240.
  - **Personnes.** Elles ne déclenchent plus d'appel de diffuseurs.
- **SEENIT-PROVIDER-001** — Les badges suivent l'ordre Mes plateformes réellement disponibles en FR
  (`flatrate`, `free`, `ads`) > Plex personnel disponible > diffuseur public non sélectionné. Achat/location
  restent exclus. Une carte montée réagit aux bascules ON/OFF/ON et à l'hydratation cloud de la session,
  sans Réglages, déco/reco, requête TMDB répétée ou purge du cache hérité. Un réseau de production
  historique n'est pas une preuve de streaming. Une lecture cloud ne remplace pas une modification
  locale faite pendant son attente ; la synchronisation simultanée est dédupliquée par UID.
  Si aucun badge de disponibilité ne s'applique, les cartes de série peuvent indiquer Canal+ comme
  diffuseur d’origine. La fiche TMDB exacte doit associer la chaîne Canal+ et une fiche programme
  officielle Canal+ France. Cette attribution respecte Mes plateformes et reste distincte de l'offre
  de streaming et des actions de lecture.
- **SEENIT-PROVIDER-003** — Un seul diffuseur à côté du bouton principal des fiches série et film
  (retour terrain du 08/11, `USR-2026-11-08-003`) : la plateforme choisie dans Mes plateformes et
  disponible pour ce titre, sinon Plex quand le titre y est ; un diffuseur public non choisi n'y apparaît
  jamais (il reste listé dans **Où regarder**), et sans plateforme choisie ni Plex il n'y a pas de tuile.
- Les caches **diffuseurs** et **classification parentale** restent spécialisés par décision d'architecture,
  et non par dette accidentelle. Le cache diffuseurs conserve deux compartiments de rétention
  (120 découverte + 240 bibliothèque), un payload FR compact et des écritures regroupées hors scroll :
  la couche générique ne possède pas ces priorités métier. La classification parentale conserve son
  contrat de preuve sensible, son batch dédié, son cache local 7 j / stale 30 j et son index backend
  Firestore 7 j limité à 40 identités par lot ; la dupliquer dans IndexedDB ajouterait du stockage et des
  lectures sans supprimer ce chemin spécialisé. Ces deux familles partagent l'identité TMDB et les
  métriques backend, mais gardent leur politique de fraîcheur propre.
- Le snapshot persistant des diffuseurs n'est désérialisé qu'une fois par contexte de stockage. Les
  réponses rapprochées mettent à jour ce snapshot en mémoire puis regroupent sa persistance hors du
  chemin critique du scroll ; une mise en arrière-plan force un unique flush borné. La promotion d'une
  entrée déjà connue vers le compartiment des médias suivis ne renouvelle pas artificiellement son TTL.
- Dans toutes les cartes et grilles passives, les requêtes diffuseurs identiques en vol sont dédupliquées,
  leur concurrence globale est bornée à quatre et l'enrichissement d'une carte proche du viewport attend
  une période sans scroll puis une période idle lorsque la plateforme le permet. La vérification Plex
  passive reste strictement cache-only. Une carte qui dispose déjà d'un diffuseur métier ne lance pas
  d'enrichissement diffuseur supplémentaire. Les détails décoratifs d'un film sont lus depuis le cache
  lorsqu'il existe ; dans une vue exhaustive qui doit les compléter, la lecture distante attend la même
  période calme et reste bornée à deux requêtes simultanées.
- Un résultat TMDB public frais, y compris l'absence explicite de diffuseur, termine la résolution passive.
  Lorsqu'une carte est recyclée ou remontée, son diffuseur public ou sa disponibilité Plex déjà en cache UID
  est restitué synchroniquement, sans Promise intermédiaire, sans nouveau skeleton et sans transition d'état
  identique. Seul un snapshot TMDB absent ou périmé peut replanifier l'enrichissement diffuseur.
- Dans « Ma Liste », un échec d'enrichissement décoratif d'un film est mémorisé cinq minutes au niveau de la
  session, dans un registre borné à 240 entrées. Le recyclage d'une carte ne duplique ni une requête en vol ni
  cet échec récent ; un succès ou l'expiration de la temporisation autorise une nouvelle résolution.
- Les cartes déjà chargées conservent une clé stable et ne sont pas rerendues pour un simple changement
  d'UI parent sans rapport. Explorer matérialise trente cartes au premier rendu puis uniquement les lignes
  visibles avec trois lignes de débord de chaque côté ; des espaceurs conservent la hauteur et la position
  exactes du scroll infini sans garder tout son DOM, ses images décodées et ses Effects.
- La page unique de Moi reste montée (Effects suspendus) pendant une sous-page, Réglages ou un autre onglet ;
  Mes chiffres, Mon année et Séries laissées en route sont chargées à la demande, et les statistiques
  avancées et leurs enrichissements TMDB ne démarrent qu'à la première ouverture de Mes chiffres.
- Les statistiques avancées du Profil conservent une baseline locale versionnée et cloisonnée par UID,
  composée du résultat affichable, des compteurs agrégés et des contributions TMDB indexées par
  `mediaType + tmdbId`. Après redémarrage, cette baseline est restituée immédiatement puis réconciliée
  silencieusement : un ajout ou retrait de média vu applique uniquement sa contribution, une progression
  modifie uniquement ses compteurs et une métadonnée expirée ne recharge que l'entrée concernée. Un
  recalcul complet est réservé à l'absence de baseline, à une migration de version ou à une corruption ;
  il reste réparable et doit produire le même résultat que l'enchaînement des deltas. Ce cache dérivé ne
  devient jamais une source métier et n'ajoute aucune écriture Firestore.
- Le résultat complet immédiatement affichable reste un document compact dans `localStorage`. Le snapshot
  de travail plus volumineux (médias, agrégats et contributions) réside dans IndexedDB : une limite de quota
  `localStorage`, une interruption de lot ou un échec TMDB ne peuvent donc jamais remplacer la dernière
  baseline d'affichage complète par un classement partiel. La baseline historique v1 est migrée puis retirée.
- Ma liste monte au plus dix cartes par étagère ; la grille complète d'une section monte au plus douze
  cartes à son ouverture puis douze de plus par « Charger plus ». À Regarder conserve ses rails fenêtrés : au moins huit cartes,
  complétées seulement par les cartes visibles et trois cartes de débord de chaque côté, les cartes sorties
  de la fenêtre étant remplacées par des espaceurs qui préservent la largeur, l'inertie et la position du rail. Les objets de
  carte issus d'un média inchangé restent référentiellement stables, y compris après une synchronisation
  distante, afin qu'une mise à jour isolée de la bibliothèque ne rerende pas toutes les sections.
- Les réponses asynchrones sont rattachées à la clé typée demandée. Une réponse de `movie:42` ne peut
  ni renseigner `tv:42`, ni remplacer une autre fiche ouverte entre-temps.
- Les détails et requêtes identiques en vol sont dédupliqués. Les caches mémoire sont bornés afin de
  ne pas dégrader une longue session APK/PWA.
- Le backdrop et le poster visibles au-dessus de la ligne de flottaison sont prioritaires ; les
  carrousels hors écran restent paresseux. Une carte passive n'appelle pas les détails d'un épisode pour
  remplacer après coup une image déjà peinte : elle utilise le still déjà persisté, sinon le backdrop ou le
  poster stable. Les URLs restent stables lors d'une réouverture afin que le cache HTTP/WebView puisse être
  réutilisé.
- Budget du chemin chaud : contenu principal et relations déjà connus disponibles en moins de 150 ms,
  sans nouvel appel fournisseur. Le chargement froid reste progressif et ne bloque pas les actions
  essentielles.

Les TNR couvrent la réouverture A → B → A, la collision `movie:42`/`tv:42`, la déduplication des
requêtes en vol, le cache chaud des relations, la conservation du contenu après une panne réseau, le
fenêtrage borné des rails/grilles et l'absence de remplacement asynchrone de l'image d'une carte passive.
Le suivi est assuré dans [#146](https://github.com/julfou7/seenit-app/issues/146) pour les fiches et
[#229](https://github.com/julfou7/seenit-app/issues/229) pour les cartes/Explorer, en lien avec #130
pour le cache des sagas et univers.

## 6. Synchronisation Plex

- **SEENIT-PLEX-001** — Les événements Plex sont normalisés et résolus sans utiliser leur titre
  comme identité. Une absence d'identifiant vérifiable reste non résolue.
- **SEENIT-PLEX-002** — Un serveur Plex hors ligne ou en timeout est ignoré pour le scan courant ;
  les autres serveurs continuent et leur résultat est importé. Les serveurs ignorés restent visibles
  dans les logs techniques, mais le bilan utilisateur de fin n'affiche que le nombre de serveurs
  effectivement scannés ainsi que le nombre de vus et de non vus appliqués, sans exposer URL ou jeton.
  Le panneau de synchro et Réglages > Plex peuvent montrer une ligne par serveur (nom, état court),
  jamais d'URL ni de jeton (`SEENIT-PLEX-012`).
  Une panne DNS entre l'APK et le backend SeenIt n'est pas confondue avec un serveur Plex hors ligne :
  la synchro rapide, la synchro complète et la disponibilité essaient les origines SeenIt approuvées
  selon `SEENIT-PLATFORM-001`, en conservant strictement la même requête authentifiée. Les affichages
  passifs, notamment les cartes et grilles, consomment le cache de disponibilité et ne déclenchent pas
  d'inventaire réseau par média. Un contrôle actif peut contacter le backend avec un budget borné de
  20 secondes et au plus deux vérifications Availability réseau simultanées. L'action explicite
  **« Actualiser Plex »** d'une fiche force la vérification du média courant et une nouvelle découverte
  des ressources/serveurs Plex, en contournant une fois le cache serveur normal de 5 minutes ; si cette
  redécouverte forcée échoue, la dernière liste de serveurs connue reste le fallback. Un timeout, une
  panne réseau, un `401` ou un `5xx` conserve l'état connu et ne devient jamais `available:false` ; seul un
  `2xx` explicite contenant `available:false` autorise l'alimentation du cache négatif.
  Pour la synchronisation, un statut HTTP est contrôlé avant tout décodage JSON, en natif comme en Web.
  Une réponse 429 texte ne provoque ni exception de parsing ni tentative immédiate sur une autre
  origine/transport. Retry-After (secondes ou date HTTP) est respecté ; sans délai valide, pause de
  60 secondes. Le délai est local et cloisonné par UID, survit au remontage/redémarrage et n’est pas
  contourné par ignoreCooldown. Un refus ne modifie ni progression, ni cache, ni curseur de réussite.
  À la reprise, les événements focus/visibilité/activité native sont regroupés ; Plex est différé
  de 2 secondes, les détails de 5 secondes, puis les throttles habituels restent applicables.
  Le retour en arrière-plan, la déconnexion et le démontage annulent les travaux différés ;
  aucun polling du worker Plex en arrière-plan WebView. Les tâches natives dédiées restent séparées.
  Une collecte déjà en vol suit aussi appStateChange et la visibilité : WebView interrompue puis reprise au premier plan, réponse native consommée au retour. Les AbortError restants ne sont jamais exposés bruts.
- **SEENIT-PLEX-003** — Le curseur n'est validé qu'après collecte suffisamment complète,
  résolution sans échec transitoire et écritures Firestore réussies.
- **SEENIT-PLEX-004** — Jeton Plex, curseur et caches de résolution/disponibilité sont cloisonnés
  par UID. Le jeton passe uniquement dans `X-Plex-Token`. Le cache de résolution partagé dans
  `settings/plex` est plafonné à 400 entrées et chaque écriture le remplace entièrement, sans fusion
  clé par clé qui laisserait le document grossir vers la limite d'un document Firestore (#1171).
  Le document cloud `settings/plex` fait foi : sans jeton cloud (déconnexion depuis un autre
  appareil), la synchro efface le jeton local et s'arrête ; un jeton local n'est jamais recopié vers le cloud.
  Une synchro déjà lancée écoute `settings/plex` : si le jeton cloud disparaît ou change, ou si le jeton
  local est effacé, elle s'arrête au prochain point de contrôle (collecte comprise) sans rien écrire de plus
  ni valider le curseur (#1145). La requête de collecte web en cours est fermée, ce qui arrête la collecte
  serveur. Une requête native déjà partie ne peut pas être fermée : l'APK demande alors au serveur d'arrêter la
  collecte de ce `syncId` (`POST /api/plex/history/cancel`, même compte SeenIt, sans jeton Plex) et ignore son
  résultat (#1158). Un arrêt reçu avant le départ de la collecte est gardé deux minutes et l'arrête dès son départ ;
  une collecte en échec, arrêtée ou abandonnée ne lance plus le complément delta (second passage sur les serveurs).
  Best effort : avec deux instances Cloud Run, une demande reçue par l'autre instance ne coupe rien.
  La résolution d'identité des titres (film, série, saison, épisode) s'arrête aussi : plus aucun appel
  Plex portant le jeton après la révocation, et l'appel en cours est coupé sans être retenté (#1159).
  Sans jeton Plex, l'accueil n'affiche plus l'icône de synchro Plex (ni le dernier bilan mémorisé) ;
  elle se met à jour à la déconnexion, y compris depuis un autre onglet.
- **SEENIT-PLEX-005** — Un média Plex ne devient vu qu'avec une preuve de visionnage autoritative.
  Une activité `cloud` qui porte exactement la même identité technique qu'un film de la watchlist
  reste ambiguë. L'appartenance au **Watch History du compte Plex est elle aussi historique et ne
  représente jamais, à elle seule, l'état courant** : en full scan, chaque entrée `account-history`
  est confrontée au `userState` provider de la même identité Plex. Décision du propriétaire du 12/11/2026
  (#954) : un événement du Watch History prouve un visionnage, y compris d'un média supprimé du serveur
  après lecture ; il est importé comme vu sauf si le provider renvoie un état courant **explicitement non
  vu**, qui alimente la réconciliation non vue. La requête demande la date de chaque visionnage (`date`,
  repli sans date si le schéma la refuse) ; seule une date de lecture Plex (`viewedAt`, `lastViewedAt`,
  `date`) est une date prouvée (`viewedAtKnown`), jamais `createdAt`, `addedAt` ou l'instant de synchro. Un
  film ou épisode déjà vu dans SeenIt sans date prouvée (import TV Time, film importé sans enregistrement,
  heure inconnue) reçoit la date prouvée de sa lecture Plex, `source: 'plex'`, sans `plexImported` ; un Vu
  marqué dans SeenIt n'est jamais redaté ; un Vu Plex resté sans heure connue l'est. Le panneau affiche le nombre de
  visionnages de l'historique du compte et de Vu datés par Plex. Retour v1.4.296 : en full, l'historique
  `/status/sessions/history/all` des serveurs **dont l'utilisateur est titulaire** est lu en complément de l'historique
  du compte (il garde les médias supprimés après lecture, avec leur heure) ; son échec ne fait pas échouer le serveur.
  Sur un serveur dont il est titulaire, seules les lectures du compte local 1 (le titulaire) sont retenues, en full
  comme en delta : les lectures des amis qui partagent le serveur ne deviennent jamais des Vu.
  Retour v1.4.307 (13/11, remplace le libellé « N vus · M en bibliothèque » de la v1.4.297) : le panneau ne compare plus des
  sources incomparables. Chaque serveur et l'historique du compte disent seulement leur état (« ok », pourcentage pendant la
  lecture, « hors ligne », « inaccessible ») ; l'historique du compte signale « sans heure » quand Plex ne donne pas la date.
  Un seul résultat suit, celui de la bibliothèque SeenIt : « N changements · N Vus datés · N erreurs », en rouge s'il y a
  une erreur. Les erreurs comptent les médias non résolus, et au moins une quand la synchro a échoué ou est restée
  incomplète (écriture refusée, serveur manquant) ; une pause n'est pas une erreur (revue Codex #985). Les compteurs de lecture, de bibliothèque et de non vus restent dans le journal de diagnostic ; la complète demande d'abord la taille de chaque section (page vide) pour que le % d'un
  serveur ne redescende pas en découvrant une section.
  Retour v1.4.298 (journal terrain) : quand la requête Watch History ne fournit pas la date, la complète lit le fil
  « Activité » du compte (`activityFeed`, visionnages `ActivityWatchHistory` et leur `date`) et date chaque entrée du
  Watch History par **GUID global exact**, jamais par titre ; la raison d'un historique sans heure est écrite dans le
  journal de diagnostic. Une ligne d'historique serveur sans aucun identifiant (média supprimé) reste non résolue.
  Retour v1.4.300 (journal terrain : « 75 daté(s) » mais « 0 Vu daté(s) ») : un événement du Watch History n'est retiré
  comme doublon que si son GUID exact est **vu** dans une bibliothèque actuelle (la bibliothèque porte alors sa propre date).
  Présent mais non vu dans une bibliothèque — le serveur d'un ami, l'état de lecture n'étant pas synchronisé entre
  serveurs —, l'événement reste la seule date de la lecture faite ailleurs : il est gardé en **datation seule**
  (`datingOnly`) et ne fait que dater un Vu déjà connu dans SeenIt ; il n'en crée jamais, pour qu'un état non vu de cette
  bibliothèque ne le retire pas aussitôt. Le journal donne le nombre de ces événements.
  Retour v1.4.301 : un Vu Plex d'une ancienne synchro, sans `watchedTimeKnown: true` (heure non prouvée, souvent l'instant de
  l'import), reçoit lui aussi la date prouvée de sa lecture ; une fois daté, il ne bouge plus. Chaque Vu créé par Plex
  enregistre si son heure est prouvée. Le bilan liste les Vus déjà connus restés sans date, avec la raison (sans date Plex
  prouvée, Vu SeenIt, heure déjà prouvée et son origine).
  Retour v1.4.302 (journal terrain : « 75 déjà daté (origine inconnue) ») : seule une heure prouvée (`watchedTimeKnown: true`)
  protège un Vu. Un ancien Vu sans étiquette ni heure prouvée reçoit la date prouvée de sa lecture Plex ; un import TV Time
  l'est toujours ; un Vu marqué dans SeenIt jamais. Une ligne d'historique serveur sans identifiant (média supprimé, par
  exemple Coco sur PC-JULIAN) reste impossible à dater sans titre.
  Retour v1.4.304 (relevé du 13/11 : `watchHistory` ne renvoie que 80 visionnages depuis 01/2023 alors que le fil
  « Activité » en date 2025 depuis 05/2018, dont Coco le 15/07/2018) : en full, le fil `activityFeed` est **toujours** lu en
  entier (pas seulement quand `watchHistory` n'a pas de date), sans plafond silencieux de pages. Chaque GUID du fil absent du
  Watch History devient une entrée de **datation seule**, gardée uniquement si ce GUID exact est présent **et non vu** dans une
  bibliothèque actuelle (vu, la bibliothèque porte sa date ; absent, l'entrée est écartée) ; elle n'alimente jamais l'état
  courant vu/non vu. Pour un même GUID, la lecture la plus récente du fil est retenue. Une entrée de datation seule n'est pas
  écartée par un état courant du compte explicitement non vu : elle ne crée ni ne retire aucun Vu, elle date seulement un Vu
  déjà connu. La date d'un événement de l'historique du compte prime sur le `lastViewedAt` du provider Plex, qui peut être
  l'instant d'un marquage (Coco : `lastViewedAt` du 04/09/2026 avec `viewCount: 0`, lecture réelle du 15/07/2018).
  Retour v1.4.305 (synchro terrain du 13/11 : 757 épisodes du fil « Série inconnue », synchro incomplète) : une entrée du
  seul fil Activité reprend l'identité exacte (GUID, identifiants externes, saison/épisode, TMDB de la série) de l'élément
  de bibliothèque de même GUID, sans appel provider ni date ou état de lecture de bibliothèque ; sans identité, elle est
  écartée. Une datation seule non résolue, ou dont le TMDB ne correspond à aucun Vu SeenIt, est ignorée : elle n'est
  jamais une identité à retenter et ne rend pas la synchro incomplète. Le bilan en donne le nombre Aucune résolution TMDB n'est lancée pour une datation seule dont le TMDB
  ne correspond à aucun Vu SeenIt, préchauffage compris (#977).
  Retour v1.4.306 (27 non résolus de l'historique PC-JULIAN, dont Harry Potter 7.2 le 03/12/2024 21:32:05) : une ligne
  d'historique serveur d'un média supprimé ne garde que type, titre et date. Elle reprend le GUID de l'événement du fil
  Activité du compte de **même type** et de **même horodatage à 1 s près**, seulement si un seul GUID correspond : c'est la
  même lecture vue par deux sources, jamais un rapprochement par titre ou année. Le provider en donne ensuite les
  identifiants externes et S/E ; la date et l'état de lecture restent ceux de la ligne d'historique (le `lastViewedAt` du
  provider est ignoré). 24 lignes sur 27 sont ainsi identifiées.
  Retour v1.4.307 (décision du propriétaire du 13/11 : « une erreur doit signaler un vrai souci ») : une ligne
  d'historique serveur restée sans aucune identité (ni GUID, clé, ratingKey, vignette ni clé parente) ne peut jamais être
  résolue sans titre. Elle est écartée avant la résolution et comptée (`pmsHistoryWithoutIdentity`), en full comme en
  delta ; elle n'est jamais un « non résolu » et ne rend pas la synchro incomplète. Elle n'est jamais rapprochée par titre.
  Retour v1.4.306 (revue Codex #978) : la réparation de l'index vu d'un titre que SeenIt tient pour vu (statut terminé)
  n'invente jamais de date de visionnage : une date de document (`updatedAt`, `createdAt`, instant de synchro) ferait
  compter un visionnage fictif dans les chiffres par période. Sans date Plex prouvée, elle n'ajoute que la clé ; avec une
  date prouvée, l'enregistrement Plex daté est posé. La cause de ces Vus sans enregistrement, l'import TV Time qui ne
  posait qu'un statut terminé sur un film existant, est corrigée (`SEENIT-PROFILE-007`).
  L'historique PMS récent et les états `viewCount` explicites restent des preuves selon leur contrat.
  En delta, SeenIt complète l'historique récent par un snapshot léger des éléments **actuellement vus**
  des bibliothèques PMS : ces entrées `library-watched` sont retenues avec un `viewCount > 0` explicite
  même si leur dernière date de visionnage est antérieure au curseur. Le backend conserve par UID un
  miroir compact de **tous** les localisateurs PMS vus techniquement observés (`serverId`, `ratingKey`,
  type média et, pour un épisode, saison/épisode), même si le TMDB n'est pas immédiatement disponible.
  Les identifiants techniques forts TMDB/IMDb/TVDB/Plex disponibles sont conservés comme indices de
  désambiguïsation, jamais le titre ou l'année. Un full dont l’inventaire des bibliothèques est complet
  alimente lui aussi ce miroir afin que le premier delta suivant dispose déjà d’une baseline.
  La résolution TMDB est obligatoire uniquement avant de produire un état SeenIt `watched=false` : un
  candidat peut récupérer son TMDB depuis l'identité exacte courante, depuis le cache de résolution
  Plex du même UID alimenté par un import vu réussi, ou depuis une métadonnée provider technique exacte.
  Un localisateur sans TMDB n'est donc jamais supprimé de la baseline au seul motif qu'il n'était pas
  résolu au moment où il était vu. La complétude destructive du snapshot delta repose sur le succès des
  requêtes watched et la présence d’un `ratingKey` PMS exact pour chaque objet retourné, pas sur la
  résolution TMDB immédiate de tous les objets vus. Lorsqu’un localisateur précédemment vu disparaît du
  snapshot d’un serveur effectivement scanné, cette absence n’est qu’un candidat : SeenIt recontrôle
  directement la métadonnée PMS exacte du même `ratingKey`. Si l’objet exact existe encore,
  `viewCount > 0` confirme vu ; `viewCount=0` **ou l’absence de `viewCount`**, s’il n’existe aucun compteur
  positif, confirme l'état non vu selon la même sémantique que l’inventaire full et produit
  `watched=false`. Un 404, un timeout, un serveur ignoré, un `ratingKey` différent ou une absence seule du
  snapshot ne provoque aucun état non vu. En présence d'une autre copie encore vue, les identifiants
  techniques forts puis le TMDB servent à vérifier si elle représente le même média ; une ambiguïté qui
  concerne réellement ce candidat conserve l'état vu, mais un média non résolu sans relation technique
  démontrable ne désactive jamais globalement tous les candidats du serveur. Le rapprochement ne se fait
  jamais par titre ou année.
- **SEENIT-PLEX-006** — Une synchronisation Plex, **full ou delta**, réconcilie l’état vu et non vu
  **sans donner à Plex l’autorité sur les progressions créées hors Plex**. Un `viewCount > 0` peut ajouter
  une progression et celle-ci est alors marquée par une provenance technique Plex explicite. Un état
  PMS non vu autoritatif, confirmé sur la métadonnée technique exacte (`viewCount=0` ou compteur omis
  lorsque Plex encode ainsi zéro), ne retire que ce même film/épisode si sa progression SeenIt courante
  porte encore `plexImported=true`. Depuis le 20/12/2026 (#1175, audit AUD-FS-13), l'état observé n'est plus
  recopié dans un miroir `plexWatchState` : il ne contenait que des `false`, n'était lu par rien et faisait
  réécrire la fiche à chaque première observation ; une observation non vue sans retrait n'écrit plus rien, et
  l'ancien miroir disparaît à la prochaine écriture complète de la fiche par Plex. Un visionnage manuel SeenIt, importé depuis une autre source ou
  legacy sans provenance certaine reste vu, même si Plex l’observe non vu ou l’avait également observé vu
  auparavant. Une simple absence dans l’historique incrémental ou dans le snapshot des vus ne vaut jamais
  état non vu. En présence de plusieurs copies du même média, une copie vue gagne sur une copie non vue.
  Les clients antérieurs au protocole de provenance sûre ne reçoivent pas d’états
  `watched=false`. L’écriture Firestore applique uniquement les mutations Plex réellement possédées afin
  de ne jamais écraser une action SeenIt ou tierce.
- **SEENIT-PLEX-007** — Le mode DELTA expose dans les journaux techniques visibles un diagnostic
  borné et non sensible permettant d'expliquer un non-vu non appliqué : taille de la baseline précédente
  et du snapshot courant, complétude des serveurs, nombre d'identités non résolues, candidats disparus,
  blocages, rechecks exacts et états `watched=false` produits. Le snapshot courant détaille les
  `ratingKey` et identifiants techniques utiles au diagnostic afin de comparer deux passages successifs.
  Les URL Plex, jetons, en-têtes d'authentification et UID complets ne sont jamais inclus ; les identifiants
  de serveur sont abrégés. Ce diagnostic n'altère aucune décision de synchronisation et ne crée aucun
  rapprochement par titre ou année.
- **SEENIT-PLEX-008** — L’association d’un compte Plex repose sur une tentative immuable : la création
  du PIN, l’URL d’autorisation et chaque vérification réutilisent exactement le même `clientIdentifier`,
  le produit `SeenIt`, la version SeenIt, la plateforme, le `pinId`, le `code` et l'expiration. Aucun écran
  ne reconstruit une identité différente. Une seule vérification séquentielle peut être active ; elle
  s’arrête au succès, à l’annulation, au changement de Firebase UID, à l'expiration ou à une erreur
  permanente. Un `429` applique un backoff borné et un échec terminal réactive explicitement l’action
  « Réessayer ». Un `authToken` n’est persisté pour le même UID et la première synchronisation complète
  n’est déclenchée qu'après validation du jeton via `GET https://plex.tv/api/v2/user` avec cette même
  identité. Le code PIN, le jeton, l’URL d’autorisation complète et le `clientIdentifier` complet ne sont
  jamais journalisés. La PWA et l'APK partagent ce contrat ; l'APK ouvre l'autorisation dans le navigateur
  externe puis reprend la même tentative sans créer un second poller. Le flux PIN historique reste le
  contrat courant tant qu’il est accepté ; toute migration JWK/JWT constitue une évolution explicite
  distincte.
- **SEENIT-PLEX-009** — Chaque suivi créé parce qu’un média absent de SeenIt appartient à la Watchlist
  Plex porte une provenance persistante `plex-watchlist` liée à son identité exacte
  `movie:<tmdbId>` ou `tv:<tmdbId>`. Un snapshot complet et autoritatif de la Watchlist, reçu en full
  comme en delta, supprime le document uniquement si cette identité en est absente et si le document
  courant est encore un simple `plan_to_watch`, sans progression, favori, note, rappel, archive ni autre
  intention SeenIt. Un suivi déjà présent ou créé manuellement ne reçoit jamais cette provenance par
  rétro-déduction. Une réponse partielle (notamment un endpoint de repli non exhaustif), une panne, un
  timeout, une identité Watchlist non résolue ou l’absence du signal explicite de complétude interdit
  toute suppression. La décision est relue dans une transaction Firestore afin qu’une action SeenIt
  concurrente gagne toujours. Aucun titre ou année ne participe à l’identité ou à la suppression.
- **SEENIT-PLEX-010** — La synchronisation Plex partage le fil de l'interface : ses boucles (historique,
  watchlist, disponibilités, états de bibliothèque, pauses) cèdent le fil dès qu'une tranche dépasse
  6 ms (`scheduler.yield`, sinon une tâche), afin qu'aucune frame à 120 Hz ne soit bloquée au démarrage
  comme au retour dans l'app. Ce découpage ne change ni l'ordre ni le résultat de la réconciliation.
- **SEENIT-PLEX-011** — Une synchro delta ne lit que ce qui a changé depuis le dernier curseur validé.
  La Watchlist, relue en entier pour détecter ajouts et retraits, est réduite à une empreinte (identités
  Plex fortes triées) enregistrée dans l'état Plex cloud uniquement avec un curseur validé. Si une delta
  ne rapporte ni visionnage, ni état de bibliothèque, que sa collecte et sa Watchlist sont complètes, que
  l'empreinte est identique et que chaque titre de la Watchlist correspond déjà à une fiche, elle avance
  le curseur et s'arrête sans relire Firestore ni retraiter la bibliothèque. Au moindre écart (première
  delta, ajout, retrait, titre sans fiche ou non résolu), le traitement complet s'applique inchangé.
  « Correspond déjà à une fiche » se vérifie sur la bibliothèque confirmée par le serveur Firestore : le
  dernier instantané du listener temps réel doit venir du serveur, sans écriture locale en attente ni
  instantané plus récent en cours d'application. Tant que la bibliothèque n'est connue que par le cache
  local (au démarrage, ou après une suppression sur un autre appareil pas encore reçue), le traitement
  complet relit Firestore (#843).
  Côté backend, la Watchlist, l'activité cloud et la découverte des serveurs partent ensemble ; leurs
  résultats sont fusionnés dans l'ordre d'origine.
- **SEENIT-PLEX-012** — Une synchro Plex est bornée, unique et observable :
  - **Synchro automatique toutes les 6 h au plus** (décision du propriétaire du 13/11, remplace le seuil de 30 min) :
    à l'ouverture, au retour sur l'app ou au minuteur, la synchro rapide automatique ne part que si la dernière synchro
    réussie date de plus de 6 h, et un essai automatique sans succès attend 1 h (le délai de reprise du backend prime).
    Les boutons « Synchro rapide » et « Complète » restent immédiats. Retour du 14/11 : ces délais sont mémorisés par
    compte (`autoSyncThrottle`) et non plus seulement pour la session, sinon chaque lancement relançait Plex ; un essai
    automatique incomplet n'affiche aucun toast (seule une synchro lancée à la main l'annonce) ; une synchro incomplète
    parce que des serveurs sont injoignables (PC éteint) n'est **pas une erreur** : phase `incomplete`, « 0 erreur »,
    pastille ambre et serveurs injoignables en ambre, la collecte étant retentée plus tard avec son curseur conservé.
  - **Une seule collecte par demande.** L'app ne relance jamais automatiquement une collecte expirée
    (seules une panne DNS ou une connexion refusée essaient l'origine ou le transport suivant). Si l'app
    se déconnecte, le backend arrête la collecte en cours. La collecte complète dispose de 12 min côté
    app ; le backend s'arrête de lui-même à 10 min et renvoie alors un résultat **incomplet** : le
    curseur n'avance pas et le cache des disponibilités n'est pas remplacé (`SEENIT-PLEX-003`). C'est aussi
    le cas quand le délai expire pendant l'enrichissement des entrées, qui ne serait alors que partiel
    (#847). En PWA, une collecte complète continue quand l'onglet passe en arrière-plan.
  - **En parallèle, dans l'ordre d'origine.** Jusqu'à trois serveurs, et dans chacun jusqu'à trois
    bibliothèques, sont lus en même temps ; leurs résultats sont fusionnés dans l'ordre des serveurs et
    des bibliothèques, si bien que le résultat est identique à une lecture séquentielle. L'historique du
    compte Plex est lu en même temps que la Watchlist et l'activité cloud. Les connexions locales,
    `*.plex.direct` comprises, sont écartées quand une connexion distante existe, et les relais passent
    en dernier. L'inventaire complet est lu par pages de 300.
  - **Sans attente inutile** (#1220). Toutes les connexions d'un serveur sont sondées ensemble avant de lui demander
    quoi que ce soit : un serveur éteint coûte un seul délai, réduit à 1,2 s quand plex.tv l'annonce déjà absent (il est
    vérifié quand même). Les pages d'une bibliothèque au total connu, comme la liste des séries et celle des épisodes,
    sont lues en parallèle, avec au plus six appels simultanés par serveur, et rendues dans l'ordre ; une page en échec
    rend la bibliothèque incomplète. Les champs que SeenIt n'utilise pas (résumés, acteurs, fichiers) ne sont pas
    demandés. En rapide, l'état vu courant des bibliothèques est lu pendant la collecte et enregistré seulement après
    une collecte réussie, et une ligne d'historique antérieure au curseur n'est plus enrichie. L'inventaire de
    disponibilité reste relu à **chaque** synchro complète.
  - **Un vrai pourcentage.** Le backend publie l'avancement de la collecte dans
    `users/{uid}/settings/plexSyncProgress` (identifiant de synchro, état et éléments lus/attendus par
    serveur), au plus toutes les 1,5 s et seulement au-delà de 2 s de collecte. L'app combine cette
    collecte (70 %) et ses propres étapes (30 %) en un pourcentage qui ne recule jamais, en delta comme
    en complète. Une collecte sans total connu n'affiche pas de faux pourcentage. En complète, quand
    l'historique PMS d'un serveur remplace l'historique du compte, son total (borné aux pages lues) entre
    au dénominateur avec l'inventaire, pour ne pas atteindre le plafond en cours de lecture (#848).
  - **Affichage compact.** Le panneau de synchro tient en un écran : titre et pourcentage, une ligne
    d'état, la barre, puis **une ligne par serveur** (pastille, nom tronqué, « 1,2 k vus », « 42 % »,
    « hors ligne » ou « inaccessible »), sans URL ni jeton ; au repos, le dernier bilan en une ligne et
    les actions. Après une synchro, au-delà de trois titres synchronisés, un seul toast de bilan
    remplace la série de toasts par titre.
- Le full scan est paginé. Un inventaire partiel ne remplace pas un cache complet, sauf si au
  moins un inventaire serveur complet et exploitable a été obtenu conformément à la politique.
- La déduplication finale utilise `movie:<tmdbId>` ou
  `tv:<tmdbId>:S<saison>:E<épisode>`.

## 6 bis. Synchronisation Jellyfin

- **SEENIT-JELLYFIN-001** — Connexion à un serveur Jellyfin (#1200). L'utilisateur saisit l'adresse de son serveur,
  son identifiant et son mot de passe dans Réglages → Connexions → Jellyfin. **L'appareil appelle directement le
  serveur**, qui est auto-hébergé et souvent joignable depuis la seule maison ; le backend SeenIt ne le contacte
  jamais. Le serveur est d'abord reconnu par sa réponse publique, puis le mot de passe ne lui est envoyé qu'une fois et
  n'est jamais enregistré. Sans protocole saisi, le HTTP n'est essayé que pour une adresse locale ; une adresse
  publique est essayée en HTTPS. Aucune redirection n'est suivie. La PWA, servie en HTTPS, exige un serveur en HTTPS et
  le dit ; l'APK accepte aussi une adresse locale en HTTP. Déconnecter supprime le compte et révoque son jeton chez
  Jellyfin quand le serveur répond ; l'historique SeenIt ne change pas. La vérification du compte finit toujours :
  absence confirmée par Firestore, même déjà en cache, ou, après 10 s sans réponse, un message et « Réessayer ».
- **SEENIT-JELLYFIN-002** — Une lecture Jellyfin suit les garde-fous de Plex :
  - **Identité exacte.** Un film ou la série parente d'un épisode est reconnu par ses identifiants TMDB, IMDb ou TVDB,
    jamais par son titre ni par l'identifiant de l'épisode. Un titre sans identifiant est compté « non reconnu » ; un
    épisode sans numéro est écarté. Un fichier double marque ses deux épisodes. Une panne TMDB arrête la synchro.
  - **Progression.** Le Vu créé porte l'origine `jellyfin` et la date de lecture du serveur. Un Vu existant n'est jamais
    réécrit ; seule une date non prouvée est complétée, sans que Jellyfin en devienne propriétaire. Une lecture plus
    récente ajoute un visionnage (`SEENIT-PROFILE-008`). **Jellyfin ne
    retire jamais un Vu** (retour de Ludo du 23/12, #1229) : un titre « non vu » dans Jellyfin, remis à zéro, réajouté
    ou relancé, reste vu dans SeenIt. Seul l'utilisateur le retire, dans SeenIt. Plex garde sa règle (`SEENIT-PLEX-006`).
  - **Complète et rapide.** La complète lit tous les titres vus. La rapide lit
    les lectures depuis 48 h avant la dernière connue et ignore celles déjà traitées : un retrait fait dans SeenIt tient.
    Sans nouveauté, elle ne relit pas la bibliothèque. La première rapide après la 1.4.401 relit tout une fois
    (`rewatchesRead`) : une lecture déjà traitée y ajoute un revisionnage manqué, sans jamais ramener un titre retiré.
  - **Automatique** avec les règles de Plex (`SEENIT-PLEX-012`, #1226) : à l'ouverture, au retour sur l'app ou au
    minuteur, au plus toutes les 6 h après une réussite, même faite sur un autre appareil, et 1 h après un essai. Au
    lancement elle passe après Plex ; tant qu'elle attend, l'essai n'est pas compté. Sa fin et une vraie erreur sont
    annoncées ; un serveur éteint ou hors de portée ne l'est que si la synchro a été lancée à la main. Le curseur
    n'avance qu'après l'enregistrement.
  - **Jamais en même temps que Plex** pour un même compte sur un appareil, pour ne pas créer deux fiches d'un titre.
- **SEENIT-JELLYFIN-003** — Raccourci de synchro sur l'accueil (#1219), sur le modèle de celui de Plex : le logo Jellyfin
  dans un anneau, à gauche de celui de Plex, dès qu'un serveur est associé et jusqu'à sa déconnexion. L'anneau suit la
  synchro ; seule la complète a un pourcentage. La fenêtre donne l'étape, la barre et « Mettre en pause » (prise en
  compte entre deux requêtes ou deux écritures), ou, au repos, « Synchro rapide » et « Complète » ; un appui long lance
  la rapide. Quand Plex synchronise déjà, elle dit que Jellyfin attend son tour. Le point a les couleurs de
  Plex : rouge après une erreur, ambre si le serveur est injoignable ou sans synchro réussie depuis 24 h, vert sinon ; le
  dernier échec reste affiché à l'ouverture suivante.
  Les deux raccourcis tiennent à 360 px.
  - Hors périmètre : disponibilité « sur mon serveur », liens d'ouverture et favoris Jellyfin.

## 7. Téléchargements

### 7.1 Configuration et sécurité

- **SEENIT-DOWNLOAD-VISIBILITY-001** — La fonctionnalité de téléchargements média est un outil personnel **désactivé et masqué par défaut pour chaque Firebase UID**. Elle n'est considérée active qu'après hydratation du réglage du compte et uniquement si `downloadsEnabled === true`; une préférence absente, invalide ou provenant d'un autre UID échoue fermée. Les Réglages généraux exposent uniquement l'interrupteur permettant d'afficher cette fonctionnalité, sans y révéler la configuration C411/Sonarr/Radarr/qBittorrent.
- Quand cette option est désactivée, SeenIt ne montre ni destination/badge Télécharger, ni écran Téléchargements, ni bouton, modal, statut ou disponibilité provenant des clients de téléchargement sur les fiches Film/Série/Épisode. Une navigation historique ou directe vers `downloads` revient sur « À Voir ». Le polling client vers C411/Sonarr/Radarr/qBittorrent n'est pas démarré et un polling déjà actif est arrêté.
- Activer l'option restaure l'expérience Téléchargements existante et sa configuration technique dans l'écran dédié. La désactiver n'efface ni identifiants/configuration enregistrés, ni historique, ni transfert externe déjà lancé ; elle retire seulement la surface et l'usage client SeenIt. Cette préférence reste isolée sous le même UID comme les autres réglages de téléchargement et ne remplace aucune protection d'authentification/backend.
- Le téléchargement et l'installation des **mises à jour SeenIt** (`SEENIT-UPDATE-*`) sont explicitement hors de ce gate et restent accessibles indépendamment de `downloadsEnabled`.
- Les URL et secrets C411/Sonarr/Radarr/qBittorrent appartiennent au compte SeenIt et sont
  modifiables depuis l'onglet Téléchargements lorsque la fonctionnalité est activée.
- Lorsque Téléchargements est actif et qu'un client Sonarr/Radarr est configuré, SeenIt provisionne
  automatiquement dans ce client un unique Connect Webhook géré par l'application. Il le crée s'il
  manque et le répare si son endpoint, son secret ou ses déclencheurs Download/Upgrade deviennent
  obsolètes, sans modifier les autres Connect de l'utilisateur. Cette réconciliation est rejouée après
  hydratation du compte et après sauvegarde/rotation des réglages ; une indisponibilité temporaire du
  client ne rend pas la sauvegarde de configuration invalide.
- **SEENIT-SECURITY-001** — Le proxy backend n'autorise qu'une liste minimale de chemins et de
  méthodes nécessaires. La cible réseau est validée contre SSRF et DNS rebinding. Toute requête
  *Arr que l'application construit doit figurer dans cette liste, sinon la PWA échoue là où l'APK
  (requête directe) fonctionne : les lectures du calendrier (Programmés), de l'historique depuis une
  date (Téléchargés) et d'une ressource par identifiant numérique (`series`, `episode`, `movie`) en
  font partie, toujours en GET seul. Depuis le retour terrain du 15/11, les lectures des règles
  d'espace disque (`qualitydefinition`, `config/mediamanagement`, avec `rootfolder` et
  `qualityprofile`) en font aussi partie, en GET seul, pour prouver qu'un recherché est bloqué par
  un disque plein. Depuis la v1.4.319, `diskspace` (espace libre et total des disques, en GET) et l'état des
  indexers (`indexerstatus`, en GET) en font partie, ainsi que `POST indexer/testall` (« Retester les indexers » :
  un test seul, aucun réglage d'indexer n'est modifiable). Depuis la v1.4.329, `GET torrents/trackers` de
  qBittorrent en fait partie (lecture seule du message de chaque tracker) pour expliquer un téléchargement bloqué par
  le tracker, par exemple un ratio insuffisant. Les tests passent les URL réellement émises par ces modules au
  prédicat du proxy.
- Le SID qBittorrent est indexé par UID, URL et utilisateur, puis invalidé uniquement sur une
  erreur d'authentification reconnue.

### 7.2 Recherche C411 et lancement

- **SEENIT-C411-001** — Le filtre « Tous » n'impose aucune catégorie ; Film et Série utilisent
  leurs catégories exactes et l'année n'est ajoutée qu'une fois.
- **SEENIT-C411-002** — Un Magnet n'est construit ou transmis que si son BTIH est valide.
  Depuis l'APK il est remis au résolveur d'applications Android ; depuis la PWA il est remis au
  navigateur. Une absence de client produit une erreur lisible.
- Une recherche ou un test C411 possède un timeout et distingue « aucun résultat » d'une panne.
- **SEENIT-C411-003** — La recherche manuelle globale (« Recherche avancée ») n'impose aucun type :
  depuis la refonte du 07/11/2026, elle n'a plus de filtre Film/Série, seulement les filtres de version
  (Toutes, 1080p, 4K, Français, VO), la conseillée en tête et dépliée. Recherche technique (retour du
  08/11, `USR-2026-11-08-002`) : la carte repliée montre d'emblée le titre lisible de la release (« Spider
  Man Brand New Day · 2026 », lu dans son nom, pour reconnaître le bon torrent), puis la taille, ↑ seeders en
  vert et ↓ leechers en rouge (pas de vitesse) ; la carte dépliée montre le type de release en badges (IMAX,
  VFF, HDR10, Dolby Vision, Atmos, AC3 5.1, WEB, H.265, Netflix…, sans répéter la langue déjà affichée :
  ni MULTI, ni VF, ni VOSTFR) et le nom technique du fichier reste masqué derrière « Nom du fichier ». Le caractère
  manuel du téléchargement est dit par le toast et la carte de suivi, plus par une phrase sous chaque
  version. Le type d'une release provient uniquement de sa sous-catégorie C411 explicite (`6` Film, `7` Série),
  jamais de son nom. Avec qBittorrent configuré et un type prouvé, SeenIt lui transmet une seule fois
  le Magnet BTIH exact **sans catégorie qBittorrent gérée par Sonarr/Radarr** : ce flux global reste
  explicitement manuel et ne peut pas être repris comme un import *Arr automatique sans identité canonique.
  Sans cette preuve ou sans qBittorrent, SeenIt remet le Magnet au client local ; il ne tente jamais
  d'ajouter une œuvre à Sonarr/Radarr depuis le titre de release. Un envoi Arr exige le contexte canonique
  `mediaType + tmdbId` d'une fiche SeenIt exacte.

### 7.3 Identité, réconciliation et sécurité destructive

- **SEENIT-C411-004** — Top C411 dans Explorer (décision du propriétaire du 08/11, `USR-2026-11-08-009`, #900 :
  « un filtre dans Explorer, car au final c'est presque plus pertinent que TMDB parfois »). Sous le réglage
  Téléchargements et avec une clé C411 enregistrée, Explorer propose la catégorie « Top C411 » à côté de
  « Top 100 » ; sinon elle n'apparaît pas et une sélection retombe sur « Tout ». Le serveur
  (`POST /api/c411/top`, session SeenIt exigée, réglage et clé relus pour l'UID authentifié, clé jamais
  renvoyée, `Cache-Control: private, no-store`, 20 appels par minute) lit le catalogue vidéo trié par seeders
  (`sortBy=seeders`, `sortOrder=desc`, `viewMode=flat`) **page par page** : depuis le retour terrain du 08/11
  (v1.4.279, « 27 résultats, d'un coup après 10 secondes »), chaque page d'Explorer correspond à une page C411 de
  25 releases, la suivante se chargeant au défilement, 12 pages au plus ; une page lue reste en cache 5 minutes
  côté serveur (clé : empreinte de la clé C411, jamais la clé) et 10 minutes dans l'application. Chaque release n'est
  rattachée à une fiche que par l'identifiant TMDB exact de ses métadonnées C411 (`metadata.tmdbData`), son type
  venant du type TMDB déclaré par C411 ou, à défaut, de la sous-catégorie explicite (`6` Film, `7` Série) ; un
  désaccord ou une identité absente écarte la release, jamais de rapprochement par titre, année ou nom de
  fichier. Pour les 10 premières releases sans identité d'une page, le détail C411 est lu (cache serveur par
  BTIH). Les releases d'un même titre sont regroupées : le titre prend le rang de sa release la plus partagée,
  dont la carte montre le rang et les seeders (« #1 · ↑ 2 400 ») à la place de la note ; les rangs affichés
  restent continus d'une page à l'autre parmi les cartes visibles. La fiche est lue chez
  TMDB par cette même identité ; une fiche introuvable est écartée sans décaler les autres rangs. Le classement
  passe sans les seuils de popularité ni de date d'Explorer (le tri d'Explorer reste possible) et masque comme
  ailleurs les titres déjà vus. Réglage désactivé, clé absente ou refusée, limite, panne, délai dépassé ou
  classement vide donnent chacun un message à la place de la grille, jamais une grille vide muette ; une page
  suivante en échec n'est ni mise en cache ni présentée comme « Fin des résultats » : son message s'affiche
  sous les cartes déjà chargées avec « Réessayer », qui relit la même page (revue Codex #917).
- **SEENIT-DOWNLOAD-001** — Une intention SeenIt et un transfert distant ne sont jamais reliés
  par titre, titre original, année ou nom de release. L'association média requiert un **TMDB ID exact** ;
  TVDB/IMDb seuls ne suffisent pas. La corrélation d'un même transfert sans TMDB n'est permise que par
  une preuve physique exacte (`requestId`, infohash/downloadId/alias ou chemin). Sinon le transfert reste
  non rattaché. Pendant le handoff vers un transfert qBittorrent encore dépourvu d'identité média, SeenIt
  masque uniquement sa représentation brute tant qu'au moins une intention active est techniquement
  compatible ; cette suppression de visibilité n'assigne aucune identité et cesse dès qu'une preuve exacte
  permet la réconciliation ou qu'aucune intention compatible ne subsiste. Hors de ce handoff, le transfert
  non résolu reste visible plutôt que produire un faux positif. Pour une release TV externe, SeenIt
  recalcule le pont TVDB depuis ce TMDB ID, garantit la série Sonarr exacte puis exige que le parseur
  Sonarr résolve la release vers cette même série avant tout envoi. Une divergence ou une identité
  incomplète échoue fermée ; le titre de la release ne peut jamais sélectionner une série homonyme.
- **SEENIT-DOWNLOAD-002** — Deux infohash incompatibles désignent toujours deux transferts,
  même si leurs titres et tailles se ressemblent.
- **SEENIT-DOWNLOAD-003** — Deux mutations concurrentes possédant la même clé idempotente ne
  déclenchent qu'une seule mutation distante.
- **SEENIT-DOWNLOAD-004** — Un timeout Android après un POST ne provoque jamais un rejeu
  automatique ambigu.
- **SEENIT-DOWNLOAD-008** — Le fallback pack saison ne modifie que le torrent nouvellement créé
  et prouvé par un identifiant exact ; un torrent préexistant est intouchable. Quand un lot du mode
  téléchargement (`SEENIT-DOWNLOAD-014`) passe par un pack, les autres épisodes demandés de la saison
  sont sélectionnés ensemble dans ce même transfert exact (un fichier unique et distinct par épisode,
  jamais un épisode déjà présent), et le pack n'est retiré qu'après l'import de tous ces épisodes.
- **SEENIT-DOWNLOAD-009** — Les marqueurs techniques `SxxEyy`, `Sxx` et `xYY` peuvent préciser
  le scope transitoire d'un transfert TV, sans identifier la série par son nom.

### 7.4 Polling, état et présentation

- **SEENIT-DOWNLOAD-005** — Un seul poll peut être actif. Les sources indépendantes sont
  interrogées en parallèle, les files *Arr sont entièrement paginées et chaque source applique
  son propre backoff de 5 secondes à 5 minutes.
- L'écran visible interroge toutes les secondes lorsqu'un transfert est actif, toutes les
  30 secondes lorsqu'il est inactif et toutes les 15 secondes après une erreur globale. Le
  polling est suspendu en arrière-plan dans la PWA et l'APK.
- **SEENIT-DOWNLOAD-006** — Les actifs gardent l'ordre de lancement ; les historiques sont
  présentés du plus récent au plus ancien, indépendamment de l'ordre des réponses distantes.
- **SEENIT-DOWNLOAD-007** — Les sections En cours, En attente, En erreur, Annulés et Terminés sont
  distinctes. Une erreur métier explicite (`errorMessage`), notamment un import *Arr refusé après un
  torrent arrivé à 100 %, reste prioritaire sur la progression physique et classe l'élément dans
  « En erreur », jamais dans « Terminés ». La fiche média applique la même priorité et ne déclenche
  aucun rafraîchissement Plex post-import tant qu'une erreur explicite subsiste. « Effacer » n'agit
  jamais sur un transfert actif.
- **SEENIT-DOWNLOAD-010** — Une disparition de la file active après un import *Arr réussi ne
  réinitialise jamais une demande SeenIt vers « Recherche en cours ». Le document
  `users/{uid}/downloadRequests` est une intention de handoff transitoire : dès qu'une preuve physique
  exacte rattache la demande à un transfert réel, SeenIt retire cette intention partagée sans supprimer
  ni modifier le transfert. Si l'import se termine entre deux polls avant ce rattachement, l'historique
  *Arr peut clore l'intention uniquement à partir du TMDB ID canonique exact, du scope saison/épisode
  exact lorsqu'il existe, d'un événement terminal postérieur à la demande et d'un résultat non ambigu.
  Un `downloadId` exact reste prioritaire ; titre, titre original, année et nom de release ne prouvent
  jamais l'identité. Une ambiguïté conserve l'état non résolu au lieu de fabriquer un succès. Une preuve
  terminale rend l'entrée non optimiste et empêche un ancien document partagé de la ressusciter après
  déplacement du fichier, poll ou réouverture de l'application.
- La progression distante garde ses décimales ; l'interface affiche un entier tronqué. La phase
  de recherche n'invente ni pourcentage ni message technique du client.
- **SEENIT-DOWNLOAD-011** — Les cartes et les résultats de recherche qualifient l'audio depuis le nom de la
  release. Décision du propriétaire du 16/11/2026 (#661, « pour les films Multi ou VF, afficher toujours VFF ou VFQ ») :
  une version avec piste française dit toujours sa variante, selon la convention des releases françaises — VFQ
  quand le nom porte VFQ, QC ou QUEBEC ; VFF + VFQ pour VF2 ou les deux marques ; VFF sinon (MULTI, FRENCH, VF,
  VFI, TRUEFRENCH). Une VOSTFR seule n'a pas de variante. Ces marqueurs ne servent jamais à identifier le média.
  « Chercher une autre release », disponible sur une carte identifiée par TMDB, ouvre une recherche interactive du film,
  de la saison ou de l'épisode exact dans son client Arr existant. La consultation ne crée pas de média,
  ne change pas de profil et ne lance aucun transfert ; depuis la v1.4.328, choisir une version refusée seulement pour
  sa qualité applique d'abord le profil SeenIt 4K ou 1080p au film ou à la série, relit la même version puis l'envoie
  (un seul appui). Une version refusée uniquement parce qu'un
  téléchargement du même titre est déjà en file reste choisissable : « Remplacer par cette version » l'envoie d'abord,
  puis annule l'ancien transfert (un envoi en échec laisse l'ancien continuer). L'écran partage les pastilles de filtre et
  les cartes de « Version précise » ; les refus du client sont traduits, une raison commune dite une fois. La liste indique audio, qualité, taille, seeders
  et refus du client ; un choix explicite envoie uniquement ce candidat une fois, sans recherche
  automatique ni candidat de secours après un résultat ambigu. Fermer/Retour annule la consultation.
  Si Arr fournit un infohash valide, l'intention le conserve aussi dans le document partagé du même UID ;
  une réhydratation ne perd pas cette preuve physique. La version actuelle, reconnue par hash exact,
  est signalée et ne peut pas être sélectionnée comme une autre release.
  Une demande déjà active sur le même scope bloque un nouvel envoi manuel jusqu'à sa fin ou son annulation.
- Une preuve terminale provenant de l'historique conserve son downloadId et son nom de release :
  ces métadonnées permettent de réunir ses représentations physiques exactes et d'afficher l'audio
  réellement importé, même si la qualité diffère de l'intention. Deux hash différents restent séparés.
- Deux recherches automatiques simultanées du même compte, client et scope exact partagent le même
  lancement. Une relance de release après un timeout ne passe jamais automatiquement à un autre candidat.
- Une release C411 choisie depuis une fiche Film canonique assure d'abord la présence du TMDB exact
  dans Radarr avec `searchForMovie=false`, puis vérifie le mapping du parseur vers ce film avant un seul
  push. Un refus ou un timeout ne déclenche aucune recherche automatique de remplacement.
- Une annulation active demande confirmation, nomme le client et précise que qBittorrent garde
  les fichiers déjà téléchargés.
- **SEENIT-DOWNLOAD-012** — Une demande SeenIt sans transfert ne disparaît jamais à cause d'un
  délai, d'une file vide ou du redémarrage. Une absence de release prouvée devient « En attente de
  disponibilité » ; depuis le 08/11 (`SEENIT-DOWNLOAD-015`), une attente dont la surveillance est confirmée
  s'affiche dans « Programmés » et une attente non confirmée dans « À régler », jamais parmi les transferts
  actifs. Seule une alerte de santé d'indexer du service peut rendre une recherche vide non concluante ;
  elle est alors nommée (« Indexers en défaut : … ») ; les autres alertes (mise à jour, dossier, client) n'y
  changent rien. Son
  intention reste persistée par UID, localement et dans `downloadRequests`, jusqu'au transfert/import
  prouvé, au retrait explicite ou à son expiration ; le TTL des intentions de handoff ne s'applique pas à cette attente.
  Décision du propriétaire du 20/12/2026 (#1170, audit AUD-FS-08) : aucune demande n'est gardée à vie. Une demande
  en attente part après 90 jours et une demande en erreur après 30 jours, comptés depuis son dernier changement
  d'état (`statusChangedAt`, à défaut la dernière publication puis la date de demande), localement comme dans
  `downloadRequests` ; son échéance `sharedExpiresAt` est datée, jamais une sentinelle infinie.
  Le téléchargement futur n'est promis qu'après confirmation du média/scope exact surveillé par
  Sonarr/Radarr et du RSS actif (indexer RSS + intervalle positif). La surveillance ne lance aucune
  recherche ni transfert supplémentaire. Une ancienne recherche sans résultat conclusif reste
  conservée avec une attente de vérification, sans inventer une absence de release ou une surveillance.
  Une panne conserve un état d'erreur explicite. Réouverture, snapshot partagé et polling ne rejouent
  jamais automatiquement la soumission. Un transfert canonique non ambigu apparu après la demande
  peut prendre le relais à long terme ; deux preuves physiques contradictoires restent distinctes.
  Le choix manuel reste disponible en attente. Une suppression d'attente surveillée désactive d'abord
  la surveillance de son scope exact, sans supprimer de fichier ni annuler un autre transfert. Le retrait
  attend la confirmation de suppression du document partagé ; un marqueur local par requestId empêche
  un ancien snapshot de ressusciter la même attente, sans masquer une nouvelle demande du même média.

## 8. Webhooks et notifications

- **SEENIT-NOTIFICATION-005** — [Refonte #778](notification-refactor-2026-10-27.md) : titre œuvre, type `subText`, compact sans emoji et code épisode unique, détail distinct et actions réelles. L’affiche entière reste en contain, sans bitmap dans AlarmManager.
- **SEENIT-NOTIFICATION-006** — Huit canaux dédiés et `seenit_downloads` conservé ; depuis #909 (retour terrain du 08/11, `USR-2026-11-08-008`), la nouvelle version (push serveur et mise à jour téléchargée) passe par `seenit_updates` « Mises à jour de SeenIt », en importance haute avec vibration, car `seenit_app` (importance basse) la rendait silencieuse et Android interdit de relever l'importance d'un canal existant ; un appareil sans ce canal la reçoit sur le canal par défaut de Firebase ; création idempotente au démarrage, accès aux réglages système, préférences fusionnées sans écraser les choix et reprogrammation v8. Les Réglages ouvrent aussi le réglage système d'un canal précis (rappels, téléchargements/Plex, mise à jour) ; le plugin natif n'accepte qu'un identifiant `seenit_*` et retombe sur l'écran de notifications de l'application avant Android 8 ou en cas d'échec. Depuis #402, sur l'APK Android, les canaux « Épisodes et saisons » (`seenit_episodes`) et « Films » (`seenit_movies`) sont la seule autorité des rappels locaux : les quatre interrupteurs SeenIt (épisode, saison, cinéma, DVD/VOD) n'y sont plus affichés ni appliqués, et un ancien « non » ne reste jamais invisible. La PWA les garde. Depuis la décision du propriétaire du 15/11 (« fais simple »), les actualités suivent la même règle sur Android : leur catégorie « Actualités et reprises » (`seenit_news`) décide seule, et l'écran Notifications de l'APK n'affiche plus qu'une ligne « Catégories de notification » qui ouvre la page Android des catégories SeenIt ; la PWA garde l'interrupteur Actualités.
- **SEENIT-NOTIFICATION-007** — Identité stable par œuvre pour les alertes visibles, alarmes futures distinctes ; mises à jour silencieuses, retrait des alertes vues/archivées et isolation UID. Les téléchargements restent distincts par demande/épisode.
- **SEENIT-NOTIFICATION-009** — Cloche de rappel d'un épisode à venir (retour terrain du 08/11, `USR-2026-11-08-010` : « absence de cloche pour s'abonner sur un épisode à venir »). Pour une série suivie, chaque ligne d'épisode pas encore sorti de la fiche série (hors mode téléchargement) porte une cloche ronde de 44 px, et la fiche d'un épisode à venir remplace « Bientôt disponible » par « Me prévenir à la sortie » / « Rappel activé · tu seras prévenu ». Les trois cloches (carte À venir, ligne, fiche épisode) partagent une seule écriture : préférence `notificationsEnabled` de la série, document `users/{uid}/reminders/{showId}_SxxEyy` et repère local par UID, retour arrière de la préférence si l'écriture échoue, rien d'écrit si le compte change pendant la demande d'autorisation. Toucher la cloche n'ouvre pas l'épisode ; une série non suivie garde « Bientôt disponible ». La préférence de la série étant partagée, une cloche reprend l'état lu sur la fiche dès qu'une nouvelle fiche arrive (revue Codex #917) : le clic local ne couvre que l'attente de cette relecture. Depuis le 09/11 (`USR-2026-11-09-004`), la cloche active reste en or (« la cloche reste jaune ») et, dans la fiche épisode, elle est ronde dans l'en-tête, à côté de la croix ; c'est le mode téléchargement qui est bleu (`SEENIT-DOWNLOAD-019`). Décision du propriétaire du 09/11 (`USR-2026-11-09-006`, #910 : « c'est ok si ça active toute la série, c'est mieux même ») : toute cloche (carte À venir, ligne de la fiche série, fiche épisode) règle les rappels **de la série** et montre ce qui sera réellement notifié. Une série suivie, ni archivée ni abandonnée, sans choix explicite, est prévenue par défaut quand « Sortie du jour » est activée : sa cloche est allumée. La toucher écrit un choix explicite (`notificationsEnabled` vrai ou faux, y compris pour couper une série prévenue par défaut) ; elle change d'état tout de suite, sans toast de confirmation tardif, et seul un échec affiche « Rappel impossible. Réessaie. ». Une série activée à la cloche est prévenue même si « Sortie du jour » est coupée. Une série non suivie n'a pas de rappel tant qu'elle n'est pas ajoutée. Pas de popup « épisodes suivants » : la cloche couvre déjà toute la série. Depuis le 18/11/2026 (`USR-2026-11-18-007`, « une cloche = cet épisode seul », remplace « toute la série » de #910) : chaque cloche n'agit que sur son épisode. Allumer écrit le rappel serveur de cet épisode, couper le supprime, et le choix de l'épisode (allumé ou coupé) est gardé localement ; il l'emporte, à l'écran comme pour les notifications locales, sur la règle de la série (choix explicite, sinon « Sortie du jour »), qui ne vaut plus que pour les épisodes sans choix. Remettre la série en favoris réactive toutes ses cloches : les choix posés sur ses épisodes sont oubliés (« même celles décochées à la main »). Dans la fiche série, l'épisode suivant n'est plus entouré (doublon avec la sélection du mode téléchargement) et la pastille « Programmé » tient sur sa vignette.
- **SEENIT-NOTIFICATION-010** — La page Notifications indique sur chaque carte la date et l'heure locales avec provenance : « Reçue le » utilise `receivedAt` conservé à ID de réception native inchangé ; « Repérée le » utilise la première apparition de la carte calculée, conservée dans un cache borné et isolé par UID. Aucune heure de sortie TMDB, d'import ou de réception n'est fabriquée depuis une carte calculée ; les données invalides ne s'affichent pas. Le statut lu, les gestes et la fermeture #876 ne changent pas.
- **SEENIT-NOTIFICATION-008** — Rappels existants, actualités, versions et téléchargements adoptent la même grammaire. Un Vu de notification ouvre SeenIt sur l’épisode exact et actualise son état. Aucune plateforme, disponibilité, progression ou durée inconnue n’est inventée. Les nouveaux déclencheurs backend restent un lot séparé tant que non opérationnels.


- **SEENIT-NOTIFICATION-004** — Une demande explicite Sonarr/Radarr ne conclut « aucune release
  compatible » qu'après une réponse interactive valide pour son scope exact et tous les fallbacks
  autorisés (épisode puis pack saison ; série puis toutes ses saisons concernées). Un résultat absent,
  invalide, un timeout, une panne d'indexer/client ou une erreur d'authentification reste une panne
  distincte. Aucun délai ou poll vide ne constitue cette preuve. Les nouveaux médias sont ajoutés sans
  lancer une recherche concurrente non observable. Le lifecycle commun conserve la demande en attente et
  transmet uniquement le résultat typé `no_release` à l'infrastructure FCM existante. Le titre et le
  scope viennent de l'intention SeenIt, jamais du torrent. Le backend authentifié ne cible que le UID
  courant et réserve transactionnellement une clé serveur `UID + requestId` avant l'envoi : un retry
  ou une réponse perdue ne renvoie jamais une alerte déjà réservée. La réservation porte un `expireAt`
  à 90 jours que la politique TTL Firestore utilise pour la supprimer (#1168). Un échec d'envoi ambigu n'est pas
  rejoué automatiquement. Le client conserve un reçu en attente, isolé par UID, pour retenter un
  échec de transport avant réservation à la reprise. Le tap ouvre la fiche TMDB exacte, avec saison/
  épisode, en PWA comme dans l'APK. La recherche privée s'exécute sur le support qui l'a lancée ; sa
  fermeture avant conclusion n'est jamais transformée en absence de résultat.
- **SEENIT-NOTIFICATION-001** — Chaque appareil possède son propre token FCM rattaché à un UID.
  Un webhook personnel notifie tous les appareils PWA/APK de ce UID et aucun autre compte.
- Le secret webhook est personnel, comparé en temps constant, absent des query strings et des
  logs. Les payloads complets et secrets ne sont jamais journalisés. SeenIt configure ce secret lui-même
  dans le Connect Webhook géré de Sonarr/Radarr à partir des URL et clés API déjà fournies ; une saisie
  manuelle dans *Arr n'est pas un prérequis du parcours normal.
- Un token FCM invalide est supprimé sans bloquer les appareils valides.
- Les notifications système de fin de téléchargement proviennent des webhooks Sonarr/Radarr.
  Le polling local affiche uniquement un toast SeenIt afin d'éviter les doublons.
- **SEENIT-NOTIFICATION-003** — Un événement Sonarr/Radarr `Download` prouve uniquement que l'import
    Arr est terminé. Le reçu « Import Plex terminé » porte l'affiche TMDB exacte dès le cache disponible,
    enrichie silencieusement par le worker sur le même identifiant avant la recherche Plex (#801).
    Cache privé partagé, URL w342 autorisée et bornée, UID revalidé après réseau, contain compact/déplié
    et fallback texte sont obligatoires ; l'affiche ne constitue pas une preuve de disponibilité.
    Il ne prouve jamais à lui seul que Plex a indexé le média. La PWA et les APK legacy
    reçoivent un reçu FCM visible dont le statut reste strictement « Import Plex terminé », sans annoncer une
  vérification Plex qu'ils ne lanceront pas. Sur un Android ayant confirmé la capability
  `plexAvailabilityBackgroundV1`, le backend envoie à la place un message data-only haute priorité :
  le service natif affiche immédiatement une notification média locale dont le titre est le nom du média
    et le statut « Import Plex terminé », puis lance la vérification Plex bornée. Le même
  identifiant de notification est réutilisé ; une preuve Plex exacte met donc cet élément à jour vers
  « Disponible dans Plex » au lieu d'empiler une seconde alerte. Si la preuve n'arrive jamais, le reçu
  d'import reste visible. Le téléphone compare l'empreinte du UID actif, conserve le jeton Plex uniquement
  dans son stockage privé exclu des sauvegardes et vérifie par TMDB ID exact et, pour un épisode, par
  saison + épisode exacts. Le titre n'est jamais une preuve d'identité. Une copie native momentanément
  absente est retentée de façon bornée ; une empreinte UID différente échoue fermée. Le tap principal des
  deux états ouvre la fiche SeenIt exacte. Après preuve Plex, l'affiche issue de la correspondance PMS
  exacte suit le même contrat visuel : `largeIcon` carré en contain dans l'état replié et `largeIcon`
  masqué dans le style développé pour éviter le doublon. **#443 (`USR-2026-11-06-004`)** : l'état
  développé affiche l'image paysage exacte du média, lue dans la même fiche TMDB fr-FR que l'affiche
  (backdrop `w780` du film ou de la série, sans lecture TMDB supplémentaire), recadrée au centre pour
  remplir le canevas BigPicture 512×288 sans bandes ni étirement. Elle suit le même transport que
  l'affiche : URL TMDB bornée dans la donnée FCM, cache privé, décodage borné, aucun octet dans
  WorkManager. Sans image paysage connue, l'affiche entière redevient la grande image, centrée en
  contain ; sans aucune image, la notification reste textuelle.
  Le fallback texte reste fonctionnel, et l'action « Ouvrir dans Plex » n'est exposée que si le slug
  Plex Discover est résolu strictement depuis ce TMDB ID ;
  elle ouvre `https://watch.plex.tv/movie|show/<slug>`, application Plex puis Web, sans fallback
  titre/année ni accueil. Chaque réenregistrement recalcule la capability afin qu'un ancien client ou un
  stockage natif indisponible ne puisse jamais être déclaré capable par optimisme.
  Après une association ou une déconnexion Plex, l'APK rafraîchit immédiatement l'enregistrement FCM déjà autorisé : une capability vraie n'est publiée qu'après persistance native confirmée et son retrait est annoncé sans attendre un redémarrage. Le chemin
  natif reste compatible avec `minSdkVersion = 24` sans dépendre d'API Java plus récentes non désucrées.
  Pour les épisodes, la saison `0` est une saison valide réservée aux spéciaux et reste distincte d'une
  saison absente : une preuve Plex S0E1 exige donc bien l'épisode exact, comme pour toute autre saison.
  Chaque vérification silencieuse Plex porte en plus un `traceId` aléatoire sans identité média. Le backend
  journalise le routage FCM avec ce même identifiant ; Android conserve dans `noBackup` un journal borné
  contenant uniquement `traceId`, étape, résultat, tentative et horodatage, puis l'envoie de façon
  authentifiée au prochain démarrage de l'application. Aucun UID, token FCM/Plex, titre, TMDB ID, chemin,
  URL serveur ou `eventKey` n'est exporté dans cette télémétrie. Les traces de succès restent `info` et
  report-only : elles servent à localiser une rupture entre webhook, FCM, WorkManager, preuve Plex et
  notification locale sans créer automatiquement une issue sur un parcours sain.
- **SEENIT-NOTIFICATION-002** — Un rappel Film ou Série utilise, lorsqu'il existe, un visuel TMDB
  préparé dans le stockage privé et borné de l'application. Les chemins TMDB relatifs comme les anciennes
  URL absolues déjà persistées sont normalisés vers la taille propre au canal notification avant la clé
  de cache et le téléchargement : affiche compacte pour `largeIcon`, visuel riche borné pour
  `BigPictureStyle`. Le rendu natif compose l'affiche en **contain** centré : l'état replié conserve
  un `largeIcon` carré sans crop et l'état développé affiche un seul visuel, l'affiche complète dans
  un canevas BigPicture neutre en masquant le `largeIcon` du style développé. Un cache privé valide
  gagne toujours sur le réseau et ne déclenche aucun nouveau téléchargement. Le sous-répertoire privé `notification-media` est persistant et sa préparation est
  idempotente : son existence après un redémarrage ou une mise à jour est un état valide et ne doit jamais
  empêcher un nouveau cache miss de télécharger son image. Budget du répertoire : 32 Mio ; une fois atteint, les
  affiches inutilisées depuis 60 jours sont supprimées, les plus anciennes d'abord, et une affiche réutilisée redevient
  récente ; une affiche récente n'est jamais supprimée pour une autre et le téléchargement est alors refusé (#868).
  Pour un rappel Android planifié, aucun bitmap
  n'est embarqué dans le `PendingIntent`
  d'AlarmManager : l'image est relue, validée et décodée seulement par le receiver au moment de la
  livraison. Une image absente, invalide ou trop grande conserve le rappel texte et ne bloque jamais les
  rappels suivants. Aucun octet/Base64 d'image ne traverse Capacitor/Binder. Pour un nouvel épisode le
  jour J, la notification système est l'unique alerte : le hook de rappels n'ajoute aucun toast interne
  « disponible aujourd'hui », y compris au démarrage ou à la reprise. Le contexte visible d'un rappel
  série nomme toujours la saison ou l'épisode concerné : « Nouvelle saison » précise « Saison N » et
  « Nouvel épisode » précise « Sxx | Eyy ». Quand la série possède déjà un prochain épisode non vu antérieur
  à l'épisode nouvellement diffusé, la notification reprend ce prochain épisode réellement à voir et le
  nombre d’épisodes à voir, prochain inclus (`getExtraAvailableEpisodes + 1`), calculé depuis la même source que la carte
  À Regarder qui n'affiche plus ce compteur ; le corps conserve aussi les noms
  d'épisode disponibles afin de distinguer ce qui vient de sortir de ce qui doit être repris. Les autres
  catégories de rappel conservent leur feedback interne existant.

### 8.1 Mise à jour intégrée

- **SEENIT-UPDATE-001** — La détection de mise à jour interroge d'abord la release GitHub puis le
  backend SeenIt. Dans l'APK, le fallback est obligatoirement
  `https://seenit.cloud.run/api/update` et jamais `/api/update` sur la WebView locale. Seuls un tag
  sémantique `vX.Y.Z`, l'asset exact `SeenIt-vX.Y.Z.apk` et une URL HTTPS du dépôt officiel
  `julfou7/seenit-app` sont acceptés.
- **SEENIT-UPDATE-002** — Lorsque GitHub fournit l'empreinte SHA-256 de l'asset, l'APK téléchargé
  est vérifié avant l'ouverture de l'installateur. Un écart supprime le fichier et bloque
  l'installation. Android réalise ensuite son propre contrôle de package et de signature.
- **SEENIT-UPDATE-003** — Une notification de nouvelle version n'est éligible qu'après la publication
  réussie et la vérification indépendante d'une release immuable sur le `main` officiel : dépôt exact
  `julfou7/seenit-app`, tag sémantique `vX.Y.Z`, asset exact `SeenIt-vX.Y.Z.apk` et empreinte
  SHA-256 officielle. Le fichier `.sha256` est lu par l'API d'asset GitHub avec le jeton du backend,
  le dépôt étant privé. La première version cible uniquement les installations Android enregistrées et
  autorisées ; la PWA n'est pas destinataire afin d'éviter un doublon sur le même compte. L'accusé de
  diffusion par version et par installation porte un `expireAt` à 180 jours, rafraîchi à chaque
  tentative, que la politique TTL Firestore utilise pour le supprimer (#1168).
- **SEENIT-UPDATE-004** — Dans l'APK, un appui sur une notification de nouvelle version revient sur
  l'accueil « À voir », ferme la fiche éventuellement ouverte, force le contrôle canonique puis ouvre
  la fenêtre de mise à jour uniquement si une version plus récente est réellement disponible. Cette
  fenêtre agrège, dans l'ordre croissant, les notes de chaque release officielle strictement supérieure
  à la version installée et inférieure ou égale à la cible. Une pagination ou une source d'historique
  indisponible ne bloque jamais l'installation et retombe sur les seules notes de la cible.
- **SEENIT-UPDATE-005** — Depuis Réglages → Application, la ligne Nouveautés ouvre l’historique
  des releases SeenIt officielles conservées par GitHub : les **10 dernières**, dont seule la plus récente
  garde son APK (#312, politique `docs/process/github-storage-retention.md`). Les notes d'une release sans
  APK restent affichées, mais seule une release avec son APK canonique vérifié est installable. Les versions sont présentées
  de la plus récente à la plus ancienne par pagination bornée. Une page distante indisponible conserve les
  entrées officielles déjà chargées ou, à défaut, la dernière release connue ; elle ne bloque pas l'écran.
  Le dépôt étant privé depuis le 01/12/2026, une page refusée par GitHub est redemandée au backend
  (`/api/update/releases?page=N`, pages 1 à 10), qui la lit avec son `GITHUB_PAT` sans l'exposer
  et ne renvoie que les releases officielles publiées (ni brouillon ni pré-release), réduites aux champs
  lus par l'application. L'en-tête `X-SeenIt-Releases-Page-Full` indique si la page GitHub d'origine
  était pleine, pour que le filtrage n'interrompe pas la pagination.
- **SEENIT-UPDATE-006** — Une mise à jour APK ne peut pas conserver l'ancienne Activity pendant le
  remplacement du package : Android peut arrêter le processus de la version installée. SeenIt utilise donc
  un handoff natif `PackageInstaller.Session` initié par l'utilisateur. Le callback d'installation est un
  `IntentSender` explicite vers une activité SeenIt dédiée : `STATUS_PENDING_USER_ACTION` ouvre uniquement
  la confirmation système fournie par Android, puis `STATUS_SUCCESS` relance immédiatement l'activité
  principale avec le fond sombre SeenIt. Le parcours ne contourne ni la confirmation d'installation ni
  Play Protect, ne change ni signature ni `applicationId`, et ne dépend pas d'un `startActivity()` arbitraire
  depuis un broadcast receiver en arrière-plan. Si Android refuse ou interrompt l'installation, la version
  courante reste utilisable et aucune boucle de relance n'est créée.
- **SEENIT-UPDATE-007** — Dans l'APK Android, quand le fichier de mise à jour a fini d'être téléchargé
  dans le cache privé et a passé les contrôles locaux applicables, notamment la taille minimale et le
  SHA-256 lorsqu'il est fourni, SeenIt émet une notification locale « Mise à jour téléchargée » juste
  avant le handoff vers Package Installer. Aucun succès n'est émis pour un fichier incomplet ou un
  digest invalide. Une permission de notification refusée ou une erreur d'affichage ne bloque jamais
  l'installation d'une APK déjà vérifiée ; la PWA est inchangée et DownloadManager n'est pas réintroduit.
- **SEENIT-UPDATE-008** — Retour terrain du 08/11/2026 (v1.4.273) : GitHub peut répondre 504 sur le lien de
  la release par tag (`/releases/download/vX.Y.Z/SeenIt-vX.Y.Z.apk`) tout en servant le même asset par
  `/releases/latest/download/SeenIt-vX.Y.Z.apk`. Le téléchargement essaie le lien de la release, puis cette
  route de secours, liée au nom exact du fichier, et seulement quand l'empreinte SHA-256 officielle est
  connue : le fichier reçu est vérifié avant le Package Installer et un écart bloque l'installation. Sans
  empreinte, pas de secours. Les deux routes en panne donnent un message clair (« GitHub ne répond pas pour
  le moment… »), jamais l'erreur brute du plugin.
  Depuis le 01/12/2026, le dépôt `julfou7/seenit-app` est **privé** : les liens GitHub répondent 404 sans
  jeton. Le téléchargement essaie donc d'abord le backend SeenIt, `https://seenit.cloud.run/api/update/apk/X.Y.Z`
  puis le même chemin sur l'origine Cloud Run de secours, avant les deux liens GitHub ci-dessus. Le backend
  n'accepte que la version exacte de `releases/latest`, lit l'asset `SeenIt-vX.Y.Z.apk` par l'API GitHub
  authentifiée (`GITHUB_PAT`) et redirige vers l'URL signée éphémère `https://*.githubusercontent.com`
  fournie par GitHub ; toute autre version répond 404 et le jeton n'est jamais exposé. L'empreinte
  SHA-256 reste vérifiée avant le Package Installer. Le lien « Ouvrir dans le navigateur » pointe vers
  ce lien backend.
- Après téléchargement et vérification, l'ouverture réussie du Package Installer est un succès
  observable nommé « Installeur lancé » à 100 %. Elle ne doit jamais être rendue comme une erreur,
  même si Android conserve SeenIt visible derrière sa boîte de dialogue système.
- Le dialogue Play Protect d'une APK installée hors Play appartient à Android/Google. SeenIt conserve
  sa signature stable, limite ses permissions et peut faire enregistrer/analyser son package par les
  dispositifs officiels, mais ne désactive, ne masque et ne contourne jamais Play Protect.
- Le déclencheur post-release ne fait confiance à aucune preuve fournie par son appelant : le backend
  revalide auprès de GitHub le run `Validate & Release SeenIt` terminé avec succès sur `main`, son SHA,
  le tag correspondant, la release officielle et la paire APK/SHA-256 avant toute diffusion FCM.
- Le job de publication émet, après création de la release, un `repository_dispatch` dédié qui ne crée
  un workflow de notification que pour une release. Ce workflow attend de façon bornée la fin réussie
  du run source avant d'appeler le backend. Le rejeu manuel exige le `run_id` et le SHA exacts de cette
  même release ; aucun `workflow_run` global ne doit polluer les validations PR ou les pushes ordinaires.
- La diffusion est idempotente : une installation reçoit au plus une notification par version, même
  en cas de reprise ou de concurrence. Une transaction persistante réserve chaque couple version/installation ;
  une livraison réussie n'est jamais rejouée, les échecs explicites sont repris au plus trois fois et un
  token invalide devient terminal puis est retiré sans bloquer les autres destinataires. Les tokens restent
  isolés par UID et appareil.
- Le push est un signal non fiable contenant seulement des métadonnées bornées, par exemple le type
  d'événement et la version. Il ne transporte ni APK, ni URL d'APK considérée comme fiable, ni
  instruction exécutable. Un appui ouvre SeenIt et force son contrôle canonique de mise à jour ; seul
  le parcours `SEENIT-UPDATE-001` / `SEENIT-UPDATE-002` choisit la release, vérifie sa source et son
  SHA-256, puis propose l'installation.
- Un échec FCM total ou partiel est journalisé de façon bornée et peut être rejoué de manière
  idempotente. Il ne retire, ne remplace et ne réécrit jamais une release déjà publiée avec succès.
- Le téléchargement n'efface aucune donnée applicative et utilise le cache temporaire. Une erreur
  laisse l'application courante utilisable et propose le lien officiel comme solution de secours.

## 9. UX, accessibilité et cohérence visuelle

La [référence UX](./ux-reference.md) complète cette section : cartes des gestes réellement présents,
rôles de boutons/cartes/en-têtes et propositions de normalisation. Les écarts et les cibles non encore
implémentées restent suivis par #178 à #181 et #15 ; ce document ne vaut pas validation visuelle terrain.

- L'or `#E5A93D` représente l'action principale SeenIt. Les couleurs Plex/Sonarr/Radarr/
  qBittorrent et les badges Film/Série restent des accents secondaires cohérents.
- Les actions essentielles ont une cible tactile d'environ 44 × 44 px, un libellé accessible et
  un état de chargement ou d'erreur explicite.
- **SEENIT-UX-001** — Toute action disponible uniquement par swipe possède un équivalent clavier
  documenté : flèches selon la direction et touche Suppr pour l'action destructive. Un geste
  tactile annulé remet toujours la carte en place.
- **SEENIT-UX-002** — La clé de rendu et l'affiche d'un téléchargement restent stables pendant
  la transition intention → transfert distant afin d'éviter les clignotements.
- **SEENIT-UX-003** — La première navigation vers un écran privé chargé paresseusement ne
  remplace jamais l'écran courant par un écran vide ou noir. Les chunks des onglets et des fiches
  média restent séparés du bundle initial, sont préchargés en arrière-plan pendant le splash et les
  changements d'écran sont engagés dans une transition React afin de conserver le contenu déjà
  affiché jusqu'à ce que la prochaine vue soit prête. Une fiche média n'empile pas plusieurs animations
  d'entrée : son conteneur porte l'unique transition, y compris lorsque le premier contenu affiché est
  un shell froid.
- **SEENIT-UX-004** — Tous les toasts partagent une forme unique et **deux gabarits** (#878) : toute la
  largeur utile moins 12 px de chaque côté, au-dessus de la navigation basse et de la safe area, en PWA
  comme en APK ; 76 px de haut, ou 104 px pour un toast d'épisode, qui porte plus d'informations (retour
  terrain du 07/11). Ces hauteurs sont des minimums identiques pour tous les toasts d'un gabarit, jamais
  des hauteurs fixes : si Android agrandit la police, la carte grandit au lieu de rogner (terrain
  1.4.259). Les hauteurs de ligne suivent la police et aucun bloc de texte n'est écrasé. Un texte plus
  long que sa place est coupé par « … » : titre sur deux lignes au plus, détail sur une ligne. Le toast d'épisode reprend la présentation d'avant #878 avec la
  nouvelle police : titre entier, épisode dans une pastille or « S01 | E03 », puis l'action. La bande
  gauche montre l'affiche du média quand l'action vise un film ou une série (56 px, 68 px pour un
  épisode), sinon une bande teintée de 56 px portant l'icône de l'action (or pour Plex et les succès,
  rose pour une erreur, neutre pour une information). Rien du message n'est perdu : le reste du
  sous-titre (« non vu sur Plex », compteurs d'un bilan, type de média) rejoint la ligne de détail devant
  l'action. Le titre d'un média reste en or (`SEENIT-UX-020`) ; la couleur de l'action passe par
  l'icône et la barre de temps, jamais par le titre. Un seul bouton de 104 px : « Annuler », sinon
  « Ignorer les suivants » sur un toast Plex en file. Un retrait qui vise un média (notification retirée)
  transmet ce média au toast pour que l'utilisateur voie ce qui a été retiré. Glisser vers le bas **ou vers
  la droite** ferme tout toast, Plex compris (retour v1.4.300) ; vers le haut ou la gauche, ou un simple effleurement, ne
  ferme rien, et le toast sort dans le sens du geste. Aucun geste natif ne concurrence ce glisser (`touch-action: none`).
  Retour v1.4.301 : les toasts vivent dans leur propre couche, jamais rendue inerte par un dialogue ouvert ; la feuille de
  synchronisation Plex se ferme d'un toucher à l'extérieur. Pendant une synchronisation longue, le bandeau Plex indique la phase réellement connue et
  la durée écoulée, sans inventer de pourcentage. Les toasts unitaires Plex d'un même lot peuvent être
  abandonnés via « Ignorer les suivants » : cette action purge uniquement les notifications Plex encore
  en file et conserve le bilan final ainsi que les notifications des autres fonctionnalités. Le bilan
  final Plex utilise la bande Plex, le titre « Synchronisation terminée » et une ligne de détail qui
  réunit les serveurs scannés et le couple `vus / non vus`. Dans tous les textes français destinés à
  l'utilisateur, l'état inverse de « vu » est nommé **« non vu »** ; le terme « dé-vu » n'est plus utilisé.
- **SEENIT-UX-005** — Sur un onglet déjà actif, un appui simple ferme exactement le niveau visible
  courant sans effacer l'état racine ; à la racine il remonte en haut doucement sans vider les filtres.
  Deux appuis sur ce même onglet en moins de 350 ms réinitialisent
  uniquement sa vue : retour en haut, fermeture des panneaux/modales, sous-vue racine et effacement des
  recherches, filtres ou expansions locales. Aucun suivi, progression, préférence ou téléchargement n'est
  modifié. Chaque reset abouti affiche un toast nommant la page réinitialisée. Un trajet A → B → B ne
  compte jamais le changement d'onglet comme le premier appui du double geste.
- **SEENIT-UX-017** — La navigation 13j est un îlot verre flottant de 60 px, à 10 px de la safe area,
  avec fondu inférieur progressif de 92 px, sans repli au défilement. Ordre : À Voir, Explorer, Moi,
  puis séparateur et Télécharger si la fonctionnalité personnelle est activée. Les glyphes SeenIt
  utilisent le même or, les cibles mesurent au moins 48 × 68 px, le focus et aria-current restent visibles.
  La barre disparaît sur les fiches/dialogues plein écran ; le contenu réserve 84 px plus safe area,
  les toasts se placent à 80 px plus safe area avec la barre, 24 px sans elle. Le point Télécharger
  reflète les données live existantes : actifs or (nombre seulement au-delà de un), attention rouge,
  puis terminé non consulté vert, acquitté à l'ouverture sans mutation de transfert. Aucune nouvelle
  boucle de polling ; la fonctionnalité désactivée ne charge pas le badge et revient à À Voir.
  Appui long 480 ms, clic droit ou Maj+F10 : À Voir ouvre sa vue Ce soir existante/À Regarder,
  Explorer révèle et focalise la recherche, Moi ouvre les réglages rapides du compte, Télécharger
  ouvre Recherche C411. Un mouvement, une annulation ou un démontage annule le geste ; son clic final
  ne déclenche ni navigation simple ni reset. Les mêmes fonctions ont des alternatives visibles.
  Un raccourci déjà sur son onglet ne crée aucune entrée historique identique ; Tous les réglages
  réutilise le niveau modal de la feuille rapide sans changer d'onglet. Un Retour retrouve l'écran
  qui était visible avant la feuille, sans étape fantôme.
  Les doubles taps restent locaux selon UX-005, les animations respectent reduced-motion.
- **SEENIT-UX-006** — Un toast interne qui confirme l'ajout d'un film ou d'une série à « À voir »
  (`follow`) ou son passage à l'état vu/terminé (`success`) ouvre la fiche exacte uniquement lorsque le
  toast transporte un `mediaType` et un TMDB ID valides. Le titre, l'année et le texte du toast ne servent
  jamais de fallback d'identité. Un toast de retrait/suppression (`unfollow`) reste non navigable ; les
  actions secondaires telles que « Annuler » ou « Ignorer les suivants » ne déclenchent jamais la
  navigation, et un drag/swipe de fermeture neutralise le clic de relâchement. La règle est identique en
  PWA et APK ; au clavier, un toast navigable est focalisable et s'active avec Entrée ou Espace.
  Depuis la v1.4.287 (retour terrain du 09/11, `USR-2026-11-09-015` : « au clic sur le titre ou l'image du
  toast, je veux pouvoir rouvrir le film ou la série »), un toast peut déclarer sa fiche (`media` : TMDB ID et
  `mediaType`) quel que soit son type, sauf `unfollow` : c'est le cas des toasts de Téléchargés (Retirer), de
  Programmés (annuler, changer la qualité) et de la fiche épisode (programmer, annuler), qui portent aussi
  l'affiche du titre.
  « Annuler » après un Vu / Non vu depuis la fiche (épisode, saison ou film) rétablit l'état complet d'avant
  le geste : épisodes vus, dates, statut (`watching` / `completed` / `plan_to_watch`), prochain épisode et
  archivage (#804).
- **SEENIT-UX-007** — Le partage d'une fiche Film/Série produit toujours une URL HTTPS publique
  canonique sur `https://seenit.cloud.run/`, contenant uniquement l'identité `tmdbId` +
  `mediaType`. Le lien doit rouvrir la même fiche après démarrage et, si nécessaire, authentification,
  depuis la PWA comme depuis l'APK ; il n'expose jamais UID, ID Firestore, secret ni URL locale WebView.
  Le Web Share et le fallback presse-papiers utilisent exactement cette même URL. Tant qu'aucun profil
  public et son périmètre de confidentialité ne sont spécifiés, le Profil n'affiche aucune action
  « Partager » et aucune donnée de profil n'est publiée.
- **SEENIT-UX-008** — La fiche épisode conserve le swipe horizontal et expose la même intention via
  les boutons accessibles « Précédent » / « Suivant » et les flèches clavier ←/→ hors champs de saisie.
  La navigation reste dans la même série exacte, franchit une frontière de saison uniquement à partir
  d'épisodes réellement disponibles (y compris la saison spéciale 0 lorsqu'elle fait partie du parcours)
  et ne marque jamais un épisode vu/non vu. Une seule transition est acceptée à la fois ; une réponse
  devenue obsolète est ignorée et un échec conserve l'épisode courant avec un feedback visible. Un drag
  ne démarre jamais depuis une action interactive Plex, téléchargement, Vu/Non vu ou autre contrôle.
  Depuis le retour terrain du 09/11 (`USR-2026-11-09-001`, « quand je scrolle de haut en bas ça me change
  d'épisode si mon scroll n'est pas parfaitement droit »), le geste exige une intention horizontale nette : un
  geste d'abord vertical reste un défilement (verrou de direction), et le changement d'épisode demande un geste
  au moins deux fois plus horizontal que vertical, long (≥ 90 px) ou lancé vite (≥ 650 px/s, lui aussi deux fois
  plus horizontal que vertical, sur ≥ 40 px).
- **SEENIT-UX-009** — Les actions communes utilisent un vocabulaire sémantique partagé : action principale
  or SeenIt, secondaire neutre et destructive explicitement rouge, sans écraser les accents fournisseur ou
  les statuts métier. Les contrôles isolés et actions ordinaires possèdent une cible d'au moins 44 × 44 CSS px,
  un nom accessible, un focus visible et un `type` explicite. Exception volontaire : le footer d'action rapide
  plein largeur intégré à une carte média peut conserver sa hauteur compacte historique quand toute sa largeur
  est interactive et qu'aucune action voisine ne peut être chevauchée. Une mutation asynchrone expose son état
  `pending`, bloque les doublons et
  ne présente jamais une animation d'appui comme une réussite métier. Le contrôle Vu annonce l'action inverse
  lorsqu'il est déjà vu. Les cartes média séparent l'ouverture de fiche de leurs actions rapides via des
  contrôles frères accessibles au clavier ; leur appui long est annulé au mouvement, `pointercancel` et
  démontage, tandis que le menu contextuel du contrôle focalisable fournit l'alternative clavier.
- **SEENIT-UX-010** — La filmographie d'une personne sépare ses crédits d'interprétation en Films,
  Séries et Apparitions. Une apparition n'est reléguée que lorsque tous les personnages fusionnés du crédit
  sont explicitement `Self`, `Himself`, `Herself`, `Themself` ou `Themselves` (variantes qualifiées comprises) ;
  un vrai rôle reste donc dans Films ou Séries, y compris pour un documentaire. La déduplication repose sur
  `mediaType + TMDB ID`, jamais sur le titre ni sur le genre, et conserve les personnages affichables. Les
  compteurs Tous/Vus/À voir et la progression portent sur la catégorie active. Le premier rendu est borné à
  48 crédits puis s'étend par action explicite, avec le même composant partagé en PWA et APK.
- Les dialogues critiques utilisent un rôle adapté, sont fermables par Échap, placent le focus
  sur une action et ne déclenchent aucune suppression sans confirmation quand le transfert est
  actif.
- **SEENIT-UX-014** — Les séries de À regarder et À venir partagent la carte 8f ; Historique suit la liste compacte v3 de `SEENIT-UX-015` :
  affiche débordante, teinte locale mise en cache, titre sur deux lignes et progression de saison.
  Vu, prochain, futur et entrée d'historique se distinguent autrement que par la couleur ; les saisons
  longues utilisent une barre proportionnelle, les totaux et diffusions inconnus ne sont pas inventés.
  Un cache de saison absent n'efface pas les épisodes prouvés par la progression ou les pointeurs.
  Une saison sans total fournisseur ajoute une traîne en tirets et « ? » ; un total fournisseur confirmé
  ou une preuve de finale retire cette incertitude, même si la série est renouvelée,
  si la finale n'est pas typée/datée ou si un ancien indicateur `season_total_unknown` vaut true.
  En présence de cet ancien indicateur, seul le total fournisseur conservé dans `seasonProgress`
  ou une confirmation explicite plus récente le neutralise ; un compte de pointeur inféré ne suffit pas.
  Le worker réactualise une fois toutes les anciennes preuves sans champ de total fournisseur,
  indépendamment de leur ancien booléen et du statut terminé/archivé, puis retrouve
  sa politique normale de fraîcheur, y compris quand le fournisseur confirme que le total manque.
  Cette réparation conserve le statut de suivi utilisateur ; Ended/Canceled restent uniquement
  des métadonnées fournisseur (`tmdbStatus`/`seriesEnded`), jamais des valeurs de `Show.status`.
  Le nombre d’épisodes actuellement listés ne devient jamais un total à lui seul, même dans un
  `episode_count` TMDB provisoire. Une finale, une saison terminée/antérieure, un planning complet daté
  ou un total annoncé au-delà de la liste confirme le total. Sans cette preuve, conserver « ? ». Les métadonnées de l'épisode présenté
  priment sur un ancien pointeur contradictoire. La récence des séries laissées de côté provient
  des visionnages encore vus, puis de leur horodatage de repli, sans nouvel appel fournisseur.
  La coche Vu, le rappel et les actions d'historique sont des contrôles séparés d'au moins 44 px.
  Les opérations réutilisent leurs handlers et Annuler existants. Appui long, menu contextuel et clavier
  partagent les mêmes actions, sans clic d'ouverture après un appui long ni timer persistant au scroll.
  À Regarder utilise désormais la liste progressive et les tickets films de `SEENIT-UX-016` ;
  la carte 8f reste partagée avec le calendrier. La liste historique conserve les mêmes opérations métier.
  Le prochain épisode à voir et l'action Vu utilisent le même résolveur : un pointeur de diffusion
  future ne devient jamais une reprise. Si le pointeur de reprise manque, les épisodes diffusés du
  cache et la progression persistée servent de preuve ; une reprise inconnue est « À actualiser »,
  sans faux « À jour » ni écriture d'épisode inventé.
  Les deux synchronisations de détails conservent dans `seasonProgress` les preuves publiques de
  total fournisseur, de finale et de dernière saison avant suppression du cache déprécié ; ces métadonnées ne sont
  jamais des preuves de visionnage. La section des séries anciennes conserve seulement le texte discret de récence, sans aucun badge.
- **SEENIT-UX-018** — L’accueil À voir suit `docs/design/home-a-voir.md` : trois panneaux indépendants
  À regarder, À venir et Historique, sans changement au scroll ni swipe entre panneaux. La cloche du
  header seenit● ouvre la **page** Notifications (#876) : sous-page plein écran au contrat des Réglages
  (entrée 18 px + fondu 180 ms, Retour, bord gauche, navigation conservée), état non lu isolé par compte
  et Tout marquer lu. Aucune action n’est affichée par notification : la toucher la marque lue et ouvre
  sa fiche exacte, la glisser vers la droite la retire (sortie de 220 ms, immédiate en mouvement réduit,
  Annuler conservé) et une action Retirer focalisable reste disponible au clavier et à TalkBack.
  Retirer la dernière notification visible ou utiliser Tout marquer lu ferme automatiquement la page ;
  changer d'onglet depuis la navigation la ferme aussi, sans réouverture au retour sur À voir.
  Une disponibilité Plex globale de série ne prouve jamais la disponibilité de l’épisode de reprise :
  sans preuve Plex par épisode, elle ne crée aucune notification épisode. Les films dont l’identité
  exacte est disponible conservent leur notification ; Vu se marque depuis leur fiche.
  À regarder conserve trois sections distinctes (Continuer, Nouveautés, Pas vu depuis un moment),
  chacune en rail de six cartes puis tuile Voir en liste et liste par douze via la bascule à deux icônes. Les badges
  statut sans emoji sont à côté du code épisode ; le rappel de sortie utilise une pastille rectangulaire J-X (auj. aujourd’hui), sans cercle de progression ni badge de statut dans À venir.
  Films à voir précède Pas vu depuis un moment, qui reste en dernière position.
  Continuer est trié par dernier visionnage, le plus récent en premier ; une carte en cours d'animation
  garde sa place jusqu'à la fin du geste. Une série passée de Nouveautés à Continuer par un Vu revient
  dans Nouveautés dès que ce Vu est annulé, sans relancer l'app.
  À venir groupe Aujourd’hui, Cette semaine (sept jours suivants), Plus tard selon le calendrier local.
  Quand le prochain épisode enregistré est passé ou déjà vu, À venir, « Bientôt disponible » et les rappels lisent la
  prochaine date connue de la saison (`USR-2026-12-29-001`, #1237) : une série vue à jour ne disparaît jamais entre
  deux sorties datées. Une série synchronisée le jour d'une sortie est relue une seule fois le lendemain.
  L’historique mixte est paginé par dix. Les sections vides disparaissent et les états chargement,
  cache hors ligne et synchronisation restent explicites. Les films affichent six billets puis Voir en liste, avec pagination par douze ; toucher le tampon Vu annule le marquage.
- **SEENIT-PROFILE-001** — Moi en page unique ([dossier](../design/refonte-moi-films-explorer-2026-11-11.md), #942).
  Plus d'onglets Ma liste / Chiffres / Mon année : la carte « Ton année » (total, épisodes, films, douze
  barres chiffrées, mois en cours et record distingués), la ligne des séries laissées en route puis Ma liste.
  Ma liste filtre Tout · Séries · Films, montre En cours, Films à voir et Favoris en étagères (gabarit de
  carte habituel, titre blanc sur une ligne, badge SÉRIE indigo ou FILM rose) et une ligne par autre section ;
  « Tout voir » ou une ligne ouvre la grille complète. Mes chiffres, Mon année, Séries laissées en route et
  une section s'ouvrent comme des pages avec retour ; le retour rend la même position de défilement.
  Avec trois sections ou moins (filtre Films : à voir et vus), toutes défilent en étagère ; la première carte
  d'une étagère s'aligne sur la marge de 16 px du titre.
- **SEENIT-PROFILE-002** — Devenir des séries commencées, calculé par une seule fonction partagée par Moi,
  Mes chiffres, Mon année et l'écran dédié : abandonnée (statut), terminée (statut ou série finie à jour),
  en pause (un épisode encore regardable et aucun épisode vu depuis 60 jours, `seriesPause` comme
  l'accueil), en cours sinon ; les séries archivées ni finies ni abandonnées et les séries jamais commencées sont exclues.
  L'écran « Séries laissées en route » montre le constat (heures déjà passées, épisode médian de
  décrochage), « Où tu décroches » (avant l'épisode 3, en saison 1, en saison 2, saison 3 et après), les
  séries à trois épisodes ou moins de la fin, celles en pause puis abandonnées ; la phrase de survie au-delà
  de la saison 1 n'apparaît qu'à partir de dix séries comparables. Aucun bloc vide, aucune animation.
  Toucher une série ouvre sa fiche par son identifiant TMDB ; sans série en pause ni abandonnée, l'accès reste
  ouvert dès qu'une série est presque finie (Moi, Mes chiffres, Mon année).
- **SEENIT-PROFILE-003** — Mes chiffres : cadran des douze mois (valeur et mois en trois ou quatre lettres,
  détail du mois au toucher, retour au total), rythme hebdomadaire sur 28 jours et sa variation quand chaque
  fenêtre compte dix visionnages, journée type médiane, jours d'affilée (en cours et record), douze semaines
  glissantes chiffrées, au plus trois constats nets (rythme ±10 %, part des films et genre ±10 points sur 60
  jours contre les 120 précédents), part séries/films et quatre genres au temps avec tendance sur 90 jours,
  semaine en huit tranches de trois heures, six plateformes en part du temps sans ligne « Autres » et la part
  sans plateforme connue à part, résumé des séries laissées en route, réactions dès dix épisodes notés,
  têtes d'affiche (trois premiers rôles des titres vus, au temps de visionnage, repli sur les acteurs
  fréquents) et badges à niveaux (paliers de la carte fonctionnelle, anneau vers le palier suivant).
  Le vocabulaire parle de jours, jamais de soirs, faute d'heure prouvée pour tous les visionnages.
  Retour terrain v1.4.291 : marquer Vu dans l'app date le geste, pas le visionnage ; dès vingt lectures Plex
  à l'heure réelle dans l'année, « Quand tu regardes » ne compte qu'elles, sinon il annonce montrer l'heure
  des Vu. Les têtes d'affiche (cinq au plus) sont classées par nombre de titres puis par temps, et une
  personne n'entre que si elle apporte une série ou un film encore absent du classement. Les badges ne
  s'animent pas ; une étiquette de plateforme ne se coupe qu'entre deux mots. Retour v1.4.293 : toucher un
  secteur du cadran ouvre son mois comme son étiquette ; le secteur choisi, détaché et en plein rebond, ne passe
  jamais sous l'étiquette de son mois, qui ne grossit pas.
  Retour v1.4.294 : par défaut le cadran couvre les douze derniers mois glissants (chaque mois à sa place
  calendaire, le détail nomme l'année d'un mois de l'an passé) et le sélecteur propose « 12 derniers mois » puis
  les années ; sous les douze semaines des tendances, le mois apparaît sous la première semaine qui y commence.
  Retour v1.4.306 : le cadran s'ouvre sur le mois en cours (détail au centre, secteur détaché), un toucher sur le
  centre ou sur ce mois revient au total ; sur une année passée il s'ouvre sur le total. Le compteur du centre
  s'écrit directement dans le nœud (aucun rendu du cadran par image) et plus aucune animation SVG ne tourne en
  continu : l'ouverture de Mes chiffres restait saccadée sur téléphone.
  Retour v1.4.307 : changer de mois saccadait encore sur téléphone ; le fond du cadran ne bouge plus que par un fondu
  d'opacité et le secteur choisi (qui sort du fond) comme celui qu'on quitte (qui revient en place en s'estompant)
  sont de petits calques glissés par `transform`, sans transition SVG repeinte à chaque image.
  Retour v1.4.308 : à l'ouverture de Mes chiffres le compteur restait figé puis sautait, parce que toute la page
  (calculs et rendu de chaque bloc, réconciliation des statistiques) se montait pendant l'introduction du cadran ;
  le cadran se monte seul et les blocs suivants arrivent par paliers une fois l'introduction finie (repères et
  tendances, puis genres et rendez-vous, créneaux et plateformes, séries laissées en route et réactions, enfin têtes
  d'affiche et badges), sans changer leur contenu.
- **SEENIT-PROFILE-004** — Mon année : titre « L'année X, puis Y » d'après les séries les plus regardées,
  calendrier jour par jour (quatre niveaux, journée record), mois record, plus longue suite de jours, plus
  gros marathon d'une série en un jour et plus longue pause, « Ton année en séries » (série la plus
  regardée de chaque mois avec affiche et étiquette tirée des données, jamais de film ni de note, six mois
  puis le reste à la demande), films ou séries mois par mois et un constat si la part des films bascule de
  dix points, devenir des séries de l'année, top cinq au temps (affiche, barre relative au premier, heures,
  épisodes et part du temps séries) et « Et maintenant ». Retour v1.4.297 : toucher une série de « Ton année en séries » ou du top, comme un rendez-vous
  de Mes chiffres, ouvre sa fiche.
- **SEENIT-PROFILE-005** — Mes chiffres et Mon année s'animent une seule fois à l'entrée de chaque bloc dans
  l'écran (IntersectionObserver, seuil 0,12) : apparition, barres et colonnes qui poussent, surgissement,
  secteurs du cadran depuis le centre et total compté par `requestAnimationFrame`, lueur douce ou reflet sur
  l'élément fort de chaque section. Toutes les animations portent sur `transform` et `opacity` (les lueurs
  sont des calques à ombre fixe dont seule l'opacité varie ; les anneaux de badge surgissent au lieu d'être
  tracés). En mouvement réduit tout s'affiche dans son état final ; Séries laissées en route et l'accueil
  n'ajoutent aucune animation.
- **SEENIT-PROFILE-006** — Chiffres par période depuis l'inscription (retour terrain v1.4.292, #942). Mes
  chiffres, Mon année et la carte « Ton année » de Moi lisent une seule portée de visionnages réels : rien avant
  le jour de création du compte (ou le jour du premier import s'il est postérieur et qu'aucun Vu marqué dans l'app ne le
  précède : bibliothèque chargée, l'historique Plex daté d'avant n'est pas de la vie SeenIt ; sinon c'est un
  rattrapage tardif et l'historique antérieur reste compté) et aucune journée d'import de plus de 24 h ni aucun
  visionnage étiqueté `importedFrom: 'tvtime'` (posé par l'import CSV TV Time). Retour v1.4.294 : un rattrapage
  (trois épisodes ou plus d'une même série marqués à moins de cinq minutes d'écart, jamais les films) reste un
  visionnage compté dans les heures, mois, tendances, top et genres ; il ne fait jamais de marathon, de journée
  record, de case de calendrier, de jour d'affilée, de journée type ni d'heure de « Quand tu regardes ». « Tes
  rendez-vous » met en valeur au plus trois séries suivies au moins quatre semaines d'affilée jusqu'à cette semaine
  ou la précédente, à trois épisodes par semaine au plus, avec le jour dominant (60 %) et « soir » si les heures
  connues tombent entre 18 h et 2 h. Les totaux (épisodes, films, badges de volume) comptent tout ; une
  note indique la date d'inscription et le nombre d'épisodes marqués d'un coup écartés. Une série finie compte
  comme terminée même archivée, et la fin d'une série se lit aussi dans son statut TMDB.
- **SEENIT-PROFILE-007** — Origine de chaque visionnage (retour terrain v1.4.294, #942). Toute écriture d'un
  `episodeRecords[clé]` vu pose `source` : `tvtime` (import CSV TV Time), `seenit` (Vu marqué dans l'app :
  bouton, fiche, épisode, saison ou série), `plex` (lecture synchronisée, avec `plexImported` conservé) ou
  `jellyfin` (`SEENIT-JELLYFIN-002`), que le menu de l'historique nomme « lu sur Plex » ou « lu sur Jellyfin ». Les
  anciens enregistrements restent lus : `plexImported` vaut Plex, `importedFrom: 'tvtime'` vaut TV Time, sans
  étiquette l'origine est inconnue ; aucune migration n'étiquette l'historique. Les chiffres par période excluent
  `tvtime`, et « Quand tu regardes » prend l'heure réelle de `plex` et de `jellyfin`.
  Retour v1.4.306 : l'import TV Time date chaque Vu par la date de l'export (`watch_date` d'abord — horodatage en secondes,
  millisecondes ou microsecondes —, puis `watched_at`, `seen_at`, `created_at` ou `date` ; la lecture la plus récente d'une
  même clé) et ne prend l'instant de l'import qu'à défaut. Un film importé est un
  Vu complet : clé `movie` (jamais `1x1`) et enregistrement `tvtime` ; un film déjà présent reçoit la clé et
  l'enregistrement manquants, plus jamais un simple `status: 'completed'`. Un enregistrement existant n'est pas écrasé.
- **SEENIT-PROFILE-008** — Films et épisodes revus (retour de Ludo, choix « Oui, films et épisodes » de Julian du 26/12,
  #1234). `episodeRecords[clé]` garde le visionnage courant, le plus récent ; les autres vivent dans
  `pastViewings[clé]` de la fiche, hors progression. Aucune migration : le champ n'existe que pour un titre revu.
  - **Plex et Jellyfin.** Une lecture datée d'un titre déjà vu, plus récente que le visionnage courant, ajoute un
    visionnage et s'annonce « Revu ». Deux dates à 12 h d'écart ou moins (36 h si l'heure est inconnue) sont la même
    séance : une synchro relancée ou deux lecteurs n'ajoutent rien. Une lecture plus ancienne que le Vu est ambiguë
    (Vu marqué après coup) : elle ne compte qu'entre deux lignes de l'historique Plex. Chez Plex, seule une ligne
    d'historique de lecture prouve un revisionnage, jamais `lastViewedAt` ni une datation seule. Jellyfin ne donne que la
    dernière lecture : ses revisionnages d'avant ne se retrouvent pas. Un visionnage courant venu d'ailleurs que Plex
    n'appartient plus à Plex (`SEENIT-PLEX-006`).
  - **À la main.** « Ajouter un visionnage », dans le menu de l'historique, compte le titre une fois de plus, à l'instant ;
    la date se change ensuite. Une ligne parmi plusieurs se retire seule (« Retirer ce visionnage ») et le titre reste
    vu. Une lecture synchronisée retirée ou redatée reste connue (`removed`) et ne revient pas. Tout s'annule.
  - **« Revoir la série »** remet la progression à zéro et garde les visionnages faits. Une ancienne lecture ne remet
    pas un épisode vu ; une nouvelle, si.
  - **Chiffres.** Chaque visionnage daté compte dans l'historique et le temps de visionnage ; un film ou un épisode revu
    ne compte qu'une fois par période dans les nombres de films et d'épisodes. « Remettre dans À voir » efface tout ;
    « non vu » depuis une fiche ne retire que le visionnage courant.
- **SEENIT-UX-023** — Statut de diffusion de la fiche série (régression de la refonte des fiches, #942). La
  pastille de statut ouvre la rangée de pastilles : En diffusion et la date du prochain épisode quand il appartient
  à la saison en cours, Renouvelée et la saison suivante datée (ou annoncée), En cours sans date annoncée, En
  production, Prévue, Terminée ou Annulée. Le cache des fiches garde le dernier et le prochain épisode diffusés
  pour que le statut s'affiche hors ligne.
- **SEENIT-UX-022** — Films à voir ([handoff](../design/refonte-moi-films-explorer-2026-11-11.md), #942).
  En liste horizontale, l'affiche fait 88 × 132 px (2:3) et porte le logo du diffuseur ; la ligne de texte du diffuseur disparaît.
  Trois tris remplacent la mention « Ajouts les plus récents » : Récents (défaut, ordre d'ajout de
  `SEENIT-UX-016`), Mieux notés (note TMDB décroissante, film sans note en dernier ; les notes manquantes
  sont lues dans le cache disque puis chez TMDB, deux à la fois) et Chez moi (films disponibles sur une
  plateforme choisie du compte ou sur son Plex ; sans plateforme choisie, seul le Plex compte ; les
  diffuseurs inconnus ou périmés sont rechargés en un lot groupé). Au-dessus des billets, dans les deux présentations, la carte « À l'affiche » tire au
  hasard un film parmi les dix mieux notés de la liste, sortis et non vus ; elle disparaît sous trois films
  éligibles, ne parle jamais de « ce soir » et reste stable jusqu'au prochain tirage demandé. Chaque billet
  montre la note sur l'affiche et « durée · genre » ; aucun titre, accroche acteur ni diffuseur n'est coupé
  (le billet horizontal mesure au moins 150 px, la hauteur de la carte série).
  Un film dont la date de sortie est future affiche « sortie dans N j » et n'a aucun bouton Vu ; une date
  inconnue vaut sortie. Un film en salle affiche « au cinéma » et sa durée au lieu d'une heure de fin ; la
  preuve détaillée des sorties françaises est conservée dans l'instantané de détails (schéma 3) et un film
  sorti depuis moins de 120 jours qui ne l'a pas encore est rechargé une fois.
- **SEENIT-UX-016** — Les cartes 8f et les tickets films réutilisent les écritures réversibles existantes.
  La séparation des groupes et leur présentation suivent désormais `SEENIT-UX-018`.
  Un Vu abouti anime l'épisode quitté, la nouvelle reprise réelle, le segment et un tampon SeenIt ;
  à jour permet le retour du dernier épisode explicitement marqué dans la session, avec Annuler.
  Une écriture Firestore encore en attente reste en cours, sans faux échec ni rollback local sur
  délai arbitraire ; seul son rejet définitif restaure l'état antérieur. Le succès attend son acquittement :
  l'anneau du bouton démarre dès le tap pendant que l'écriture part, mais le tampon et la nouvelle reprise
  n'apparaissent qu'après l'acquittement ; un rejet définitif annule l'anneau et affiche l'erreur.
  Les films sont des billets en carrousel affiche ou liste horizontale : fin depuis Maintenant,
  actualisée chaque minute et orange après minuit ; sans durée, aucune fin inventée. Le tri visible par ajout récent puis identité est stable pendant l’enrichissement et la navigation ; une coche conserve sa place pendant la session. Déchirure, état vu persistant et
  recollement suivent les écritures métier réversibles existantes. Carrousel de six films puis liste paginée par douze.
  Cibles >=44 px, clavier, annonces live et
  reduced-motion sont communs PWA/APK ; identité, preuve de diffusion et diffuseur ne sont pas réinventés.
- **SEENIT-UX-015** — L'historique mélange films et épisodes dans une seule liste compacte v3,
  sans en-têtes de date ni progression. Chaque ligne (minimum 76 px) contient une vignette 92×52,
  le titre or, le code épisode blanc et la date courte (ou « ce soir » aujourd’hui), puis le titre
  d’épisode sur deux lignes maximum ; un film n’affiche ni code, ni année, ni mention Film.
  La pastille SeenIt or 26 px est décorative dans une cible d’actions 44 px. Dix lignes puis « Voir plus »
  avec le nombre restant. L’heure réellement connue reste accessible dans le libellé ; une date seule
  ou un repli legacy ne crée jamais une heure. « Hier » suit le calendrier local, y compris au
  changement d'heure. Le still de l’épisode et le backdrop du film utilisent leurs identités
  exactes et les enrichissements passifs bornés existants. Aucune collection n’est demandée pour
  une progression retirée. La pastille est un repère vu, l’heure reste dans le libellé accessible ;
  un tap ouvre l'épisode ou le film ; la pastille, l'appui long ou le clavier ouvrent un menu ancré
  sous la ligne, encadrée d'or (maquette « 9 · Historique : actions » validée le 07/11, plus de feuille
  du bas) : Changer la date ou l'heure (avec la date courante, « Aujourd'hui à 07:41 »), Revoir
  (ouvre le lecteur), Ajouter un visionnage (`SEENIT-PROFILE-008`), Ouvrir la série, puis, séparé et en rose, Marquer non vu. La date se change dans le menu
  (Aujourd'hui, Hier, Avant-hier, Autre jour ; heure par pas de 15 min, vide = inconnue) et
  Enregistrer propose Annuler. Marquer non vu n'ouvre plus de confirmation : la ligne disparaît et le
  toast d'épisode « Retiré de l'historique » propose Annuler, qui restaure la date exacte ; la
  correction de date préserve les métadonnées. Revoir réutilise le diffuseur/cache déjà résolu, sans requête fournisseur directe.
  Les épisodes présents sous des clés legacy sont normalisés par saison/épisode sans doublon ;
  une preuve explicitement retirée de seenEpisodes ne réapparaît pas depuis un record orphelin.
- **SEENIT-UX-012** — Un dialogue nommé utilise une pile commune : Échap, Retour Android et appui
  sur l'onglet actif ferment un seul niveau. Le focus reste contenu puis revient au déclencheur ;
  le fond est inerte et une confirmation destructive focalise Garder/Annuler. Les portails sont
  indépendants des stacking contexts des écrans. Les en-têtes racine, fiche et dialogue gardent
  leurs variantes et respectent les safe areas ; les dialogues suivent le viewport visuel du clavier.

- **SEENIT-UX-013** — Les vidéos TMDB sont parcourues par identité YouTube exacte, nom réel et type
  (bande-annonce, teaser, extrait). Les trailers officiels sont privilégiés sans supprimer les autres
  vidéos ni une variante explicitement qualifiée. VF, VOSTFR et VO exigent un libellé source explicite,
  non contradictoire ; `iso_639_1` seul affiche une langue, jamais un doublage ou des sous-titres.
  VOST seul ne prouve pas des sous-titres français et une préférence YouTube ne prouve aucune piste.
  Sans preuve, le nom réel ou un libellé neutre est conservé. Le nom courant et une seule ligne
  type/langue restent lisibles dans l'en-tête ; lorsqu'il existe plusieurs vidéos, leur sélecteur reste
  sur une ligne dédiée au lieu de remplacer la barre supérieure. Sur téléphone Android, l'ouverture du
  lecteur reste dans la modal normale en portrait et ne demande ni immersion ni paysage. Le bouton SeenIt
  « Plein écran » déclenche ensuite, sur action explicite, l'immersion native et le paysage ;
  fermeture/Retour restaure les barres système, l'orientation et la fiche existante, y compris après une
  fermeture pendant l'ouverture. La PWA suit la même séquence : modal normale à l'ouverture, puis vrai
  plein écran et paysage seulement après action utilisateur lorsque les API navigateur le permettent ;
  tout refus laisse le lecteur utilisable. Le desktop conserve la modal normale. Aucun changement
  d'identité média ni de position de la fiche n'est introduit. Sur Android, le plein écran passe toujours
  par le bridge natif (la WebView Capacitor referme le plein écran Web) : il masque les barres système
  sur tout appareil, mais n'impose le paysage qu'aux téléphones (plus petit côté < 600 dp) ; une tablette
  ou un grand pliable garde son orientation, qui n'est pas modifiée à la sortie. Le bridge indique s'il a
  réellement appliqué l'immersion et le rendu immersif de la modal suit cette réponse, jamais la seule
  plateforme (#672).
- **SEENIT-UX-020** — Règles visuelles durables du 06/11/2026 (`USR-2026-11-06-002`, `USR-2026-11-06-003`,
  et `USR-2026-11-08-001` pour le logo Télécharger : une flèche dans un cercle, celle du contrôle d'épisode du
  mode téléchargement, sur toute la fonction — onglet de navigation, fiches série et film, menu ⋮, onglet
  Télécharger, popup et réglages ; l'icône de mise à jour de l'application, autre action, n'en fait pas partie ;
  détail dans `docs/specifications/ux-reference.md` §9). Tout titre de film ou de série s'affiche en or
  `#F2C36B` sur toutes les surfaces PWA/APK (cartes, grilles, listes, rails, fiches, téléchargements,
  notifications in-app), y compris une fois lu ; les titres d'épisode, personnes, personnages, noms de
  releases et notifications système Android en sont exclus. Exception voulue par le propriétaire le
  07/11 (`USR-2026-11-07-001`) : dans les résultats de recherche, les titres restent clairs (blancs) et
  seul le terme cherché est en or ; de même, dans la frise de saga (`USR-2026-11-07-002`), seul le film
  affiché a son titre en or. Toute pagination progressive réutilise `HomeLoadMore`
  (pastille de liste ou tuile de fin de carrousel, trois prochaines vignettes, « Afficher N de plus » /
  « Afficher les N » / « Afficher la dernière » et « X en attente », compteur montré seulement quand le
  libellé annonce un lot : « Afficher les 46 » ne répète pas « 46 en attente », retour terrain du 08/11) ;
  aucun bouton texte de pagination séparé. **État : livrée (#874, #873).** Le jeton `--seenit-media-title` (classe `seenit-media-title`)
  porte l'or des titres sur toutes les surfaces média, et le composant `LoadMore`, dont `HomeLoadMore`
  est la forme de l'accueil, est le seul contrôle de pagination, avec « Réduire » en action secondaire
  quand une liste se replie. Une nouvelle surface reprend ce jeton et ce composant ; une surface non
  conforme est un écart, jamais une règle alternative.

## 10. Performance et résilience

- Les appels indépendants sont parallélisés, mais les mutations destructrices restent
  séquentielles et idempotentes.
- Les gros caches sont remplacés par une écriture atomique et partitionnés par UID.
- Les requêtes possèdent des timeouts bornés et distinguent erreur transitoire, absence
  définitive et résultat vide.
- **SEENIT-SECURITY-004** — La PWA canonique applique des en-têtes HTTP de sécurité explicites :
  CSP, `X-Content-Type-Options`, `X-Frame-Options`, Referrer Policy, Permissions Policy et COOP
  compatible avec la popup Google Auth ; HSTS est ajouté en production. La CSP n'autorise l'exécution
  de scripts distants que pour les surfaces Google/Firebase requises. Les exceptions plus larges sont
  documentées et bornées par type de ressource : styles/fonts Google, images/médias HTTPS pour TMDB,
  Plex et avatars, `connect-src https:` pour les endpoints Firebase/TMDB et surtout les serveurs Plex
  HTTPS configurés dynamiquement par utilisateur, et frames Firebase Auth/YouTube pour connexion et
  bandes-annonces. `unsafe-eval` et WebSocket ne sont permis qu'en développement Vite.
  Le service worker PWA est unique pour cache applicatif et FCM : son enregistrement passe par un helper
  idempotent, force `updateViaCache: none`, relance un contrôle de mise à jour une fois par session et
  reste désactivé dans la WebView Capacitor. Sa réponse est `no-store`, porte une CSP dédiée autorisant
  uniquement les scripts Firebase compat épinglés sur `www.gstatic.com`, et aucune route `/api/` ni
  origine distante n'est interceptée par son cache. Les détails et justifications sont maintenus dans
  `docs/security/pwa-http-security.md`.
- **SEENIT-COST-001** — Le runtime de production SeenIt vise une dépense GCP récurrente de 0,00 €.
  Le runtime Cloud Run, ses images et son staging Cloud Build sont en `europe-west1`, à côté de
  Firestore `default` (`eur3`) : aucune ressource SeenIt ne tourne aux États-Unis. L'origine canonique est
  l'URL personnalisée `https://seenit.cloud.run` ; `seenit.ai.studio`, gérée par AI Studio et liée à
  `us-west1`, ne peut pas suivre la migration.
  Firestore applicatif reste exclusivement sur la base `default`, seule base qui doit porter le quota gratuit ;
  aucune base nommée AI Studio n'est une dépendance applicative. Si le quota gratuit appartient à une base
  nommée, la remédiation conserve l’identité `default` : export complet, restauration de répétition et digests
  équivalents avant suppression, recréation en `eur3` Standard avec `freeTier=true`, réimport puis restauration
  des règles et de Delete Protection. Les exports de rollback utilisent des buckets dédiés proches des bases,
  non publics et munis d’une expiration bornée afin de ne pas recréer un coût de stockage durable. Le déploiement Cloud Run canonique force
  `minScale=0`, borne `maxScale=2`, conserve la facturation CPU liée aux requêtes et retire tout VPC
  connector / Direct VPC hérité tant qu'aucune dépendance privée explicitement validée ne l'exige.
  Après promotion et smoke production, les images Artifact Registry du package `seenit-app` et les
  archives source du bucket Cloud Build sont traitées comme des artefacts régénérables et purgées via
  un build sans source ; Cloud Run conserve sa copie importée de l'image déployée. L'archive source est
  stagée dans un bucket de la région du build (pas de réplication multi-région). Cloud Run ne compressant
  pas les réponses, le serveur sert en gzip toute réponse JSON `/api` d'au moins 1 Kio et les assets texte
  hashés du frontend aux clients qui l'acceptent, sans jamais recompresser une réponse déjà encodée. Un budget reste une
  alerte et jamais un hard cap. Toute migration de région exige d'abord la preuve de la localisation
  Firestore afin de ne pas déplacer le coût vers du trafic inter-région. Tant que le listener temps réel
  de la bibliothèque est actif, le cycle normal login/focus/synchronisation ne lance aucun refetch complet
  redondant de la collection `shows` ; les lectures serveur complètes restent réservées aux parcours
  explicitement autoritatifs ou de récupération. Les documents de réglages suivis par `onSnapshot`
  n'effectuent pas en parallèle un `getDoc` initial sur la même référence : le snapshot initial hydrate
  le store à lui seul. Chaque appareil estime ses lectures Firestore servies par le serveur, par source et par
  jour de quota (minuit, heure du Pacifique) : un listener compte en entier son premier instantané serveur après
  le cache (relecture refacturée après 30 minutes de déconnexion), puis les seuls documents modifiés ; une
  lecture ponctuelle compte ses documents. À 20 000 lectures, le journal local signale les sources ; à 40 000,
  sous le quota gratuit de 50 000, les synchronisations automatiques (métadonnées et Plex) s'arrêtent jusqu'au
  jour de quota suivant et l'événement remonte à l'auditeur de journaux. Les actions de l'utilisateur et les
  listeners restent actifs. Les coûts courants sont suivis par l'audit FinOps et une dérive non nulle bloque
  la clôture de #23. Après chaque déploiement runtime réussi, le workflow capture en lecture seule
  l'inventaire Firestore, Storage, Cloud SQL, Artifact Registry et Cloud Run ; une permission de lecture
  absente est signalée sans transformer l'inventaire en action destructive. Toutes les six heures,
  l'auditeur lecture seule agrège aussi les journaux de requêtes Cloud Run par famille de route et
  volume de réponse. Les URL, paramètres, identifiants et logs bruts sont supprimés avant archivage ;
  seul l'agrégat FinOps est conservé assez longtemps pour comparer sept jours puis une période complète.
  Les réponses JSON volumineuses de synchronisation Plex utilisent `gzip` quand le client l'accepte,
  tout en conservant un chemin non compressé pour les clients qui annoncent `identity`.
- Le bundle initial doit conserver le découpage paresseux des écrans privés. Toute hausse
  significative doit être expliquée dans la livraison.

## 11. Sécurité opérationnelle

- **SEENIT-SECURITY-003** — Avant toute persistance ou export de log, les champs sensibles et les
  secrets reconnaissables dans les chaînes sont masqués. La profondeur, la taille et le nombre
  d'éléments sérialisés sont bornés. Un export Cloud Logging / Admin Activity susceptible de contenir
  une configuration Cloud Run n'est jamais conservé ni partagé brut : toutes les valeurs de
  `containers[].env[]` sont supprimées par le redactor versionné avant écriture partageable. La
  préparation d'une nouvelle révision Cloud Run retire les variables secrètes historiques devenues
  inutiles, remplace TMDB/TVDB par des `secretKeyRef`, supprime tout `GITHUB_PAT` hérité en clair
  et refuse toute autre variable au nom sensible encore portée par `value:`. Une référence Secret
  Manager reste autorisée. Les inventaires runtime ne contiennent que le nom et le type de source,
  jamais la valeur.
- **SEENIT-SECURITY-005** — Le secret des webhooks Sonarr/Radarr n'est jamais écrit dans
  `users/{uid}/settings/downloadWebhooks`, lisible par le client (#1165, audit Firestore du 20/12/2026). Il vit
  dans le document serveur `downloadWebhookEndpoints/{endpointId}` (refusé au client par les règles), à côté de
  `secretHash` qui sert seul à vérifier les appels entrants ; `/api/webhooks/config` le renvoie à son seul
  propriétaire authentifié. Un ancien `secret` trouvé dans `settings` est recopié dans l'endpoint puis effacé à la
  première lecture de la configuration ; une rotation crée un nouvel endpoint et efface le champ. L'URL et le
  secret affichés à l'utilisateur ne changent pas.
- **SEENIT-SECURITY-006** — Les clés Sonarr, Radarr et C411 et le mot de passe qBittorrent restent liés au
  compte dans `users/{uid}/settings/downloadConfig`, mais n'y sont jamais en clair (#1164, audit Firestore du
  20/12/2026). Le backend les scelle en AES-256-GCM avec une clé de 32 octets fournie par Secret Manager
  (`SETTINGS_ENCRYPTION_KEY`, injectée par référence dans Cloud Run) ; l'UID, le document et le champ sont liés
  comme données associées, si bien qu'une valeur copiée vers un autre compte ou un autre champ ne s'ouvre pas.
  Un hachage est exclu : l'appareil appelle ces services directement et a besoin de la valeur d'origine.
  L'appareil n'écrit jamais ces champs : il enregistre le reste du document puis confie les secrets à
  `PUT /api/settings/download-config/secrets`, et lit leurs valeurs en clair par
  `GET /api/settings/download-config/secrets`, réservé au propriétaire authentifié. Les règles Firestore refusent
  toute création ou modification directe de ces quatre champs par un client, ancien APK compris. Une valeur héritée en clair
  est scellée à la première lecture. Sans clé côté serveur, l'API répond 503 et aucun chiffré n'est jamais rendu
  comme clé utilisable. La clé C411, utilisée par le seul backend, est lue scellée. Une fuite de la base ou d'une
  sauvegarde ne livre donc aucun secret ; une session valide du compte peut toujours les obtenir par l'API.
- **SEENIT-SECURITY-007** — Le jeton Plex du compte (`users/{uid}/settings/plex.authToken`) suit la même règle
  que SEENIT-SECURITY-006 (#1164, audit Firestore du 20/12/2026) : le backend le scelle (données associées UID,
  `plex`, `authToken`) via `PUT /api/settings/plex/token` et le révèle à son seul propriétaire par
  `GET /api/settings/plex/token`, qui scelle aussi un jeton hérité en clair. À côté, `authTokenId` porte une
  empreinte SHA-256 non secrète du jeton : chaque appareil compare son jeton local à cette empreinte, sans
  déchiffrer, pour la réconciliation et la révocation de SEENIT-PLEX-004, et ne demande le jeton au backend qu'en
  cas d'écart. Un chiffré n'est jamais pris pour un jeton. Les règles refusent toute écriture client de
  `authToken` et `authTokenId` ; la suppression du document (« Déconnecter Plex ») reste permise.
- **SEENIT-SECURITY-008** — Le jeton Jellyfin (`users/{uid}/settings/jellyfin.accessToken`) est scellé comme celui de
  Plex (`SEENIT-SECURITY-007`) par `PUT /api/settings/jellyfin/token`, qui valide l'adresse et les identifiants reçus et
  remplace tout le document, et révélé à son seul propriétaire par `GET /api/settings/jellyfin/token`. L'appareil ne le
  garde jamais : chaque synchro le demande puis l'oublie. `accessTokenId` en porte l'empreinte ; chaque transaction qui
  écrit la bibliothèque la relit, si bien qu'une déconnexion ou une reconnexion concurrente arrête la synchro. Les règles
  refusent toute écriture client de ces deux champs ; la suppression du document reste permise.
- **SEENIT-OBSERVABILITY-001** — Le backend peut émettre des événements opérationnels JSON à code
  stable, sans message libre ni donnée utilisateur. Un lot CI périodique peut transformer uniquement
  les anomalies appartenant à une allowlist haute confiance en issues GitHub : il applique une
  redaction défensive, un seuil par fingerprint déterministe, la déduplication avec les issues
  ouvertes, un cooldown et un plafond global. Le mode par défaut est `dry-run`, `off` coupe
  immédiatement toute écriture GitHub sans couper les logs, et une panne de la source ou de GitHub
  n'affecte jamais le backend. Les warnings backend explicitement catalogués suivent le même contrat et
  ne deviennent candidats qu’après répétition. Une sélection allowlistée d’échecs PWA/APK peut alimenter
  le même auditeur uniquement sous forme de compteurs locaux agrégés `code + count` : aucun upload
  individuel, aucun message libre, aucun UID, aucun polling et au plus un flush opportuniste toutes les
  trente minutes lorsqu’un appel API authentifié a déjà lieu. Un code warning structuré inconnu reste
  report-only sauf s’il apparaît dans deux fenêtres consécutives de six heures avec au moins huit
  occurrences cumulées : il peut alors ouvrir une unique issue de qualification, sans contexte libre.
  Les événements non autorisés restent dans le rapport redigé ; aucune issue n'est fermée automatiquement.
  En mode live, le workflow surveille aussi sa propre santé : perte WIF/Cloud Logging, source agrégée
  indisponible ou moteur d'audit en échec ouvre/enrichit une issue P1 unique à partir d'états techniques
  allowlistés, sans lire ni exporter de log brut. Le compte de lecture dédié réutilise le
  provider WIF canonique déjà administré pour GitHub Actions : son bootstrap cible explicitement le
  projet SeenIt et ne tente jamais de recréer le pool ou le provider partagé après un échec de lecture.
  Le même batch peut collecter des diagnostics de performance explicitement allowlistés en **report-only**.
  Pour `TMDB_REQUEST_CACHE_SUMMARY`, seuls les deltas de compteurs par famille sont archivés ; les
  snapshots bruts et identifiants d'instance servent uniquement au calcul temporaire puis sont supprimés.
  Ces diagnostics ne peuvent ni créer ni enrichir automatiquement une issue GitHub.
- Les clés TMDB et TVDB restent exclusivement côté backend et sont injectées depuis Secret Manager.
  OMDb et `OMDB_API_KEY` ne font plus partie du runtime ni du déploiement SeenIt.
- Depuis que le dépôt est privé (01/12/2026), `GITHUB_PAT` (jeton en lecture seule sur
  `julfou7/seenit-app`) est lui aussi injecté par référence Secret Manager (`GITHUB_PAT`, version
  `latest`) ; une valeur en clair héritée reste retirée. Le secret doit exister avant le déploiement.
- La clé PKCS12 `seenit`, générée hors dépôt et matérialisée depuis GitHub Secrets, est l'unique clé
  de signature opérationnelle. Ses octets, son alias, son type et son certificat sont verrouillés par
  le contrat ; les mots de passe ne sont jamais stockés dans Git, la SPEC, les issues ou les logs.
  La fenêtre de rollback historique a été fermée après validation terrain de `v1.4.112` : l'ancien
  secret GitHub et l'ancien client OAuth Android ne font plus partie des actifs opérationnels.
- Les logs de production ne contiennent jamais jeton Firebase, Plex, C411, clé *Arr/qBittorrent,
  secret webhook, SID ou payload personnel complet.

## 12. Versionnement et déploiement

- **SEENIT-RELEASE-001** — Une publication APK incrémente le patch SemVer. Plusieurs commits
  applicatifs peuvent être regroupés sous une même candidate non publiée : le bump Android et
  `npm run version:sync` sont effectués une seule fois quand le lot est prêt. La même version apparaît
  dans `versionName`, `package.json`, la SPEC, le catalogue, le contrat Android,
  `CURRENT_APP_VERSION` et `X-Plex-Version`. `versionCode = major*100000 + minor*1000 + patch` et
  doit être strictement supérieur à la dernière release installable.
- **SEENIT-RELEASE-002** — La CI est un contrôleur, jamais un auteur de code : elle ne commit ni ne
  pousse sur `main`. Chaque push/PR exécute une validation rapide avec cache npm, tests et build. Un
  push sur `main` ne publie une APK que s'il porte une version préparée et non publiée (prochain patch) :
  après `Validate Change` vert dans ce même run, le job `Auto-release prepared APK` déclenche la release
  terrain avec les garde-fous du contrôleur #102 (SHA exact, immuabilité, aucun run actif) ; un commit
  portant `Release: complète` l'en exclut au profit de `/release-apk` (décision du 3/12/2026). Le contrat Android n'est exécuté sur un push que si le diff affecte
  l'APK. L'audit des dépendances de production est limité aux changements de dépendances, au contrôle
  périodique et aux releases. Le runtime natif Capacitor est également audité, même déclaré dans
  `devDependencies` : une alerte high/critical Android/iOS ou un rapport invalide bloque la livraison.
  L'audit natif est borné à 120 secondes ; une panne de processus, de registre ou de JSON reste
  bloquante et produit un diagnostic court sans URL, jeton ni contenu brut du registre (#728).
  Le parseur HTTP Express utilise une version corrigée de body-parser (branche 1.x : au moins
  1.20.9, GHSA-27r3-jxmh-p828). Le smoke du serveur construit vérifie que des octets résiduels
  après un corps compressé JSON ou formulaire ne terminent pas le processus.
  Les outils de génération d'assets ne sont pas assimilés au runtime embarqué. La construction Gradle, le smoke N → N+1 et la publication APK sont
  déclenchés explicitement depuis `main`. La release produit l'APK et son SHA-256 depuis le même
  commit ; le tag `vX.Y.Z` désigne exactement ce commit.
- **SEENIT-RELEASE-003** — Les notes publiques d'une version agrègent tous les commits compris entre
  le dernier tag SemVer strictement antérieur à la version courante et le commit publié. Un dernier
  commit détaillé ne peut jamais masquer les changements précédents de la même version. Si le tag de
  la version courante existe déjà lors d'une régénération, il est ignoré comme borne de départ afin de
  conserver la totalité de l'historique de cette version. Le rendu public utilise un seul titre
  `### 🛠️ Ce qui a été fait` et vise deux à cinq puces courtes, homogènes et orientées utilisateur :
  une phrase avec majuscule et ponctuation, formulée avec le vocabulaire visible dans l'application.
  Les changements liés sont regroupés ; les identifiants internes, fichiers, fonctions, caches,
  baselines, tests, CI, commits, PR et issues restent dans les preuves techniques. Chaque commit peut
  isoler ses phrases publiques dans `Changelog:` et ses détails dans `Détails techniques:` ; la valeur
  `Changelog: aucun` exclut explicitement un changement sans effet utilisateur. Le générateur et le
  validateur partagent une seule grammaire : texte sur la ligne `Changelog:`, puces, ou phrase sous
  l'en-tête jusqu'à la ligne vide, sans jamais publier les puces qui suivent cette phrase. Un bloc vide
  reste refusé, et le message prévu se vérifie avant toute écriture distante (`--message`).
- **SEENIT-RELEASE-004** — Une release APK publiée est immuable. Le garde compare la candidate à la
  dernière release officielle strictement antérieure et refuse une version régressive, incohérente ou
  dont le tag/release existe déjà. Une candidate **non publiée** peut recevoir plusieurs commits
  correctifs sans consommer un nouveau numéro ; seul un tag ou une release publiée rend le numéro
  définitivement consommé. Le garde s'exécute avant le build puis immédiatement avant publication.
  La validation/construction s'exécute avec des droits de lecture ; seul un job de publication
  dépendant possède `contents: write`. L'APK et son fichier `.sha256` forment un artefact indissociable,
  vérifié après construction et après transfert entre jobs. L'action de publication refuse tout
  écrasement et tout fichier manquant. Une correction d'une version déjà publiée utilise
  obligatoirement un nouveau patch.
- **SEENIT-RELEASE-005** — Une demande explicite de publication APK autorise l'agent à fusionner la
  candidate seulement avec un check requis issu d'un événement PR éligible. Le contrôleur prépare
  les huit surfaces puis confie l'ouverture de PR au connecteur propriétaire ; le workflow PR
  ne filtre pas ces surfaces. Un succès `workflow_dispatch` seul ne satisfait pas le ruleset.
  Cette règle corrige le refus de fusion #865 malgré le run vert 42075664015 (suivi #85).
  La publication conserve le contrôleur #102 et les protections sans bypass. La
  candidate prête et déclencher lui-même le workflow depuis `main`. Les voies sont essayées dans cet ordre : outil GitHub direct,
  `release:dispatch`/`gh`, puis interface GitHub Actions via navigateur authentifié contrôlable.
  L'absence de CLI ou de token shell ne justifie pas un renvoi vers un clic utilisateur si le navigateur
  est disponible. Avant chaque déclenchement, l'agent vérifie qu'aucun run du même SHA/version n'est
  déjà actif ; une intervention humaine n'est demandée qu'après échec réel des trois voies. Dès que le
  run exact est identifié, l'agent rend la main par défaut et la CI poursuit de manière autonome ; il
  n'effectue un suivi synchrone jusqu'à l'APK signé, son SHA-256 et la release immuable que sur demande
  explicite. Les lectures d'état sont bornées et espacées, jamais réalisées par une boucle de polls
  rapprochés. La notification Android confirme ensuite la disponibilité de la nouvelle version.
- Canal PWA : le déploiement Web peut être instantané et réversible côté hébergeur.
- Canal backend : une modification exclusivement serveur suit sa validation propre sans bump Android.
- Canal APK : une correction d'un binaire déjà publié, y compris un rollback logique, est toujours une
  nouvelle version avec `versionCode` supérieur. On ne remplace jamais silencieusement l'asset publié.
- Le canal personnel continue de publier `assembleDebug`, signé par la clé release PKCS12 `seenit`.
  `v1.4.112` est la baseline de cette identité ; toutes les versions suivantes s'installent sur place
  par-dessus la précédente avec la même signature.
- Les versions majeures/minor impliquent une décision produit ; les correctifs ordinaires d'une
  release APK incrémentent le patch.

### 12.1 Parcours de livraison proportionnés

- **SEENIT-QUALITY-006** — La CI classe automatiquement chaque diff en `light`, `backend` ou `apk`
  sans accepter de marqueur capable de forcer `light`. La documentation, les tests, `.github/**`,
  les scripts/outillages et les changements de pure copie UI peuvent suivre `light`. Le runtime
  serveur explicitement non embarqué par Capacitor, notamment `server.ts`, suit `backend`. Le frontend
  embarqué, Android, Capacitor, les dépendances, la configuration applicative et tout diff ambigu
  suivent `apk`. Un opérateur peut demander explicitement une release APK, jamais forcer `light`.
  Cette classification indique l'impact du changement, pas une publication : aucun push ne publie
  automatiquement une APK. Le doute conserve la classe `apk` sans contourner les validations critiques.

### Validation continue de référence

1. classification `light` / `backend` / `apk` ;
2. contrat de changement, SPEC, TypeScript et tests unitaires ;
3. contrat Android uniquement pour un diff `apk` ;
4. audit de dépendances uniquement si elles changent, périodiquement ou lors d'une release ;
5. build Web + serveur ;
6. aucune publication APK automatique.

### Release APK groupée de référence

1. regrouper les commits du lot sur `main` ;
2. quand le lot est prêt, bump Android une seule fois puis `npm run version:sync` ;
3. obtenir une validation continue verte ;
4. après demande explicite, laisser l'agent déclencher et suivre la release depuis `main` via l'une
   des trois voies canoniques, sans renvoyer prématurément l'utilisateur vers un clic manuel ;
5. matérialiser la clé release PKCS12 depuis les trois GitHub Secrets de signature, vérifier son empreinte et les invariants du contrat, exécuter `npm run test:android`, build Web, `npx cap sync android`, revalidation Android et Gradle ;
6. exécuter le smoke bloquant Android cible : N → N+1 sur place avec la même signature et conservation des données/session ; Android 12 optionnel/manual ou périodique ;
7. publication immuable GitHub de l'APK et du SHA-256 ;
8. validation terrain de la nouvelle APK.

Le détail opérationnel des triggers, classes et jobs est maintenu dans `docs/process/delivery.md`.

## 13. Contrat de développement et définition de terminé

- **SEENIT-QUALITY-001** — Toute modification comportementale ajoute ou adapte un test automatisé
  précis. La SPEC et le catalogue sont mis à jour lorsqu'une règle durable est créée/modifiée ou quand
  une zone sensible est touchée : sécurité/authentification, données/Firestore, identité média/Plex,
  identité APK/Firebase Android ou configuration native critique. Une correction locale ordinaire qui
  n'introduit aucune nouvelle règle durable ne crée pas artificiellement une exigence administrative.
  Une extraction structurelle d'un grand module conserve ses points d'entrée publics et ses frontières
  de chargement paresseux, interdit aux modules internes de réimporter leur façade et borne chaque
  module à 1 000 lignes. Une exception supérieure reste admise uniquement lorsqu'elle est documentée,
  justifiée par un invariant métier ou transactionnel et plafonnée par un TNR dédié.
  Les garde-fous transverses de l'issue #15 sont décrits dans
  `docs/specifications/quality-gates.json` : les parcours critiques sont connexion, bibliothèque, Plex,
  téléchargements, mise à jour et notifications, avec une preuve déterministe PWA/APK pour chacun et
  sans accès aux comptes Plex/Arr/qBittorrent personnels. Après chaque build canonique, le bundle est
  mesuré en gzip et bloque au-delà de 280 KiB pour l'entrypoint, 560 KiB pour le graphe JS initial,
  30 KiB pour le CSS initial ou 40 KiB pour un chunk lazy. Le smoke navigateur utilise le Chrome du
  runner sans dépendance Playwright/Puppeteer, coupe les origines externes, rend la vraie PWA en 360,
  412 et 1280 px, exige une cible de connexion d'au moins 44 CSS px, son atteignabilité au clavier et
  son exposition dans l'arbre d'accessibilité. Le service worker est testé en intégration pour
  installation/activation, fallback hors-ligne, clic de notification et exclusion stricte de `/api/`
  du cache. Le smoke Android N → N+1 existant bloque un cold start supérieur à 9 000 ms ou une reprise
  supérieure à 2 500 ms et vérifie via l'arbre d'accessibilité Android que la connexion est exposée et
  actionnable. Cette sonde automatisée ne remplace pas un contrôle humain TalkBack lorsqu'un changement
  UX à risque le justifie. Les rapports bundle/PWA et les rapports du smoke Android sont publiés comme
  artefacts CI ; une régression d'un seuil fait échouer la validation correspondante.
- **SEENIT-QUALITY-002** — Tout audit est conservé comme rapport daté et indexé, avec version,
  commit, périmètre et preuves. Chaque constat ouvert renvoie vers une issue GitHub portant une
  priorité, ou vers une décision de risque accepté justifiée ; aucun point ne reste uniquement dans
  une conversation.
- **SEENIT-QUALITY-003** — Toute demande utilisateur qui introduit ou modifie une règle durable de
  produit, UX, sécurité, plateforme ou développement est comparée à la SPEC. Si elle n'y figure pas,
  elle est ajoutée à la SPEC, au catalogue, aux tests et au registre des demandes. Le travail différé
  possède une issue GitHub ; les questions ponctuelles et les éléments de diagnostic restent hors SPEC.
- **SEENIT-QUALITY-004** — Avant toute analyse, proposition ou modification, l'agent récupère l'état
  courant de GitHub `main` et lit intégralement les consignes agents. Hors fast path explicitement borné,
  il lit intégralement la SPEC et la documentation pertinente ; un correctif ciblé conforme à
  `SEENIT-QUALITY-009` lit la carte et les seules sections canoniques directement concernées. L'agent
  recherche ensuite les issues GitHub ouvertes et fermées liées au sujet ainsi que les PR, commits, audits et
  documents pertinents. Il réutilise ou rouvre l'issue adaptée lorsqu'elle existe au lieu de créer un
  doublon. Pendant l'intervention, toute difficulté réellement rencontrée qui est corrigeable **ou tout axe
  d'amélioration concret et actionnable observé même sans difficulté** déclenche une recherche GitHub ciblée
  des issues ouvertes et fermées liées. L'agent réutilise/rouvre l'issue adaptée ou, si aucune n'existe,
  ouvre immédiatement une issue d'amélioration continue. Cette capture reste volontairement légère afin de
  ne pas ralentir le chantier : observation et contexte, bénéfice attendu, piste si elle est déjà évidente,
  critère de fin et lien vers le chantier ; impact/cause/hypothèse seulement s'ils sont déjà connus. L'agent
  ne lance ni audit, ni reproduction, ni investigation, ni implémentation uniquement pour documenter cette
  amélioration et reprend immédiatement le chantier principal. L'amélioration n'est traitée dans le même
  chantier que si elle est nécessaire à sa bonne fin ou explicitement demandée. Aucune issue n'est créée
  pour une idée purement spéculative, un doublon exact, un manque d'information déjà résolu ou une contrainte
  externe non actionnable. Dès qu'un travail est relié à une issue GitHub, son corps reste la source de vérité opérationnelle
  pendant toute l'intervention : l'agent l'actualise aux jalons significatifs prouvés (diagnostic et décisions
  utiles, implémentation prête, validation/CI, intégration sur `main`, release ou blocage), coche chaque
  critère dès qu'il est réellement satisfait et remplace les informations devenues obsolètes. Les
  micro-commits intermédiaires n'imposent pas une mise à jour administrative séparée. Avant la première
  écriture, toute conversation interactive ou planifiée acquiert dans l'issue un bail GitHub visible,
  dont l'horizon nominal est de 90 minutes et couvrant issue, PR, branche et surfaces prévues. Un bail
  `ACTIVE` concurrent interdit toute écriture, fusion, fermeture ou livraison sur ce périmètre ; l'agent
  peut seulement choisir un chantier indépendant. Le bail est relu après acquisition et avant chaque
  opération distante sensible, puis terminé par un checkpoint `HANDOFF_READY`, `WAITING` ou `DONE`.
  **Un arrêt dû uniquement au quota Codex ne constitue jamais un `HANDOFF_READY`** : un chantier marqué
  `Origine: CODEX` (ou par les identifiants historiques `codex-*` / `codex-interactive-*`) reste réservé
  à Codex malgré l'expiration nominale du bail. Codex conserve `ACTIVE`, publie le checkpoint « quota Codex »
  avec la prochaine action et l'heure de reset connue, puis, si son environnement expose une fonction
  Automation/Schedule, programme avant de rendre la main sa reprise dans le **même thread**, juste après
  le reset connu ou au plus une fois par heure si l'heure est inconnue. En l'absence de cette capacité,
  le checkpoint exige une reprise manuelle Codex sans libérer le périmètre. Seul un `HANDOFF_READY` explicite
  ou un transfert utilisateur explicite autorise une autre tâche à reprendre ; `WAITING` reste non
  actionnable et `DONE` reste terminal. Si une APK a été explicitement demandée puis **déléguée après
  merge**, le propriétaire du chantier transmet séparément la release sur #102 avec le marqueur
  `<!-- seenit-apk-release-handoff -->`, un bail `HANDOFF_READY`, l'autorisation et le destinataire,
  le SHA `main`, la dernière release, le lot APK non publié, la prochaine version et les contrôles
  restants. Lors d'une reprise générique, la tâche destinataire reprend ce relais avant d'examiner les PR
  ouvertes ou une nouvelle issue, vérifie baux, `main` et idempotence puis suit les commandes canoniques ;
  un `WAITING Terrain` sur l'issue fonctionnelle
  ne masque pas l'opération release. Aucun merge sans autorisation ne devient une release automatique.
  Avant toute commande de clone/acquisition locale, `SEENIT-QUALITY-004` exige désormais un reçu
  `<!-- seenit-workspace-acquisition -->` prouvant : recherche réelle d'un workspace existant, résultat
  `trouvé et réutilisé` ou `absent/inexploitable` avec surfaces vérifiées, exécution locale réellement
  nécessaire et raison pour laquelle API-first ne suffit plus, puis mode d'acquisition minimal retenu.
  Un nouveau prompt, une reprise ou une nouvelle phase n'est jamais une preuve de disparition du workspace ;
  vérifier un seul chemin attendu ne suffit pas et un clone ne sert pas de sonde d'egress.
  Les **Code Reviews Codex** restent un audit complémentaire asynchrone et **non bloquant** : une PR
  validée par les checks canoniques ne doit pas attendre Codex par principe. Si un P1/P2 est déjà visible
  avant merge, il peut être confirmé et corrigé dans la PR lorsqu'il est valide ; les P3/P4 ne bloquent
  pas le merge. Après merge, chaque finding **P1/P2/P3/P4 non résolu** est matérialisé de manière
  **idempotente dans une issue dédiée** explicitement **à confirmer**, même si la PR possède déjà une issue
  fonctionnelle. Le marqueur de finding reste dans le corps du ticket et la déduplication inspecte les
  issues ouvertes et fermées ; les threads déjà résolus sont ignorés, seules les identités exactes du bot
  Codex sont acceptées et aucune écriture sur la PR fermée n'est requise. Sous un verrou global, chaque
  exécution survivante réconcilie toutes les PR mergées et toutes les pages de commentaires, sans plafond fixe :
  le remplacement d'un run encore en attente par GitHub Actions ne peut donc pas perdre un finding, y compris
  au-delà de 5 000 commentaires inline. Le déclenchement manuel utilise la même réconciliation
  pour le **backfill historique** des PR mergées antérieures. Créer l'issue ne déclenche ni correctif, ni rollback,
  ni release : elle rejoint le backlog normal. La PR et le thread exact restent la preuve d'origine ; GitHub
  Issues est la trace canonique des actions restantes et le mail Codex n'est qu'une notification.
- **SEENIT-QUALITY-005** — Un import, une reconnexion ou une synchronisation AI Studio/GitHub est un
  transport non autoritatif. Avant tout commit depuis un workspace importé, le diff est comparé à la
  branche GitHub source et toute mutation automatique non demandée de Firebase/Firestore, Android,
  versions, lockfiles, SPEC ou fichiers suivis est rejetée. Les règles sont préchargées via
  `.agents/AGENTS.md` puis complétées par la lecture intégrale du `AGENTS.md` racine ; les invariants
  critiques restent en plus protégés par des tests afin qu'une omission de lecture ne puisse pas les
  réintroduire silencieusement. Les artefacts Android matérialisés `android/app/google-services.json`
  et `android/app/seenit-release.p12` ne sont pas suivis : leurs seules sources canoniques sont
  respectivement le contrat Android suivi et les GitHub Secrets de release dont l'empreinte est
  verrouillée. AI Studio ne doit jamais devenir leur source. Les scripts Unix requis au build doivent
  conserver leur bit exécutable ; une normalisation AI Studio de ces invariants ou des lockfiles est
  une régression bloquante.
- **SEENIT-QUALITY-006** — Les contrôles sont proportionnés au risque selon la classification de la
  section 12.1 et `docs/process/delivery.md`. Le doute ne réduit jamais les protections critiques :
  un changement non reconnu comme `light` ou `backend` reste `apk`, sans pour autant déclencher une
  publication automatique.
- **SEENIT-QUALITY-007** — La synchronisation du code entre AI Studio et GitHub est une
  responsabilité externe au runtime SeenIt, assurée uniquement par l’intégration GitHub native
  d’AI Studio. La PWA, l’APK et le backend n’exposent aucune route `/api/git/*`, aucun bouton de
  pull et aucun script `scripts/pull.sh`. `GITHUB_PAT` reste réservé à la consultation des
  releases via `/api/update` tant que ce fallback existe.
- **SEENIT-QUALITY-008** — La validation continue échoue vite sans retirer de contrôle :
  l’intégrité de la SPEC s’exécute avant tout accès aux dépendances, puis un cache `node_modules` exact
  est restauré avant l’installation conditionnelle. Sa clé dépend du système, de l'architecture, de l'ABI
  Node (version majeure et `process.versions.modules`, jamais le patch de l'image du runner), du lockfile et des scripts de patch, hors champs de version de l'application (une
  préparation de release ne vide donc pas le cache) ; seul `main` alimente le cache de référence et une
  PR ne peut pas l'empoisonner. Sur cache trouvé, aucune installation n'a lieu et la classification
  comme le contrat de changement s'exécutent directement. Un cache absent déclenche une installation
  npm déterministe sans audit implicite avant ces contrôles dépendants de TypeScript. La configuration
  Android est toujours rematérialisée hors cache. SPEC, TypeScript, tests unitaires, contrat Android
  applicable et build restent distincts et obligatoires. Le résumé expose le mode, le cache et les
  durées. La cible nominale est une médiane de 45 s et un p95 de 90 s sur 20 validations consécutives ;
  un plafond dur de 10 minutes transforme toute dérive d'infrastructure prolongée en échec explicite.
  En CI, une étape rouge publie sa cause exacte en annotation `::error` (lignes `❌`, `not ok`, `ERR_…`,
  `error TS…`), lisible sans log par `GET …/check-runs/<job_id>/annotations`. Une erreur levée par
  l'orchestrateur lui-même (preuve d'arbre invalide, option inconnue) est annotée aussi, une seule
  fois (#841) ; la procédure de lecture est AGENTS §0.3b. Les tests unitaires s'exécutent avec une
  concurrence explicite de 4 fichiers : sur le runner à 2 vCPU d'un dépôt privé, la valeur par défaut de
  Node (cœurs − 1) n'en lançait qu'un à la fois. La release APK restaure le même cache exact en lecture
  seule (installation seulement s'il manque) et utilise le JDK 21 de l'image du runner quand il existe.
  Le smoke PWA tourne dans le job parallèle `PWA Browser Quality Gate` avec les mêmes décisions de
  preuve ; `Validate Change` attend son verdict et n'est vert que si l'étape du smoke a tourné et réussi.
- **SEENIT-QUALITY-009** — Un correctif ciblé dont l'issue, la cause racine et le périmètre sont déjà
  établis suit une intervention bornée : l'agent lit la carte fonctionnelle et les sections canoniques
  directement concernées, conserve l'accès aux index complets sans reconstruire l'historique global,
  puis modifie SPEC, tests et code dans un même changement cohérent. « SPEC avant code » impose l'ordre
  des modifications pour une zone sensible, pas des micro-commits. Les tests ciblés servent à la mise au
  point, puis la validation complète applicable s'exécute une seule fois avant push ; la CI distante ne
  sert pas de debugger d'une erreur locale reproductible. Toute réécriture mécanique hors périmètre,
  notamment un churn massif du catalogue sans changement sémantique proportionné, est bloquée. Après dix
  minutes sans artefact concret, l'agent publie un blocage précis au lieu d'enchaîner une nouvelle passe
  silencieuse. Ce fast path ne réduit aucune preuve sensible, validation terrain ou protection de release.
- **SEENIT-QUALITY-010** — Pour tout bug ou incident, un exemple reproductible reste un symptôme et
  ne prouve jamais une correction globale. Avant le code, l'agent identifie la cause racine, la classe
  complète affectée, la portée globale ou locale du changement et le risque résiduel. Le cas signalé
  devient un TNR complété par un invariant générique et, lorsque pertinent, un voisin ou contre-exemple.
  Une modification limitée à une entrée de données ou de manifeste est explicitement qualifiée de
  correction locale : elle ne ferme pas l'issue systémique. Quand une généralisation sûre est impossible,
  l'agent documente la limite des sources, garde l'issue racine ouverte et propose une suite bornée sans
  introduire d'heuristique fragile. Les tâches sans anomalie peuvent déclarer cette analyse sans objet.
- **SEENIT-QUALITY-011** — La dette TypeScript est réduite progressivement au lieu d'imposer une
  migration globale risquée. La baseline mesurée le 20 septembre 2026 sur `main`
  `c463d2aa01a17715362518ae515ed84434c0a7e9` compte 199 fichiers de production, 1 118 `any`
  explicites et 197 appels directs à `console.*` ; ces nombres sont une limite historique, jamais un
  objectif. La validation canonique interdit toute dette `any` / `console.*` sur une ligne ajoutée ou
  modifiée et exige qu'un fichier de production déjà endetté sorte strictement meilleur de chaque changement,
  avec au moins une occurrence historique supprimée. **Exception strictement bornée : un alignement de version
  pur reconnu par le contrat de changement ne modifie aucun comportement et n'a pas à rembourser artificiellement
  la dette historique de `server.ts` ou `src/store/updateStore.ts` ; toute nouvelle dette sur les lignes
  modifiées reste interdite, et les plafonds globaux/frontières critiques restent bloquants.** Un fichier propre
  reste propre ; le logger SeenIt conserve uniquement son allowance console explicite. Cette règle « boy scout »
  rembourse donc la dette au fil des chantiers métier sans imposer le nettoyage complet d'un gros fichier en une
  seule PR ni transformer une montée de version mécanique en refactor hors périmètre. Les frontières critiques
  listées dans `typescript-quality-baseline.json` — API, Firestore, Plex, téléchargements et transport
  Capacitor — restent à zéro `any` explicite et à zéro console direct ; seul le logger SeenIt conserve
  son miroir console interne. Un projet TypeScript `strict` séparé, avec `allowJs=false`, couvre un
  premier ensemble de modules autonomes de ces domaines et ne peut être élargi qu'en gardant la CI verte.
  `npm run lint` combine le typecheck global, ce strict progressif, le garde AST de dette et le contrôle
  de formatage minimal des diffs. `npm run format` normalise uniquement espaces de fin, fins de ligne et
  newline terminale afin de stabiliser les changements sans reformater massivement l'historique.
- **SEENIT-QUALITY-012** — Le smoke Android cible reste centré sur les invariants propres à une
  migration APK : package/version/signature, installation N → N+1 sans désinstallation, conservation
  des données/session, permissions/launcher/deep link, cold start, reprise, budgets et cycle de vie.
  Il n'active ni `uiautomator dump`, ni `UiAutomation`, ni une seconde `MainActivity` instrumentée
  uniquement pour inspecter le login : les releases 1.4.191 ont prouvé que ces trois variantes peuvent
  faire disparaître QEMU après une migration déjà validée, avec hôte sain et ADB ensuite offline.
  Le quality gate navigateur canonique conserve la preuve sémantique et l'arbre d'accessibilité du login.
  Un changement Android explicitement centré sur l'accessibilité exige en plus une validation TalkBack
  terrain dédiée. Sur Android 36, une disparition confirmée du device/QEMU **après** validation de
  l'upgrade, des données/session, des budgets et du deep link peut déclencher **un seul retry** complet
  sur un AVD neuf. Aucun échec de package, version, signature, installation N → N+1, instrumentation,
  budget, deep link ou crash SeenIt ne peut être reclassé ni retenté automatiquement. Un second incident
  d'émulateur reste bloquant. Les deux AVD API36 utilisent le mode logiciel actuel
  `-gpu swiftshader -feature -Vulkan`, après le segfault RenderThread hôte du25/10/2026
  sous le mode déprécié `swiftshader_indirect`. Le changement de renderer ne retire aucune assertion.
- **SEENIT-QUALITY-013** — Un arbre Git livré n'est validé complètement qu'une fois (#85). Une PR verte,
  ou la validation explicite d'une candidate lancée par le contrôleur #102 (`workflow_dispatch` sans
  release, car la PR ouverte par le bot n'exécute aucun job), publie après le smoke navigateur la preuve
  de l'arbre qu'elle a réellement validé. Le push
  sur `main` ne rejoue TypeScript, tests, build et smoke que s'il ne retrouve pas une preuve de confiance
  pour exactement le même arbre : run `pull_request` ou de validation dispatchée du même dépôt (jamais un
  fork), workflow canonique et job `Validate Change` vert. Le préflight (workflows, SPEC, Changelog de la plage poussée), la
  classification et le contrat de changement restent rejoués. Une version seule (surfaces de
  `SEENIT-RELEASE-001` uniquement) dont le parent porte une validation verte garde la validation
  canonique et réutilise le smoke navigateur du parent. Toute erreur, absence ou ambiguïté de preuve,
  l'audit planifié et un dispatch rejouent la validation complète : l'absence de protection de branche
  n'ouvre aucun chemin non validé. Le smoke navigateur s'exécute en quatre couloirs Chromium isolés
  (profil et stockage propres), chacun dans l'ordre historique, et une condition attendue n'échoue qu'à
  l'expiration de son délai, jamais sur un élément pas encore rendu. Quand une APK terrain est prévue dès
  la demande, la version est préparée dans la PR du correctif pour ne pas rejouer un second cycle.
- **SEENIT-QUALITY-014** — Un workflow qui supprime des objets Cloud Storage (`gcloud storage rm`,
  `gsutil rm`) prouve d'abord, sans rien modifier, que son identité possède `storage.objects.delete`
  (API `testIamPermissions`, avec la lecture nécessaire). Permission absente : aucune suppression n'est
  tentée et le journal nomme le rôle minimal et le périmètre exact à accorder (#511). Le jeton d'accès
  utilisé est masqué. `validate:workflows` refuse tout workflow dont la suppression GCS n'est pas
  précédée de ce préflight.

Une modification est terminée lorsque les validations applicables à sa classe sont vertes, son test
ciblé existe si le comportement change, toute règle durable/zone sensible est reflétée dans la SPEC et
le registre, et la différence PWA/APK/backend est explicitée. Une classe `light` ou `backend` n'attend
pas artificiellement une nouvelle APK.

Une release APK est terminée uniquement si :

1. le lot est versionné et toutes les surfaces de `SEENIT-RELEASE-001` sont alignées ;
2. les tests et le build sont verts ;
3. `cap sync android` et le contrat Android passent ;
4. le smoke Android cible valide N → N+1 sur place entre deux APK portant exactement la signature release active ;
5. l'APK et son SHA-256 sont publiés immuablement ;
6. les TNR terrain nécessaires sont exécutés, notamment Android 12 pour un changement natif à risque.

Le contrôle CI `test:spec:changes` exige un test pour un changement comportemental et exige en plus
SPEC + catalogue pour les règles durables/zones sensibles. `test:spec` vérifie la version, les
identifiants, les plateformes et l'existence exacte des tests référencés. `test:android` protège
l'identité de l'APK et ses actifs.

## 14. Backlog et autonomie des agents

- Les issues GitHub constituent le backlog actif ; les audits datés expliquent les constats et la
  SPEC décrit uniquement le comportement courant attendu.
- Le registre des demandes conserve l'origine des décisions durables et leur lien vers les exigences,
  sans recopier les conversations ni stocker de secret ou de donnée personnelle.
- Une issue porte une priorité `[P0]` à `[P3]`, un domaine, le risque, les critères d'acceptation,
  les exigences concernées, les tests attendus et la matrice PWA/APK.
- Une issue en cours est maintenue à jour aux jalons significatifs ; ses checkboxes reflètent
  l'avancement réellement prouvé sans imposer un commentaire ou une édition après chaque micro-commit.
- Un agent peut ouvrir et traiter automatiquement une issue sûre dans le périmètre SeenIt. Il ne peut
  pas décider seul d'une migration de signature, d'une suppression de données, d'un affaiblissement
  de sécurité ou d'un changement d'identité média.
- Fermer une issue exige un commit, des tests et les validations applicables à sa classe. Un lien de
  release n'est obligatoire que si l'issue exige explicitement un binaire publié.

## 15. Validations terrain conservées

- Envoyer un webhook Sonarr puis Radarr et confirmer la réception sur la PWA et l'APK du même UID.
- Tester un client BitTorrent installé puis absent sur Android pour le fallback Magnet.
- Tester une annulation active, un échec distant et deux téléchargements simultanés.
- Parcourir les cartes et dialogues au clavier en PWA, puis avec TalkBack dans l'APK.
- Vérifier que le CTA Plex ouvre la fiche Discover du média TMDB attendu dans Plex Android puis, si
  l'application ne traite pas le lien universel, dans le navigateur ; aucun locator PMS personnel,
  titre/année ou accueil Plex ne doit être utilisé comme destination de repli.
- Pour toute nouvelle release APK, installer N+1 par-dessus N et confirmer que compte, données locales,
  icône, raccourci, notifications et deep links sont conservés. Une désinstallation ne fait plus partie
  du parcours normal de validation après la baseline `v1.4.112`.
- **TNR lancement Android — mono-splash :** sur un démarrage à froid après mise à jour N → N+1,
  enregistrer l'écran et confirmer qu'aucun logo SeenIt natif/statique distinct n'apparaît avant
  l'animation `SplashScreen.tsx`, qu'aucun flash blanc/noir intermédiaire n'est visible et que le fond
  de transition reste `#040406`.
- **TNR lancement Android — status bar :** dès la première image de l'application, confirmer que
  l'heure, le réseau, le Wi-Fi et la batterie restent clairs/blancs sur le fond sombre, que la barre
  reste transparente/edge-to-edge et que la safe area ne saute pas. Le TNR automatisé verrouille
  `SystemBars.insetsHandling='disable'`, l'edge-to-edge natif sans padding du parent WebView,
  `DARK` / `Style.Dark`, la transparence et les variables de safe area ; l'ancien overlay StatusBar
  seul n'est jamais considéré comme une preuve suffisante sur Android 15/16.
- Démarrer l'APK à froid, le reprendre après veille, tester Retour depuis chaque niveau puis vérifier
  qu'aucun listener ou téléchargement n'est dupliqué.

### **SEENIT-AUTH-001** — Connexion Google native Android via Credential Manager

- Dans l'APK Android, le bouton **Continuer avec Google** utilise en priorité Android Credential Manager / Sign in with Google afin d'afficher le sélecteur de comptes Google natif, selon le même parcours que l'application ATHIA.
- Le client OAuth est lu depuis `default_web_client_id` généré par le `google-services.json` canonique de `com.seenit.app`; aucun nouvel identifiant utilisateur SeenIt n'est créé par la couche native.
- Le Google ID token obtenu n'est qu'un transport : il est échangé via `GoogleAuthProvider.credential(...)` puis `signInWithCredential(...)` dans le Firebase Web SDK déjà utilisé par SeenIt, afin de conserver le même Firebase UID et les mêmes données Firestore pour les comptes existants.
- Les métadonnées publiques du compte déjà retournées par Credential Manager, notamment le nom et la
  photo Google, sont conservées à travers le bridge natif puis peuvent compléter le profil Firebase
  courant sans créer ni changer l'UID. Le Profil privilégie `user.photoURL`, puis la photo du provider
  `google.com`; seulement en leur absence ou en cas d'échec de chargement il utilise les initiales
  locales déterministes.
- `setFilterByAuthorizedAccounts(false)` permet une reconnexion / un nouveau consentement lorsque nécessaire et `setAutoSelectEnabled(false)` conserve un choix explicite du compte.
- Une annulation utilisateur du sélecteur est une sortie normale et ne doit afficher aucune erreur bloquante.
- Si le bridge Credential Manager SeenIt est indisponible ou échoue pour une raison de compatibilité,
  `@capacitor-firebase/authentication` 8.x fournit le fallback natif avec son mode Credential Manager
  désactivé pour garder un chemin indépendant ; son ID token est échangé dans le même Firebase Web SDK.
  Aucun plugin dont les peer dependencies sont limitées à une ancienne version majeure de Capacitor ne
  doit rester dans le graphe. La PWA conserve `signInWithPopup`.
- TNR : toute régression vers le flux legacy comme parcours Android primaire, ou toute rupture de l'échange vers le Firebase UID existant, est interdite.

### Clarifications accueil après terrain v1.4.218 — SEENIT-UX-014/018

Les dernières consignes du 23 octobre priment sur le handoff initial : carte 8f de 150 px, badge à côté
du code épisode et Vu centré ; bascules de présentation à deux icônes, sans « Voir tout » ; films avant
Pas vu depuis un moment, qui reste dernier ; billets horizontaux de 104 px conformes au prototype
(affiche 70 px, informations et fournisseur au centre, talon 96 px avec heure de fin et glyphe Vu).
Le header sticky conserve un fondu de flou progressif de 26 px sous les filtres.
Chaque notification se retire individuellement par swipe gauche ou bouton accessible, avec Annuler ;
les retraits sont locaux et UID-scopés, ne modifient ni le média ni le journal source et sont exclus du
point non lu. La feuille conserve les vignettes et les actions métier existantes.
Le total provisoire d’une liste partielle ne retire jamais « ? ». Les deux synchronisations conservent
une version de preuve du total afin de réparer une fois les anciennes preuves ambiguës.
La collecte différée est close par la demande explicite « Go apk » du 23 octobre. Le centrage J-X/auj. est vérifié sur la carte, la surface et le texte, indépendamment de la cloche.


### À voir — retour terrain v1.4.219 et ZIP (9), 23 octobre 2026 (#729)

Les rails séries et films montrent six cartes puis une tuile « Voir en liste », alternative à la bascule d’en-tête. La liste expose tous les éléments par lots de douze. L’ordre films est stable par date d’ajout (récent en premier, identité exacte en départage) : ni les durées chargées en arrière-plan, ni les passages entre onglets, ni les heures de fin ne le modifient. Ce choix explicite remplace le tri implicite par durée devenu instable au chargement. Les heures de fin continuent à utiliser la durée réelle.
Les actions Vu et J-X des cartes 8f sont centrées dans la zone supérieure de contenu (centre à58px dans le corps150px, référence ckTop34 + cible48), au-dessus de la saison segmentée ; la cloche indépendante ne participe pas au centrage. Les groupes À venir utilisent13px/700 neutre, selon la maquette. Le même glyphe écran/check de la référence est partagé entre cartes séries et billets films.

La spécification jointe SPEC-ACTEURS-FILMS.md / SeenIt Prototype.dc.html du ZIP(9) est intégrée : un acteur du top10 ordonné du casting en cache, premier favori sinon maximum de titres vus puis order, sinon premier rôle neutre. Aucun appel supplémentaire pour afficher un acteur ; absent si casting inconnu, emplacement34px réservé dans le rail. Index local par UID recalculé après mise à jour des métadonnées/synchronisation et Vu/Non vu, depuis les castings déjà persistés. Favori/raison/initiales/anneaux et nom initiale+nom conformes au ZIP. Billet104px : titre15px sur deux lignes sans rognage, acteur26px, diffuseur18px et année seule, aucune durée dans cette ligne.
Tap acteur ouvre une feuille88% radius30, Retour/Échap/fond/swipe bas ferment et restaurent le focus. Bandeau150px, avatar76px, rôle d’origine, favoris via favoritePeopleStore avec toast, titres vus96×144, suggestions non vues3 maximum (suivi prioritaire puis disponibilité déjà connue), ajout via useShows existant, filmographie vers PersonDetailModal. combined_credits chargé uniquement à l’ouverture et mis en cache ; erreur réessayable sans données inventées. Heures ensemble affichées uniquement si toutes les durées nécessaires sont connues. Les quatre autres concepts du fichier Acteurs restent hors périmètre.


Plex, précision UID (#744) : le transport exige l’UID capturé par la synchronisation, sans le redéduire de l’auth globale. Après toute attente de migration des identifiants et de préparation des en-têtes, un changement de compte annule la requête ; un refus déjà en vol ne met en pause que son compte d’origine.

Le contrôle post-en-têtes Web se fait dans authenticatedFetch avec expectedUid, immédiatement avant fetch ; le transport Plex transmet ce scope pour la PWA et le secours WebView Android. Le TNR traverse cette façade réelle, getIdToken suspendu, en plus de la voie CapacitorHttp.


À voir, retour vidéo (#729) : la bascule carrousel/liste conserve la carte affichée et son ancrage visuel, sans retourner au début ni réordonner la sélection. Capturer l’identité et la position dans le conteneur avant le changement, inclure l’élément même après une liste paginée, puis restaurer le défilement horizontal/vertical sur cette identité. L’icône de mode déjà actif est sans effet. Premier film sans défilement : même bord supérieur dans les deux modes (padding4px). Réinitialiser l’onglet remet explicitement les rails au début.


Retour terrain220 du23octobre (#729/#741), utilisateur sans APK pendant la collecte : pagination par6 via bouton pleine largeur avec3affiches et nombre en attente, dans le mode courant. Badges plats et compacts uniquement pour date récente ou finale ; ni Dispo, ni Plus queN, ni Délaissé. Le détail ancien reste un texte secondaire. Barre saison centrée dans l’espace sous l’affiche ; les wrappers swipe ne changent ni la hauteur ni le point d’ancrage des cartes. Film horizontal120px pour titre2lignes, acteur et année sans chevauchement. Après confirmation Vue depuis Nouveautés, conserver la carte pendant son animation puis la faire apparaître en tête de Continuer, avec remontée vers la section ; aucun transfert ni scroll avant acquittement ou après échec. Réduire les animations conserve ce résultat sans mouvement prolongé. Le détail Plex expose uniquement le store existant au tap sur l’anneau : aucun polling ni lecture/écriture Firestore ajouté. Les changements de messages Plex ne rerendent pas les cartes ; hydratation acteurs locale unique par identité/UID, travail découpé et recalculs regroupés hors premier rendu.


V4 canonique reçue le24/10/2026, archive ZIP(10) : voir docs/design/home-a-voir-v4.md. Cette V4 remplace les choix intermédiaires ci-dessus pour badges (emoji22px), cadence/hauteurs170px, titres40px/20px, rail6+tuile puis6, liste3+6 sans bouton Revenir, frise Historique groupée par jour et épisodes consécutifs, acteur directement plein écran sans compteurs doublons. Les exemples de maquette ne sont jamais des identités ou données de production. Les correctifs terrain restent requis : animation acquittée avant déplacement Nouveautés→Continuer, ancrage sans décalage collatéral, swipe sans croissance, lecture Plex sans rerendu des cartes et hydratation locale acteurs découpée. Pas de nom de serveur Plex sur les billets. Totaux : un total déclaré fournisseur supérieur à1 est connu même sans finale datée ;1seul sur la dernière saison en préparation est un placeholder tant que ni finale explicite ni fin/ancienne saison ne le confirment. Réparer les preuves historiques ambiguës de façon ciblée. Les barres des films À venir représentent uniquement la collection TMDB explicitement rattachée, avec identités exactes et ordre fournisseur/date ; aucun nombre déduit du titre ni franchise TVDB/Wikidata substituée. Le report temporaire d’APK de ce lot a été levé par « Termine et apk » le24octobre ; la version221 est publiée et les retours continuent la boucle terrain.

Historique V4, égalités : à horodatage attesté identique, départager une même série par saison puis épisode décroissants avant regroupement et pagination. Une saison marquée vue en une fois forme ainsi une session ; une heure inconnue ne prouve toujours pas une session consécutive.

Rappel acteur V4 : attribuer un identifiant Firestore à un projet ajouté de façon optimiste conserve l’instance du rappel, identifiée par média TMDB et épisode. Le bouton reste en attente pendant l’ajout, reflète l’activation sans réouverture puis désactive le rappel au second appui.


### Retour terrain v1.4.221 — 24 octobre 2026
Les consignes terrain priment sur V4 : titres de section homogènes uniquement dans À voir (les trois panneaux), taille responsive16–18px et interligne1.25 sans rognage des descendantes ; libellé intégral, deux lignes si la largeur le nécessite. Les titres de films en rail et les titres longs À venir disposent de trois lignes réelles, sans chevaucher code/épisode/acteur. Les lignes Historique peuvent grandir pour le titre intégral et affichent l’heure locale réelle de visionnage (ou « heure inconnue »), jamais « ce soir » déduit du jour. Une session groupée affiche sa plage horaire prouvée. La réserve inférieure commune tient compte de la zone système Android et conserve16px environ au-dessus de la navigation flottante en fin de contenu. Aucun badge de statut/récence/finale/disponibilité dans « Pas vu depuis un moment ». Les rappels donnent un retour visuel immédiat « enregistrement » puis confirmation ou retour à l’état précédent sur erreur, en conservant le garde UID et les écritures existantes. Les compteurs doivent être vérifiés au travers des façades TMDB, synchronisation automatique, marquage Vu et rendu réels ; aucune exception par titre ni total déduit d’une liste partielle.

La preuve de total inconnu est réévaluée une fois après migration, puis au maximum après sept jours (`total_checked_at`). La lecture de réparation traverse les caches TV mémoire/disque pour obtenir la valeur fournisseur : une panne ne devient pas une nouvelle preuve fraîche et ne modifie pas la donnée connue. Les totaux déjà connus ne provoquent aucune nouvelle lecture de réparation. L’historique du jour affiche seulement l’heure sous son groupe Aujourd’hui, les autres jours gardent date et heure ; une heure absente reste explicitement inconnue.


### Marque v3 et terrain223 — 25 octobre 2026

La [marque v3 et les terrains223/224](../design/marque-2026-10-25.md) remplacent les anciens emblèmes écran par l’anneau fourni, y compris launcher/PWA et notifications autorisés explicitement. SEENIT-APK-001 conserve package, signature, données et deep links ; seules les empreintes des actifs changent. SEENIT-UX-014/018 : Afficher plus remplace la tuile sans modifier aucun scroll ; bandeaux compacts horizontaux au bas des affiches ; détail et cartes partagent les preuves compactes de total/diffusion reçues par les façades de production, sans total déduit d’une liste partielle. SEENIT-UX-015 : date réelle sans « ce soir », ×N en bandeau inférieur, heure sous Vu. SEENIT-UX-009 : anneau/coche commun après succès puis tampon et enfin nouvelle reprise ; dernier disponible tamponné jusqu’au rafraîchissement, Annuler le retire. Films : bouton Vu sur le talon sombre, métadonnées sous l’affiche. Navigation sans point inférieur. Le splash termine ses3700ms avant fermeture lorsque les animations sont autorisées ; sous réduction des animations résultat immédiat. Dialogue Plex centré, borné au viewport et défilable.

### Accueil — handoff badges/historique du 24 octobre 2026 et retour terrain222

Les règles détaillées de [B07/historique](../design/badges-historique-2026-10-24.md) remplacent les pilules et les anciennes règles de pause. Les décisions d’intégration sont dans [Accueil V4](../design/home-a-voir-v4.md). Les codes visibles utilisent S05 | E14, les clés persistées et requêtes indexeurs gardant leur syntaxe technique.

- SEENIT-UX-014 : au plus un ruban métallique utile, sans Xdispo, avec priorité Aujourd’hui (« Ce soir » jusqu’au 09/11 : TMDB ne donne pas l’heure de sortie, un épisode déjà disponible le matin passait pour « pas encore dispo », `USR-2026-11-09-002`) > Sorti hier > Final > Fin saison > Plus que2/3 (seulement si ce sont les derniers épisodes de la saison, tous sortis ; sinon « N dispo », retour terrain du 16/11) > Nouveau (2–5jours). En pause et Jamais commencée utilisent leur durée acier après60jours, dans cet ordre. Les boutons Vu/nonvu partagent une géométrie et un pictogramme. Les titres longs disposent de trois lignes ; le passage de vue conserve le point de lecture et les éléments déjà révélés. Depuis le retour terrain du 08/11, une carte En pause n'a plus de ligne sous le titre de l'épisode (« En pause depuis 3 mois » répétait le badge de l'affiche en vue liste), et le retour en vue horizontale n'ajoute aucune marge sous la page pour garder la carte en place : seul le passage en liste peut en ajouter.
- SEENIT-UX-015 : l’heure réelle du visionnage le plus récent apparaît sous Vu, le titre d’épisode suit Àvenir et l’affiche couvre toute la hauteur de la ligne. Les durées des membres d’un groupe sont chargées dès entrée et réutilisées depuis un cache public borné. Le résumé compact ne remplace pas la fiche d’épisode complète ni ses vidéos ; un total incomplet reste explicitement incomplet.
- SEENIT-PLEX-006 : une transaction Plex applique uniquement ses changements depuis son instantané initial, sans réécrire des métadonnées actualisées entretemps. Les totaux fournisseur et leurs preuves récentes sont préservés. Les anciennes preuves inconnues susceptibles d’avoir été écrasées sont réparées une fois, puis suivent leur TTL sans boucle.
- SEENIT-UX-018 et SEENIT-NOTIFICATION-003 : le fil réunit les événements SeenIt reçus et les alertes encore livrées du compte actif, dédoublonnés et bornés à100. Les alertes Plex natives transmettent uniquement identité média/épisode et empreinte du propriétaire dans Notification.extras, sans jeton ni URI serveur. Le compteur indique les nonlus, un swipe droit retire un élément, les titres sont or et les vignettes rectangulaires. Aucun accès aux alertes d’autres applications ni nouvelle lecture Firestore générique.
- Le rappel réagit immédiatement par la cloche, attend la persistance réelle et revient en arrière sur erreur ; aucune notification ni toast de confirmation tardive. Le détail Plex distingue les métadonnées de séries et la collecte Plex, expose les compteurs et serveurs reçus réellement (personnels/partagés, ignorés avec raison), conserve un bilan local par UID et permet une pause aux frontières des tâches. Aucun pourcentage de serveur supposé ni nouveau polling.


Retour terrain225 du25/10/2026 (#729), prioritaire sur les regroupements antérieurs : un visionnage = une ligne, sans ×N ni plage d’épisodes, même pour une saison marquée en une fois. Périodes, totaux, heure et actions par épisode conservés. Navigation : centres du pictogramme et du texte identiques sur tous les écrans. Vu : anneau progressif760ms puis coche240ms, tampon puis reprise ; réduction des animations immédiate. Splash : huit segments160ms, anneau1280ms, coche1640ms, signature1860ms/300ms puis lecture complète pendant1540ms ; durée3700ms et fondu500ms inchangés. Référentiel détaillé : docs/design/marque-2026-10-25.md.

SEENIT-PERF-001 / SEENIT-DATA-001 : la sauvegarde locale de bibliothèque est coalescée hors du clic (120ms puis idle borné800ms), seul le snapshot le plus récent est sérialisé. UID capturé et revalidé avant écriture ; annulation au changement de compte, vidage à pagehide/visibilité cachée. Aucun changement des écritures Firestore ni du format shows_v2. Les cartes de reprise inchangées ne se recalculent pas pour une mutation voisine ; les gestionnaires stables utilisent le dernier état validé.

Le vidage du cache local écoute aussi appStateChange via Capacitor App : il ne dépend pas de visibilitychange seul dans la WebView Android. Le TNR du vrai store couvre ce signal alors que le document reste visible, ainsi que le changement d’UID avant idle et la déconnexion.

Retour terrain226 du26/10 (#729) : coche entièrement masquée avant son tracé normalisé ; splash à cadence commune160ms par cran, maintien final réduit200ms (3500ms puis fondu500ms). Ticket horizontal avec découpes symétriques ; en rail, acteurs alignés par rangées communes aux titres, Vu36px dans cible44px à droite du talon, fin/heure à gauche et année sous le titre. La dernière notification retirée ferme sa feuille avec retour de focus et Annuler conservé. Voir docs/design/marque-2026-10-25.md.
### Téléchargements — évolution du 5 novembre 2026

**SEENIT-DOWNLOAD-013** — Le [contrat du prototype](../design/downloads-2026-11-05.md) (#861) complète SEENIT-UX-019 et les invariants DOWNLOAD existants : groupes exclusifs avec erreurs prioritaires, cartes compactes, numéros sur vignettes, commandes épisode de la fiche série sous feature gate ; depuis #879, ces commandes passent par le mode téléchargement de `SEENIT-DOWNLOAD-014` et plus aucune ligne n'en porte hors de ce mode. Aucune présence Plex ni réussite d'import n'est déduite du seul pourcentage. Les appels C411 portent le Referer dès la première tentative ; une panne ou une réponse invalide ne devient jamais un résultat vide. Les lancements automatiques utilisent les releases interactives déjà vérifiées, sans seconde recherche. Une saison emploie un pack confirmé ou des épisodes mappés sans doublon ; aucun fichier existant n'est remplacé sans choix manuel explicite. Light est filtré sur sa mention réelle, pas déduit de la taille. Une version AV1 (mention réelle dans le nom) porte « AV1 : souvent mal lue par la TV (image délavée) » et n'est « Conseillée » qu'à défaut de toute autre version (#1201, retour du 20/12/2026 : Plex la transcode sans tone mapping). Dans l'onglet Télécharger, plusieurs épisodes d'une même saison (TMDB exact, sinon TVDB exact, jamais le titre) forment une seule carte avec une barre de saison et une ligne par épisode ; chaque épisode s'annule ou se retire seul par ✕, avec la même confirmation, et aucun geste n'annule la saison entière (#879). Cette carte reste compacte (#1188, retour du 21/12/2026) : affiche dans la carte, état et « Autre version » sur une même ligne, barre de saison et légende seulement à partir de deux épisodes, « Ajouter E{n} » discret ; chaque épisode garde sa ligne, ses actions et son ✕. Un épisode déjà présent dans Sonarr se remplace depuis sa fiche épisode (« Autre version », #1204, `USR-2026-12-21-002`) : la recherche interactive Sonarr de cet épisode exact accepte une version refusée seulement pour fichier existant ; l'ancien fichier reste disponible jusqu'à l'arrivée du nouveau, puis l'import refusé « pas une amélioration » de ce seul transfert (TMDB, saison, épisode exacts, demande mémorisée 7 jours sur l'appareil, ou appui sur « Remplacer la version sur Plex » dans « À régler ») est forcé par l'import manuel Sonarr, limité aux fichiers de cet épisode refusés pour fichier existant. Dans « Programmés », un épisode que Sonarr connaît avec sa date mais pas encore avec son titre (« TBA »/« TBD » ou vide, retour terrain du 08/11, Harry Potter, `USR-2026-11-08-007` : les dates Sonarr sont les bonnes, TMDB ne les a pas encore) reste listé avec sa date ; son titre s'affiche « Titre à venir », jamais « TBA ». Sur la fiche série, sous le même réglage, ces épisodes datés de Sonarr complètent une saison dont TMDB n'a pas encore les épisodes, pour la série exacte seulement (TMDB ID, sinon TVDB du pont TMDB → TVDB, puis saison et numéro, jamais le titre) ; une saison que seul Sonarr connaît est annoncée, les épisodes de TMDB priment dès qu'il les publie et la progression reste comptée sur TMDB (#908). « Ajouter E6 » y propose le premier épisode sorti, ni vu, ni présent, ni déjà suivi (TMDB exact) ; la qualité est demandée en ligne (1080p, 4K, Plus tard, Autres… vers la Version précise) et l'ajout suit la voie et les gardes du mode téléchargement. La section « Programmés » liste, depuis les calendriers Sonarr/Radarr, les épisodes et films surveillés sans fichier (série surveillée), regroupés par identifiant Sonarr exact ; « Annuler » retire seulement la surveillance, et une source injoignable est signalée comme telle. Depuis la refonte demandée le 07/11/2026 (maquette DlOngletSuivi), l'onglet suit les cartes « billet » de l'accueil (affiche inclinée qui déborde, fond teinté par section, titre or) : un sous-titre « N en cours · P en attente · M à régler », puis « À régler » (échecs et attentes dont la surveillance n'est pas confirmée, avec « Choisir une version » et « Retirer » visibles), « En cours » (barre or, pourcentage et temps restant en bas du billet), « En attente » (recherche en cours, `SEENIT-DOWNLOAD-015`), « Programmés » (calendrier et demandes sans version surveillées), et la rangée « Téléchargés · 7 derniers jours » lue dans l'historique d'import réel de Sonarr/Radarr (`downloadFolderImported`, jamais un grab ni un pourcentage), une série regroupant ses épisodes sans doublon. Un téléchargement terminé déjà présent dans cette rangée (TMDB et épisode exacts, jamais le titre) n'est pas répété dans « Terminés » ; une source injoignable est signalée. La recherche avancée C411 s'ouvre par le bouton rond de l'en-tête.

  Choix de variante (#293) : le filtre des versions se lit « Toutes les versions », « HD Light · fichier plus léger » et « Standard · meilleure qualité » ; la carte de la file affiche la variante de la release envoyée (HD Light ou Standard), déduite de sa seule mention explicite, et rien quand la release est inconnue.

Depuis la v1.4.281 (`USR-2026-11-08-016`, « ne pas mélanger anglais et français ») : les messages de Sonarr, Radarr et du client sont traduits (« Aucune source connectée pour l'instant », « Import manuel requis », « Aucun fichier importable dans ce téléchargement »…) ; un message anglais inconnu devient « Le client de téléchargement signale un problème », jamais une phrase anglaise. Un transfert bloqué faute de source connectée est une attente, pas une panne : il reste dans « En cours » avec « En attente de sources » (il repart souvent seul) et son menu ⋯ propose une autre version.

**SEENIT-DOWNLOAD-014** — Mode téléchargement de la fiche série (#879). Le propriétaire télécharge rarement : la fiche reste propre et le téléchargement est une surcouche. Hors mode, la fiche n'affiche qu'un bouton ⬇ dans la carte de progression, avec le nombre de téléchargements actifs de la saison ; depuis le 18/11/2026 (`USR-2026-11-18-001` : « inutile d'afficher l'état des téléchargements quand le mode n'est pas activé »), plus aucune pastille ni barre d'état sur les vignettes ni sur les pastilles de saison : le mode montre ces états. Le bouton ⬇ ou l'entrée **Téléchargement** du menu ⋮ ouvre le mode : le contrôle de téléchargement remplace le Vu de chaque épisode (jamais deux boutons sur une ligne) ; un épisode sorti, sans fichier ni téléchargement actif, se coche en or pour être téléchargé maintenant (un échec se relance) ; un épisode à venir que Sonarr ne surveille pas encore se coche en bleu pour être **programmé** : Sonarr le surveille et le récupère à sa sortie dans la qualité choisie, sans aucune recherche immédiate. La série est vérifiée par son identité exacte (TMDB → TVDB) et ajoutée au besoin sans surveillance globale ; seuls les épisodes demandés passent en surveillés, jamais un épisode présent ; un épisode encore inconnu de Sonarr est signalé « pas encore annoncé » ; un épisode à venir déjà surveillé s'affiche « Programmé » (horloge bleue) et ne se coche plus ; la programmation suit les mêmes gardes de compte, de gate et de serveur que le lot, et la version précise ne concerne qu'un épisode sorti. **Version précise** est une page pleine hauteur (jamais une feuille du bas), ouverte quand un seul épisode sorti est coché : elle cherche « Titre SxxEyy » sur C411 et liste toutes les versions trouvées, la « Conseillée » en tête (la mieux partagée parmi celles qui ont une piste française, dans la qualité préférée et hors Light ; à défaut la mieux partagée), les autres par nombre de sources ; filtres Toutes, 1080p, 4K, Français (français ou Multi), VO ; chaque carte montre qualité, langue, taille et vitesse (sources) et se déplie sur le nom du fichier, sa source et sa date avant **Télécharger cette version**, qui passe par le même envoi que la popup (`sendReleaseToClient`) ; « Chercher sous un autre nom… » relance la recherche ; une panne reste distincte d'une absence de version ; le prochain épisode à voir est coché d'office ; un bandeau montre la saison épisode par épisode (vu, téléchargé, en cours, à régler, à venir, programmé) ; chaque segment se touche (44 px) pour cocher son épisode et amène sa ligne à l'écran, et « Tout cocher » est le seul bouton qui coche toute la saison ; entrer dans le mode fait défiler la liste jusqu'à l'épisode où on en est ; un épisode n'est « téléchargé » que si Sonarr a son fichier, lu sous la clé unique « saison x épisode » partagée par le store de présence, la fiche, le mode et la popup ; les pastilles de saison portent une mini-barre de la part vue et, en mode, un point blanc quand un téléchargement est actif dans la saison ; une barre d'action compacte sur une ligne (✕ pour quitter, sélection et accès à la version précise, 1080p, 4K) remplace la navigation sans cacher la liste et demande la qualité à chaque fois (retour terrain du 07/11) ; son texte se lit en entier (retour terrain du 09/11, `USR-2026-11-09-007` : « le texte doit être visible en entier ») : court (« 6 maintenant », « 2 maintenant · 1 à la sortie », les boutons 1080p et 4K posant déjà la question de la qualité), et un titre long passe à la ligne au lieu d'être coupé. Aucune feuille ne monte du bas. Le lancement réutilise la voie de la popup (`launchArrDownload` : demande durable, profil de qualité, repli sur le pack de saison) avec ses gardes : gate, vérification de présence terminée (attendue au lancement, `SEENIT-DOWNLOAD-015`), Sonarr configuré, fichier présent jamais remplacé, demande déjà active jamais relancée. Un lot de plusieurs épisodes reste attaché au compte, au gate et au serveur Sonarr qui l'ont lancé : ils sont relus avant chaque épisode et le lot s'arrête net si l'un d'eux change (déconnexion, autre compte, téléchargements désactivés, autre serveur), sans jamais créer de demande au nom d'un autre compte. Les épisodes suivants du lot sont proposés au repli pack de saison : ceux qu'il couvre ne sont pas relancés (`SEENIT-DOWNLOAD-008`). Multi-saison (maquette Good Doctor) : la sélection est gardée d'une saison à l'autre, sous la clé « saison x épisode » ; la barre compte les épisodes et les saisons cochés ; la programmation, puis les téléchargements, partent saison par saison dans l'ordre, et la suite s'arrête si un lot est interrompu. Changer d'onglet ferme le mode. Aucun calcul « ce qui manque » ni présence Plex : le prochain épisode vient de la progression de visionnage. **Film** (maquette DlFilm, validée le 07/11/2026) : sous le gate et tant que le film n'est pas présent (Radarr ou Plex), un bouton ⬇ de 56 px suit le bouton principal et la tuile diffuseur ; il ouvre la même barre compacte (✕, titre et « Version précise › », 1080p, 4K). Un film sorti part dans Radarr dans la qualité choisie par la même voie que la popup (`launchArrDownload` : profil Radarr configuré pour cette qualité, demande durable, présence vérifiée d'abord, jamais relancé si une demande est déjà active ni s'il est présent, même seulement dans Plex ; la barre se ferme dès que la présence est confirmée) ; « Version précise › » ouvre la page des versions pour le film (« Titre année »). Un film à venir se **programme** en bleu (« Programmer · Dès sa sortie ») : Radarr surveille le film exact (TMDB) dans le profil choisi, ajouté au besoin sans recherche, jamais modifié s'il est présent, avec les mêmes gardes de compte, de gate et de serveur que les épisodes ; pour un film comme pour une série, l'ajout éventuel dans Radarr ou Sonarr relit ces gardes juste avant son écriture, après les lectures du service. Le bouton montre l'état réel : anneau de progression « 42 % » pendant le téléchargement, horloge bleue quand le film est surveillé sans fichier et pas encore sorti ; la fiche affiche alors le suivi (« Téléchargement · 1080p · 42 % · ≈ 12 min », « Pas encore trouvé » ou « Programmé pour sa sortie ») avec **Annuler** : retirer un téléchargement se confirme sur place (fichier déjà reçu conservé), déprogrammer retire seulement la surveillance. Le suivi n'utilise que le TMDB exact du film.

**SEENIT-DOWNLOAD-015** — Demande visible tout de suite, un seul toast, attente honnête (retours terrain du 08/11, « Le Chat Chapeauté », `USR-2026-11-08-004`, `USR-2026-11-08-005`). Un lancement depuis la fiche (film ou épisodes cochés) pendant la vérification de présence Plex/Radarr/Sonarr l'attend en silence au lieu d'être refusé : il part avec la présence vérifiée, un fichier présent n'est jamais relancé, et si personne ne répond dans les 20 s rien n'est lancé (« Vérification impossible, réessaie. »). La barre du mode se ferme avant l'attente : un second appui ne relance rien. **Un seul toast par lancement** : « Téléchargement lancé · 1080p » (popup, fiche film, épisode seul, « Ajouter E6 »), « N épisodes lancés · 1080p » pour un lot, ou le résumé unique de la programmation pour un lot qui en contient ; la suite (recherche, transfert, absence de version, échec, fin du transfert) ne produit aucun toast : elle se lit dans l'onglet Télécharger et le badge de la navigation, la fin étant annoncée par la notification système. Dans l'onglet, une demande pas encore confiée au client (recherche ou envoi sans progression) est dans **En attente** (« Recherche en cours… ») ; sans version trouvée et avec la surveillance Sonarr/Radarr confirmée, elle passe dans **Programmés** et « Annuler » retire la surveillance (entrée du calendrier du même périmètre exact non répétée). Depuis le retour terrain du 08/11 sur la v1.4.279 (« la ligne en bleu… il faut proposer un meilleur design »), une carte Programmés n'a plus de phrase bleue : une méta grise courte (« Film · Radarr », « S01E03 · Sonarr », « Série · Sonarr · 3 épisodes »), une seule pastille de date sur une ligne (« Sortie mar. 10 nov. », « Sortie demain », « Date à venir », ou « Pas encore de version » sans date connue) et « Annuler » discret sur la même ligne ; les épisodes d'une série sont des lignes compactes code · titre (« Titre à venir ») · date, annulables par une croix de 44 px ; une attente non confirmée est dans **À régler** avec son problème nommé (« Pas encore disponible · surveillance non confirmée », « Recherche à vérifier ») ; « En cours » ne garde que les transferts réels.

Depuis la v1.4.281 (retours terrain du 08/11 sur la v1.4.280, `USR-2026-11-08-015`) : une carte « Programmés » ne coupe plus aucun texte — la pastille de date a sa ligne et passe à la ligne, un épisode montre son titre entier puis sa date — et affiche la qualité demandée (« Film · Radarr · 1080p », profil SeenIt reconnu, sinon le nom du profil). La date d'un film dit de quelle sortie il s'agit, car seule une version numérique ou physique se télécharge : « Sortie numérique 3 févr. », « Sortie Blu-ray … », « Au cinéma 9 déc. » ; un film suivi absent du calendrier est lu dans Radarr par son TMDB exact (« Déjà au cinéma · sortie numérique pas encore annoncée », jamais une date inventée). Chaque carte a son menu ⋯ : qualité 1080p/4K (profil SeenIt appliqué au film Radarr ou à toute la série Sonarr, sans recherche) et annulation ; les lignes d'épisode gardent leur ✕ de 44 px. La carte s'arrête sous l'affiche. « Téléchargés » utilise les mini-cartes d'Explorer (cadre arrondi, « 8 ép. » et coche dans les coins, titre or et repère sous l'affiche) et propose « Vider », qui masque la liste actuelle sur l'appareil sans rien supprimer ; un nouvel import réapparaît.

**SEENIT-DOWNLOAD-016** — État Sonarr/Radarr synchronisé (question du propriétaire du 08/11 : « ça serait pas mieux de synchroniser Sonarr et Radarr plutôt que de bricoler un truc à moitié synchronisé ? », `USR-2026-11-08-013`). Une seule copie de l'état Sonarr/Radarr (calendrier des éléments programmés et imports récents), par compte et par serveur (adresse et clé), est relue en un seul endroit : à l'ouverture de l'onglet Télécharger, au retour dans l'application, quand la file du client change, et juste après chaque écriture de SeenIt (programmer, annuler, changer la qualité) avec la présence de la fiche concernée. Les écrans (Programmés, Téléchargés) ne lisent plus Sonarr/Radarr eux-mêmes : ils affichent cette copie, dont la dernière version reste visible pendant une relecture (plus de saut à l'ouverture de l'onglet). Deux écrans ouverts ensemble partagent une lecture ; une réponse dépassée par une écriture ou venant d'un autre compte ou serveur est ignorée et jamais montrée. Sonarr et Radarr restent la référence : un changement fait dans leur interface apparaît à la synchronisation suivante. Une annulation faite dans Programmés rend donc l'épisode ou le film aussitôt programmable dans sa fiche. Décision du propriétaire du 17/11/2026 (« tout ou rien », `USR-2026-11-17-001`) : une relecture en échec (Sonarr ou Radarr injoignable) ne remplace jamais la dernière liste complète ; elle est gardée en entier et datée de sa synchronisation. Sans liste complète connue, la section n'affiche que « liste indisponible », sans aucune carte partielle, demandes de SeenIt comprises.

**SEENIT-DOWNLOAD-017** — Un épisode précis ne programme jamais sa saison (retour terrain du 08/11 : « quand je lance 1 seul épisode il me programme toute la saison à venir », `USR-2026-11-08-017`). Dans Sonarr, une saison surveillée fait surveiller — donc télécharger à sa sortie — chaque épisode annoncé ensuite. Quand SeenIt programme ou télécharge des épisodes précis, la saison visée cesse d'être surveillée en bloc ; Sonarr retirant alors la surveillance de ses épisodes, seuls la retrouvent les épisodes demandés et ceux déjà sortis sans fichier (un téléchargement voulu n'est jamais abandonné). Un épisode à venir non demandé n'est plus programmé. Une série ajoutée pour un épisode n'a aucune saison surveillée ; le téléchargement d'une saison entière ou de toute la série garde sa surveillance. La saison n'est jamais désurveillée sans connaître ses épisodes : une liste d'épisodes illisible ou vide laisse la saison telle quelle (revue Codex #918), pour qu'aucun épisode sorti et manquant ne perde sa surveillance.

**SEENIT-DOWNLOAD-018** — Programmer depuis la fiche épisode (retour terrain du 08/11, `USR-2026-11-08-014`). Sur un épisode à venir sans fichier, sous le réglage Téléchargements avec Sonarr configuré, la fiche épisode propose « Télécharger à la sortie » en 1080p ou 4K (même écriture que le mode téléchargement de la fiche série, cet épisode seul, `SEENIT-DOWNLOAD-017`) ; une fois programmé, « Programmé · téléchargé à sa sortie » et « Annuler la programmation », qui retrouve la série par son identité exacte sans jamais l'ajouter et retire seulement la surveillance de l'épisode. Un seul toast par action ; l'état synchronisé et la fiche sont relus (`SEENIT-DOWNLOAD-016`).

**SEENIT-DOWNLOAD-019** — Le mode téléchargement est bleu (retour terrain du 09/11, `USR-2026-11-09-003` : « la cloche reste jaune, mais le bouton téléchargement passe bleu, donc sélecteur qualité bleu, le cadre autour des épisodes bleu : c'est le mode téléchargement qui est bleu »). Bouton du mode (série et film), panneau et bandeau de saison, épisodes et lignes cochés, « Tout cocher », barre 1080p et choix de qualité, saison et épisode de la popup de téléchargement sont bleus (`#7DD3FC`). L'or reste au Vu, à la cloche de rappel et aux actions principales hors téléchargement ; la programmation garde sa forme propre (horloge, fond hachuré).

**SEENIT-DOWNLOAD-020** — Programmés montre aussi les recherchés et se lit en compact (question du propriétaire du 09/11 : « pourquoi si je suis synchro je ne vois pas tous ces films dans SeenIt ? », décision `USR-2026-11-09-009` ; retour terrain `USR-2026-11-09-010` : « une vue compacte ? la hauteur varie d'une série à l'autre »). La synchronisation (`SEENIT-DOWNLOAD-016`) ne recopie pas toute la bibliothèque Sonarr/Radarr : elle lit ce qui bouge. Programmés y ajoute ce que Sonarr et Radarr cherchent encore — épisode ou film surveillé, déjà sorti, sans fichier (`/api/v3/wanted/missing`, 100 au plus par source, série non surveillée exclue), sans doublon avec le calendrier. Un épisode recherché porte « Sorti <jour> · recherché » ; un film disponible sans version porte « Recherché · pas encore de version » ; un film sorti en salle sans date numérique garde « Déjà au cinéma · sortie numérique pas encore annoncée ». Ordre : sorties à venir par date, puis recherchés du plus récent au plus ancien. Une page `wanted/missing` illisible est une panne de la source, jamais « rien de recherché ». Programmés se lit en **compact** (par défaut) ou en **détaillé** (cartes actuelles), au choix par une bascule de deux boutons de 44 px, mémorisé par compte sur l'appareil : en compact, une ligne de hauteur régulière par titre (affiche de 42 px, titre en entier, « Série · 4K · 3 épisodes », date en bleu, menu ⋯), les épisodes d'une série se dépliant au chevron ; aucun texte n'y est coupé. Sous le titre, la méta dit le type, la qualité et le nombre d'épisodes, sans nommer Sonarr ni Radarr (retour terrain du 09/11, `USR-2026-11-09-011` : « supprime Sonarr et Radarr sous le titre, y a pas besoin ») ; elle remplace les « Film · Radarr » et « Série · Sonarr » de la v1.4.281. En détaillé aussi, les épisodes d'une série se replient (retour terrain du 09/11 sur la v1.4.284, `USR-2026-11-09-012` : « il faut que je puisse masquer le détail de tous les épisodes, ça prend toute la place ») : un bouton de 44 px sous la carte (« Voir les 9 épisodes · 8 recherchés » / « Masquer les 9 épisodes ») ; repliés par défaut au-delà de 3 épisodes, dépliés jusqu'à 3 ; un choix fait reste tel quel pendant la visite, même si une annulation change le nombre d'épisodes. Depuis la v1.4.287 (`USR-2026-11-09-016` : « oui il faut le retirer mais ajoute un délai de 24 h car des fois je fais des tests vu non vu ou des fausses manip »), un recherché (épisode ou film) marqué vu dans SeenIt depuis au moins 24 h n'est plus listé, rattaché par identité TMDB exacte ; sans `watchedAt`, la date du vu se replie sur `lastWatchedAt` puis sur l'ajout du titre, et seul un vu sans aucune date connue compte comme ancien (revue Codex #928 ; la Bibliothèque et la fiche personne horodatent désormais un film marqué vu) ; une demande suivie d'un film ou d'un épisode précis suit la même règle, une demande de saison entière reste affichée ; une sortie à venir n'est jamais masquée ; rien n'est écrit dans Sonarr/Radarr.

**SEENIT-DOWNLOAD-021** — Téléchargés reprend la carte d'Explorer et « Retirer » (retour terrain du 09/11, `USR-2026-11-09-008` : « reprends exactement cet affichage ; le bouton d'action sera "Retirer" pour retirer 1 à 1 et retirer également de Sonarr/Radarr »). La section « Téléchargés · 7 derniers jours » affiche la grille et la carte d'Explorer (`GridMediaCard` : note, logo du diffuseur, titre or, Série/Film, année ; identité TMDB exacte, affiche TMDB sinon celle de Sonarr/Radarr) ; la barre sous l'affiche porte « Retirer » au lieu de « Ajouter », et une carte de Téléchargés n'affiche jamais « Au cinéma » ni « À venir ». Décisions du propriétaire du 09/11 : Retirer sort un film de Radarr et une série de Sonarr **en gardant toujours les fichiers** (Plex garde le titre) ; une série dont Sonarr attend encore un épisode (surveillé sans fichier) y reste et sort seulement de la liste. Le titre retiré disparaît de la liste sur cet appareil (par compte) jusqu'à un nouvel import ; un toast unique dit ce qui a été fait (« Retiré de Radarr · fichiers gardés », « Retiré de la liste · la suite reste programmée dans Sonarr ») et un échec garde la carte. L'identifiant envoyé vient de la copie synchronisée du même compte et du même serveur. **Sécurité (proxy PWA)** : le proxy n'accepte `DELETE /api/v3/movie/<id>` et `DELETE /api/v3/series/<id>` qu'avec `deleteFiles=false` explicite et unique ; tout autre `DELETE` de média, `deleteFiles=true` ou un paramètre doublé est refusé, de sorte qu'aucun fichier ne peut être effacé par ce chemin. « Vider » reste un masquage local de toute la liste, sans rien supprimer. Depuis la v1.4.287 (retour terrain du 09/11), le toast de Retirer garde l'affiche, ouvre la fiche au toucher (`SEENIT-UX-006`) et ne dit plus « fichiers gardés » : Sonarr/Radarr déplacent eux-mêmes les fichiers après l'import (« Retiré de Radarr », « Retiré de Sonarr »).

**SEENIT-DOWNLOAD-022** — Programmés et Téléchargés parlent comme le reste de l'app (retour terrain du 09/11 sur la v1.4.287, `USR-2026-11-09-017` : « titre pas traduit dans Téléchargements, écart avec le reste de l'app, voir L'Arène »). Sonarr/Radarr nomment les titres d'après leurs propres sources, en anglais et parfois avec l'année (« The Arena (2026) »), avec leurs affiches et leurs notes. Partout ailleurs SeenIt affiche la fiche TMDB en français : la copie synchronisée (`SEENIT-DOWNLOAD-016`) remplace donc, pour chaque titre de Programmés et de Téléchargés, le titre, l'affiche, la note et l'année par ceux de la fiche TMDB fr-FR, et le titre de chaque épisode programmé par celui de sa saison TMDB fr-FR (même numérotation saison/épisode que la programmation). Le rattachement se fait uniquement par identité TMDB exacte (`mediaType` + TMDB ID), jamais par le titre ; un titre sans identifiant TMDB, une fiche indisponible ou plus lente que 2,5 s garde le libellé de Sonarr/Radarr (repli), corrigé à la synchronisation suivante, fiche en cache. Cartes, menus ⋯, libellés d'accessibilité et toasts reprennent ce même libellé. Rien n'est écrit dans Sonarr/Radarr. Depuis la v1.4.289 (retour terrain du 09/11 : « titre de la notif Plex en anglais également », `USR-2026-11-09-022`), les notifications de téléchargement construites par le serveur (envoi au client, reçu « Import Plex terminé » natif, APK ancienne et PWA) prennent aussi le titre de la fiche TMDB fr-FR, lu en une seule requête bornée (2,5 s) avec l'affiche, par l'identifiant TMDB exact du webhook ; sinon le titre de Sonarr/Radarr reste et la livraison n'est jamais bloquée.

**SEENIT-DOWNLOAD-023** — Aucun titre de Sonarr/Radarr invisible dans SeenIt (retours terrain du 09/11 : « il ne faut plus de limite à 7 jours d'historique afin de ne pas laisser de données orphelines dans Sonarr/Radarr », `USR-2026-11-09-018` ; « un film unmonitored restera orphelin également, il doit être visible, et je déciderai dans SeenIt quoi en faire », `USR-2026-11-09-023`). La synchronisation (`SEENIT-DOWNLOAD-016`) lit les bibliothèques Sonarr (`/api/v3/series`) et Radarr (`/api/v3/movie`) et place chaque titre à un seul endroit de l'onglet Télécharger : avec au moins un fichier → **Téléchargés**, sans limite de date (l'historique des 30 derniers jours ne sert qu'à dater et détailler les imports récents ; sinon date du fichier ou de l'ajout), du plus récent au plus ancien, 12 par page puis le seul « Afficher plus » (`SEENIT-UX-020`) ; sans fichier et déjà au calendrier ou recherché → **Programmés** ; film surveillé sans fichier hors calendrier (sortie lointaine ou non annoncée) → ajouté à **Programmés** avec sa date ou « Date à venir » ; sinon (non surveillé, ou série surveillée absente du calendrier et des recherchés lus) → **À décider**, même grille et même carte que Téléchargés, avec la raison (« Film non surveillé, sans fichier », « Série non surveillée, sans fichier », « Série surveillée, sans fichier ») : toucher l'affiche ouvre la fiche pour décider (télécharger, programmer), « Retirer » sort le titre de Radarr/Sonarr en gardant les fichiers ; une série surveillée qui attend encore un épisode (relu dans Sonarr, car Programmés ne lit que 100 recherchés et 120 jours de calendrier) y est gardée et reste visible dans « À décider » avec le toast « Gardée dans Sonarr · des épisodes y sont encore attendus ». Revue Codex #933 : dans Téléchargés aussi, une série n'est gardée dans Sonarr que si **la série elle-même** est surveillée et qu'un épisode y est encore attendu ; une série non surveillée est retirée, jamais seulement masquée. Le rattachement se fait par l'identifiant Sonarr/Radarr du même serveur, jamais par le titre. Une bibliothèque illisible est une panne de la source ; si le calendrier Sonarr est illisible, une série surveillée n'est jamais classée « À décider » à tort. « Vider », qui masquait Téléchargés sur l'appareil sans rien retirer et recréait des titres orphelins, est supprimé. Depuis la v1.4.290 (retour terrain du 10/11, `USR-2026-11-10-001` : « un film à décider ne disparaît pas après arbitrage » ; télécharger une version d'un film déjà dans Radarr ne le rend pas surveillé) : un titre présent dans la file du client (en cours, en attente, à régler ou terminé ; jamais un annulé) quitte « À décider », rattaché par identité TMDB exacte. La fiche d'un film « À décider » le dit (`USR-2026-11-10-002` : « pas de message clair que le film est dans mes téléchargements, comme pour les programmés ») : « Dans Radarr · à décider · Ni téléchargé ni programmé », avec ⬇ pour le télécharger et « Retirer », qui relit l'identifiant Radarr sur le serveur actuel avant de le sortir de Radarr (fichiers gardés).

**SEENIT-DOWNLOAD-024** — Carte « En cours » v2 (design validé le 09/11, `USR-2026-11-09-021` : « une flèche plutôt que les 3 petits points, on plie et déplie ; la vitesse est toute seule en dessous, trop de place perdue » ; « centre la barre de progression entre le bas de l'image et le bas de la carte »). Une flèche de 44 px remplace « … » sur les cartes de téléchargement ; elle pivote quand la carte se déplie (`aria-expanded`, « Voir / Masquer le détail de … »). Sous l'affiche, la barre or et une seule ligne « 86 % · 67,9 Mo/s · ≈ 21 s » (temps restant à droite) sont centrées verticalement entre le bas de l'affiche et le bas de la carte ; la vitesse isolée du détail disparaît. Déplié : langues et « Reçu x sur y », puis « Annuler le téléchargement » (44 px, rose) ; aucun nom technique de release. Le geste est celui de l'accueil (`USR-2026-11-09-020` : « reprends le swipe qu'on a fait sur l'accueil, plus compatible avec ces cartes ») : glisser à gauche décale la carte et montre une tuile rose « Annuler » (« Retirer » pour un terminé), rien n'est annulé sans toucher la tuile ; le fond rouge plein disparaît. Depuis la v1.4.290 (`USR-2026-11-10-003` : « virer la petite croix en haut, c'est moche »), plus de ✕, ni sur l'accueil ni dans Télécharger : toucher la carte, glisser à droite ou Échap referment.

**SEENIT-DOWNLOAD-025** — Un titre téléchargé est suivi (`USR-2026-12-23-004`, #1232 : « Un film que je lance le téléchargement doit automatiquement être suivi », puis « idem série »). Dès que Radarr ou Sonarr accepte une demande, quel que soit l'écran (fiche, popup, version précise, relance), qu'elle attend une version (`SEENIT-DOWNLOAD-012`) ou que la sortie est programmée, le film ou la série entre dans le suivi à l'état À voir ; un épisode ou une saison suit la série entière, une seule fois pour un lot. Identité exacte `mediaType + TMDB ID`. Un titre déjà suivi n'est jamais modifié (progression, notes, archive) ; un titre abandonné reprend. Rien n'est ajouté quand rien n'est parti (déjà disponible, erreur, annulation), et annuler un téléchargement ensuite ne retire pas le suivi. Aucun toast de plus (`SEENIT-DOWNLOAD-015`) ; un suivi impossible n'arrête jamais le téléchargement.

Correctif visuel terrain v254 : aucun nom technique de release dans la carte, même dépliée ; actions
secondaires sous « … ». Le sélecteur commun expose des choix qualité homogènes, sans jargon
d'infrastructure ni historique de transfert terminé. L'icône de téléchargement de saison est à droite
du titre Saison N, jamais dans la rangée Tout marquer vu. Ouverture et fermeture sans mutation,
choix explicite et gardes de présence/scope inchangés. TNR navigateur sur le vrai DownloadModal.
