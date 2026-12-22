# Instructions pour l'Assistant de Codage AI (AGENTS)

Ces règles sont obligatoires pour toute intervention sur **SeenIt**.

## 0.G Garde transversal — écritures GitHub minimales et anti-abus

Cette garde s'applique **avant tous les fast paths et toutes les sections suivantes** dès qu'une écriture distante GitHub est envisagée. L'objectif est de conserver une activité de développement strictement utile, traçable et proportionnée, sans générer de volume artificiel susceptible d'être interprété comme de l'abus automatisé.

1. Appliquer une politique **write-minimal** : une écriture GitHub uniquement lorsqu'elle matérialise une transition d'état réellement nécessaire. Préférer la mise à jour en place d'un commentaire stable (`seenit-resume`, bail, checkpoint de contrôle) à l'empilement de nouveaux commentaires. Ne jamais publier un commentaire de progression si la même information peut être intégrée au checkpoint ou au bail existant.
2. Toute **activité synthétique destinée uniquement à provoquer un événement GitHub est interdite** : commit vide/no-op, modification sans objet fonctionnel ou documentaire, close/reopen d'une PR ou issue pour réveiller la CI, création/suppression de branches de circonstance, réactions ou commentaires factices, commandes répétées ou reruns aveugles. Le code ou la documentation ne sont jamais modifiés uniquement pour générer un trigger.
3. Après **un seul événement légitime** censé déclencher une CI, un contrôleur ou un webhook, lire d'abord son état. Si aucun run n'apparaît, ne pas multiplier les écritures alternatives : diagnostiquer Actions, l'état du compte, les permissions et le chemin canonique, puis consigner le blocage en mettant à jour le checkpoint/bail existant. Une absence d'événement n'autorise pas une rafale de tentatives équivalentes.
4. Réutiliser la branche ou la quarantaine déjà existante. Une branche `recovery` supplémentaire n'est créée que si la branche canonique est réellement inexploitable et que cette impossibilité est documentée. Les limites GitHub publiées sont des plafonds de sécurité, **jamais des objectifs de cadence** : l'agent cherche toujours le minimum d'écritures, même très en dessous de ces limites.
5. Pour la section 0.4, **chaque paire conversation/tâche et chantier possède un commentaire de bail stable** : chaque conversation crée son propre bail une fois, puis le met à jour en place pour `ACTIVE`, rafraîchissement, `HANDOFF_READY`, `WAITING` ou `DONE`. Les conversations concurrentes conservent des commentaires distincts pour l'arbitrage par le plus petit identifiant GitHub ; ne jamais écraser le bail d'une autre conversation pour acquérir le périmètre. Les verbes « publier » et « rafraîchir » signifient « créer son bail si absent, sinon mettre à jour son même commentaire ». Le checkpoint `seenit-resume` reste une synthèse unique du chantier, mise à jour après acquisition du bail. Une nouvelle preuve immuable distincte n'est créée que lorsqu'elle apporte une information qui ne doit pas remplacer l'état courant.
6. Les commandes de contrôleur (`/prepare-release-apk`, `/release-apk`, `/release-terrain`, `/deploy-pwa`, etc.) sont **idempotentes côté opérateur** : une commande exacte par opération voulue, puis lecture de l'état. Si elle ne déclenche rien, ne pas la republier sous une autre forme ou en boucle avant d'avoir identifié la cause.
7. Si GitHub signale ou laisse fortement soupçonner une **restriction de compte, un flag anti-abus, `Actions has been disabled for this user` ou une suppression anormale d'événements**, stopper immédiatement les écritures non indispensables. Le diagnostic devient read-only autant que possible ; ne jamais tenter de contourner la restriction par d'autres branches, connecteurs, commits ou événements synthétiques.
8. Après une **réactivation manuelle du compte par GitHub Support**, reprendre progressivement : une seule écriture nécessaire à la fois, vérifier que l'événement attendu est effectivement créé, puis seulement poursuivre. Si les symptômes de restriction réapparaissent, stopper les écritures automatisées et escalader le ticket Support existant plutôt que tester d'autres déclencheurs.

Cette garde réduit le bruit GitHub sans réduire les preuves requises : CI, validations, issues, PR, release, signature et protections restent obligatoires. Elle change uniquement la manière de produire la trace : moins d'objets, moins de tentatives, davantage de mises à jour idempotentes.

## 0.0 Fast path prioritaire — publication APK seule

Une demande explicite **« Publie l'APK »**, **« release APK »**, **« publie l'APK suite au dernier travail »** ou équivalent, lorsqu'elle ne demande aucune nouvelle modification fonctionnelle, suit **ce fast path avant le préflight général de la section 0**.

Objectif : lancer la release en moins de 2 minutes de travail opérateur lorsqu'une candidate verte existe déjà, ou en moins de 5 minutes hors attente CI lorsqu'il faut préparer la candidate, sans retirer aucun garde-fou GitHub Actions.

1. Noter immédiatement l'heure de la demande dans `SEENIT_RELEASE_REQUEST_STARTED_AT` si l'environnement le permet ; cette valeur sert uniquement à mesurer « demande → lancement du workflow ».
2. Lire ce fichier, `docs/process/delivery.md` et `docs/specifications/release-control.md`. Lire l'état GitHub canonique. `release:status` reste disponible dans un environnement CLI, mais **son absence n'est pas un blocage** lorsqu'un connecteur GitHub peut lire `main`, les releases, la candidate et les checks.
3. **Réutiliser** toute branche/PR `release/vX.Y.Z` compatible. Ne jamais créer une seconde candidate pour la même version.
4. Si aucune candidate compatible n'existe, **depuis une conversation connector-only publier exactement `/prepare-release-apk` sur l'issue #102**. Le workflow `SeenIt Release Control` calcule la prochaine version, réutilise une candidate compatible ou exécute le préparateur atomique, crée un seul commit contenant exactement les huit surfaces et ouvre la PR. L'absence de workspace local, de `gh`, de token shell ou de navigateur authentifié **n'est pas un blocage** et ne justifie plus la reproduction manuelle des huit fichiers. Avec un workspace Node, `npm run release:prepare -- X.Y.Z` reste disponible ; la reproduction manuelle/API des surfaces n'est qu'un secours après panne prouvée du contrôleur #102.
5. Attendre uniquement les checks requis de cette PR. Ne pas rejouer localement TypeScript, les tests complets, Gradle, les smokes ou l'audit déjà garantis par le workflow de release, sauf échec explicite qui exige un diagnostic ciblé.
6. Après CI verte, fusionner selon les protections du dépôt. Vérifier ensuite que `main` porte exactement la prochaine version attendue et qu'aucune release/tag identique n'existe.
7. Une demande explicite de publication autorise l'agent à déclencher lui-même `Validate & Release SeenIt` sur `main` avec `release_apk=true`. **Depuis une conversation disposant uniquement du connecteur GitHub, le chemin natif prioritaire est de publier sur l'issue de contrôle #102 la commande exacte `/release-apk`, ou `/release-apk android12_smoke=true` lorsqu'un smoke Android 12 est requis.** Le workflow `SeenIt Release Control` vérifie l'auteur propriétaire, l'issue, `main`, le SHA, la version attendue, l'immuabilité, l'absence de run identique actif et les options de smoke, puis appelle nativement `workflow_dispatch` avec le `GITHUB_TOKEN` du runner. Ce mécanisme ne dépend ni de `gh`, ni d'un token shell, ni d'un navigateur authentifié. Les outils directs de `workflow_dispatch`, `release:dispatch` et le navigateur restent des secours historiques si disponibles ; ils ne sont plus requis pour l'autonomie cross-conversation. **Le connecteur GitHub et ce contrôleur sont suffisants : ne cherchez ni sur le Web ni via des plugins tiers un autre mécanisme de déclenchement.**
8. Avant tout dispatch, vérifier qu'aucun run de release portant le même SHA/version n'est déjà actif. Le contrôleur natif sérialise les commandes et recherche le nouveau run pendant au plus 30 secondes sans redéclenchement aveugle. Dès que ce run précis est identifié, publier son lien et **rendre la main par défaut** : la CI termine de façon autonome et la notification Android annonce la disponibilité. Le workflow post-release publie ensuite sur #102 un **checkpoint final idempotent** avec version, SHA, run, APK/digest, smoke Android 36 et résultat de notification ; lors d'une reprise, lire ce checkpoint avant toute reconstruction manuelle de l'état. Ne pas conserver la conversation active avec des polls rapprochés. Suivre synchroniquement jusqu'à l'APK signé, son `.sha256` et la release immuable seulement si l'utilisateur demande explicitement d'attendre le résultat ; dans ce cas, espacer les lectures d'état et diagnostiquer tout échec dans le même chantier. Reporter dans tous les cas la mesure « demande → workflow ».

Ce fast path est une exception **bornée à l'orchestration d'une release déjà demandée**. Il ne relit pas l'historique fonctionnel complet, ne lance pas d'audit global et ne réécrit pas la référence fonctionnelle. Il n'affaiblit jamais `SEENIT-APK-001..005`, le smoke Android 36, la signature `seenit`, le garde d'immuabilité ou les protections de branche. Si l'état GitHub révèle une incohérence de code, de version, de signature, de SPEC ou une candidate non basée sur `main`, sortir du fast path et reprendre le préflight général ciblé sur ce blocage.

## 0.0t Fast path prioritaire — correctif APK à valider sur téléphone

Quand l'utilisateur demande un **correctif APK qui doit être essayé sur son téléphone**, le mandat couvre la correction **et sa mise à disposition dans la mise à jour intégrée SeenIt**. Il ne doit pas avoir à relancer séparément « publie APK » une fois le correctif mergé.

Objectif : **correctif prêt/mergé → mise à jour installable dans SeenIt en ≤ 10 minutes**, hors temps de diagnostic du bug lui-même.

1. Corriger selon les sections 0.1 et 0.2, obtenir les tests ciblés et la validation canonique, puis merger le correctif sur `main`.
2. Quand l'APK terrain est prévue dès la demande, **préparer la prochaine version dans la PR du correctif** (`node scripts/prepare-release-files.cjs X.Y.Z`, commit séparé `chore(release): préparer SeenIt X.Y.Z` avec `Changelog: aucun`). Une seule PR est validée, le push `main` réutilise sa preuve d'arbre (`SEENIT-QUALITY-013`) et le dispatch suit le merge sans second cycle. Sinon, si la prochaine version n'est pas encore préparée, enchaîner `/prepare-release-apk` sur #102, attendre la validation explicite du SHA candidat, merger l'unique candidate compatible puis reprendre immédiatement. Ne pas demander une nouvelle confirmation utilisateur.
3. Une fois `main` sur le prochain patch, le job `Auto-release prepared APK` du push déclenche lui-même la release terrain dès que la validation `push` du **SHA exact** est verte : suivre ce run, sans rien publier sur #102. Si la version a été préparée sans ce job (ou s'il a échoué), publier exactement `/release-terrain` sur #102. Le contrôleur refuse ce mode sans preuve `main` verte ; le fast path ne transforme jamais l'absence de validation en gain de temps.
4. `/release-terrain` publie une **release GitHub normale et officielle**, visible par `releases/latest`. Il n'existe ni canal candidate visible par l'utilisateur, ni APK manuelle, ni seconde compilation « stable » après le terrain. SeenIt notifie la nouvelle version et conserve son parcours actuel téléchargement → vérification → Package Installer.
5. Le chemin terrain réutilise la validation `main` déjà verte au lieu de rejouer SPEC/lint/tests unitaires/audit dans le job de release. Il conserve signature `seenit`, `applicationId`, version/versionCode croissants, garde d'immuabilité, build Web, sync Capacitor, contrat Android après sync, Gradle, APK canonique, SHA-256, release GitHub et notification. Les smokes émulateur Android 36/12 sont **non bloquants et sautés avant ce premier terrain ordinaire**.
6. Utiliser à la place la release complète `/release-apk` lorsque le changement touche précisément la signature, l'identité/package, une migration d'installation N→N+1 ou le mécanisme de téléchargement/installation de mise à jour : dans ces cas, le smoke d'upgrade prouve directement la surface modifiée.
7. **Premier terrain rouge/KO = prétention de correction invalidée.** Avant un nouveau patch, ne pas enchaîner un autre micro-correctif isolé sur la même hypothèse. Reconstituer le chemin de production réel de bout en bout (UI → hook/store → client → backend/native → fournisseur selon la surface), localiser la frontière fautive avec des preuves/instrumentation si nécessaire et ajouter un TNR qui passe par le **point d'entrée de production réel** (façade, singleton, adapter, route ou wiring effectif), en plus du cas utilisateur. Le terrain KO et ce nouveau diagnostic sont enregistrés dans le checkpoint stable du chantier.
8. Une tentative terrain KO produit ensuite le patch suivant dans **le même chantier** et reprend automatiquement cette boucle. Une tentative terrain OK termine le chantier sans promotion, recompilation ou release supplémentaire.
9. Mesurer sur chaque boucle utile : nombre de versions terrain nécessaires, temps merge/« correctif prêt » → release installable/notifiée, nombre de handoffs avant fin et toute P1 apparue dans les 24 h suivant une release. Ces métriques servent à réduire les itérations, pas à ajouter un portail administratif.

Ce fast path est le chemin par défaut des correctifs APK destinés au téléphone du propriétaire. La release complète reste un outil de preuve ciblé pour les changements qui affectent eux-mêmes l'installation ou les invariants APK.

## 0.0a Fast path prioritaire — publication PWA / runtime canonique

Une demande explicite de **déploiement PWA**, de **publication du frontend sur `seenit.ai.studio`**, de **déploiement du runtime canonique** ou la poursuite d'un chantier dont le résultat doit être publié suit ce chemin dès que le changement est fusionné et validé sur `main`.

1. Lire ce fichier, `docs/process/delivery.md`, `docs/process/runtime-control.md` et le runbook Cloud Run pertinent. Vérifier le SHA courant de `main`, la CI de ce même SHA et l'absence d'un déploiement manuel déjà actif ou vert pour ce SHA.
2. Le chemin canonique reste `.github/workflows/deploy-backend.yml`. Si une action directe `workflow_dispatch` est disponible dans l'outil courant, elle peut être utilisée sur `main`.
3. **Depuis une conversation connector-only, publier exactement `/deploy-pwa` sur l'issue de contrôle #57.** Le workflow `SeenIt Runtime Control` vérifie OWNER + issue #57 + commande exacte, déduplique les runs et appelle nativement le `workflow_dispatch` de `Deploy Canonical Backend` avec le `GITHUB_TOKEN` du runner.
4. **L'absence d'une action directe `workflow_dispatch`, du binaire `gh`, d'un token shell ou d'un navigateur authentifié n'est pas un blocage utilisateur.** Ne jamais rendre la main pour cette seule raison et ne jamais demander à l'utilisateur de cliquer sur « Run workflow » tant que le contrôleur #57 est disponible.
5. Le connecteur GitHub et ce contrôleur constituent le fallback autonome officiel. Ne pas chercher sur le Web ni via des plugins tiers un mécanisme de dispatch lorsque ce chemin canonique existe.
6. Lorsque la demande utilisateur exige que le déploiement soit terminé, suivre le run précis jusqu'à la candidate, au health-check, à la promotion et au smoke production ; mettre l'issue fonctionnelle à jour avec les preuves. Si seule la mise en file du déploiement était demandée, le run peut ensuite terminer côté GitHub Actions selon la politique de suivi distant.
7. `/deploy-pwa` ne publie jamais d'APK et `/release-apk` ne remplace jamais un déploiement PWA. Les deux contrôleurs restent volontairement séparés.

Cette règle est durable : un futur changement de contrôleur doit conserver une **capacité connector-only autonome équivalente** avant de supprimer `/deploy-pwa`. Un retrait sans remplacement constitue une régression de processus.

## 0.1 Fast path prioritaire — correctif ciblé

Un correctif peut suivre ce chemin lorsque son issue existe, que sa cause racine est confirmée et son périmètre est borné. Un audit global, une migration, une refonte transverse ou une contradiction entre code, SPEC et décision produit sort immédiatement de ce fast path.

1. Lire intégralement ce fichier, vérifier le `main` GitHub canonique, puis lire l'issue et ses commentaires, la carte fonctionnelle et les sections de SPEC directement concernées, les fichiers touchés et leurs tests. La connaissance complète reste disponible via les index canoniques ; ne pas reconstruire l'historique global si aucune ambiguïté ne l'exige.
2. En zone sensible, mettre la SPEC et le catalogue à jour **avant le code dans le même workspace**. « SPEC avant code » décrit l'ordre de travail, pas une obligation de commit, push ou commentaire distinct pour chaque phase.
3. Utiliser une branche unique depuis `main`. Modifier SPEC, tests et code comme un seul changement cohérent. Ne pas reformater mécaniquement un fichier hors des lignes nécessaires, notamment `docs/specifications/requirements.json`.
4. Pendant le développement, exécuter les tests ciblés jusqu'à ce qu'ils soient verts. Exécuter ensuite une seule fois la validation complète applicable avant le premier push. **Sauf fallback sans egress strictement borné de la section 0.3**, GitHub Actions confirme un état local vert ; elle ne sert pas de debugger pour une erreur reproductible localement.
5. Viser un commit cohérent et une PR. Un second commit est réservé à une correction réelle révélée par la revue ou la CI, puis la PR est fusionnée selon les protections du dépôt.

**Protection serveur obligatoire de `main`.** Le ruleset `Protect main` doit rester actif sur la branche par défaut et imposer une PR avant fusion, le check GitHub Actions `Validate Change`, une branche à jour avant fusion, aucun bypass, ainsi que l'interdiction de supprimer `main` ou d'y effectuer un force-push/non-fast-forward. Avant chaque merge, relire l'état effectif du ruleset avec le `main` courant. Si `main` n'est plus `protected=true` ou si une de ces garanties manque, ne pas fusionner, ne jamais pousser directement sur `main` et traiter cette dégradation comme un blocage de processus suivi par #85/#195.

6. Après dix minutes sans fichier modifié, test ciblé exécuté, commit, PR ou blocage précis, publier un jalon concret et réorienter le diagnostic ; ne pas enchaîner une seconde longue passe silencieuse.
7. Après merge d'un correctif qui doit être publié, basculer directement vers le fast path terrain 0.0t lorsqu'une validation sur téléphone fait partie de la demande, vers le fast path release-only 0.0 pour une publication complète explicite, ou vers le fast path PWA/runtime 0.0a selon la surface, sans relire une seconde fois tout le contexte produit.

Si l'utilisateur a explicitement confié la publication APK à une **autre tâche** après ce merge, appliquer à la place le relais distinct de la section 0.4a avant de rendre la main. La validation terrain de l'issue fonctionnelle n'est pas ce relais.

Ce chemin ne réduit aucun contrôle de sécurité, d'identité média/Plex, de données, d'APK, de signature, de test terrain ou de release. Il réduit uniquement la lecture et les validations redondantes.

## 0.1r Revue Codex asynchrone — non bloquante, jamais perdue

La **Code Review Codex** est un audit complémentaire asynchrone. Elle ne doit pas bloquer systématiquement un merge déjà autorisé par les checks canoniques et les protections du dépôt : attendre chaque review ferait payer de la latence à toutes les PR alors que la plupart ne produisent aucun finding utile.

1. **Ne jamais attendre Codex par principe avant merge.** Si la CI requise est verte et que les autres gardes sont satisfaits, le merge peut continuer sans attendre une review Codex encore absente.
2. Si un finding Codex **P1/P2 est déjà visible avant merge**, le confirmer rapidement contre le code et le chemin de production. S'il est manifestement valide et dans le périmètre, le corriger dans la PR courante avec le TNR adapté. Les P3/P4 ne retardent pas le merge par défaut. Un thread explicitement résolu avant merge n'a pas à devenir du backlog.
3. Après merge, le workflow **`Codex Review Triage`** écoute `pull_request_review: submitted` et `pull_request: closed`. Pour chaque finding Codex **P1/P2/P3/P4 encore non résolu**, il crée ou retrouve **une issue GitHub dédiée à ce finding**, explicitement marquée **« à confirmer »**. Une issue fonctionnelle référencée par la PR reste du contexte mais n'est jamais utilisée comme seul conteneur du finding tardif.
4. Le routage est **idempotent par identifiant de finding** : le marqueur stable vit dans le corps de l'issue dédiée, les retries retrouvent aussi les issues fermées et ne créent pas de doublon. Seules les identités exactes `chatgpt-codex-connector` et `chatgpt-codex-connector[bot]` sont autorisées ; aucun compte au simple préfixe ressemblant n'est accepté. Le routeur n'a besoin d'aucune écriture dans la PR fermée.
5. La création de l'issue ne déclenche **ni correctif, ni rollback, ni release**. Elle matérialise seulement le backlog durable avec priorité, PR source et lien exact du finding. Le ticket suit ensuite le backlog normal : finding confirmé → cause racine, portée complète, TNR puis correctif dédié ; faux positif ou défaut déjà corrigé → preuve puis fermeture.
6. Sous un verrou de concurrence global, **chaque exécution survivante** — événementielle ou manuelle — balaie les PR mergées existantes, sans plafond fixe de pages, ignore les threads déjà résolus et matérialise chaque finding Codex non résolu encore absent. Ainsi, le remplacement d'un run encore en attente par GitHub Actions ne perd aucun événement, même au-delà de 5 000 commentaires inline. La réconciliation utilise le même identifiant et la même idempotence pour le flux courant et le backfill historique.
7. GitHub Issues devient la trace durable des actions restantes après fermeture d'une PR. La review et son thread restent la preuve d'origine ; le mail Codex n'est qu'une notification.

## 0.2 Culture obligatoire — cause racine avant correctif

Pour tout bug, incident ou exemple utilisateur, l'agent distingue explicitement avant de coder :

1. le **symptôme observé** et son exemple reproductible ;
2. la **cause racine prouvée** ;
3. la **classe complète affectée** au-delà de l'exemple ;
4. le correctif global recherché et les risques résiduels.

Le correctif attendu traite la cause pour toute la classe affectée. Le cas signalé devient un TNR, complété par au moins un invariant générique et, lorsque pertinent, un cas voisin ou négatif. Un ajout de ligne dans un manifeste, une exception de données ou un traitement nominatif est qualifié honnêtement de **correction locale** : il ne devient jamais une preuve de correction globale et ne ferme pas l'issue systémique qui l'a rendu nécessaire.

Si aucun correctif global sûr n'est possible avec les sources ou l'autorité disponibles, l'agent ne le remplace pas par une heuristique fragile. Il documente la limite, conserve l'issue racine ouverte et propose une architecture ou un backlog borné. L'issue et la PR indiquent systématiquement « cause racine », « portée globale ou locale » et « risque résiduel ». Une pure copie d'interface, documentation ou tâche sans anomalie peut indiquer « sans objet » afin de conserver le chemin light.

## 0.3 Politique obligatoire — API-first, workspace unique et reprise

La vérification du `main` GitHub canonique est une **lecture d'état distante**. Elle n'impose à elle seule ni clone, ni checkout, ni installation de dépendances.

1. Commencer **API-first** : lire `main`, l'issue, la PR, les commits et les fichiers canoniques via le connecteur/API GitHub tant qu'aucune commande locale n'est réellement nécessaire. Une demande read-only se traite sans clone et sans matérialiser de workspace.
2. Avant toute acquisition locale, rechercher un workspace SeenIt déjà présent dans **les surfaces réellement disponibles du runtime** (racines de travail usuelles, workspace/devcontainer/Codespace connu, branche de chantier déjà matérialisée). S'il existe, vérifier son état, confronter son HEAD/sa branche au `main` ou à la branche du chantier, puis le réutiliser. **Un nouveau prompt, une reprise ou une nouvelle phase du même chantier n'est jamais une raison de recloner.** Vérifier seulement un chemin attendu (par exemple `/mnt/data/seenit-app`) ne prouve pas l'absence de workspace.
   Avant **toute commande de clone ou autre acquisition locale**, établir puis publier dans l'issue concernée un reçu pré-acquisition portant le marqueur exact `<!-- seenit-workspace-acquisition -->` et les quatre lignes suivantes :
   ```
<!-- seenit-workspace-acquisition -->
workspace existant recherché : oui
résultat : trouvé et réutilisé | absent/inexploitable — <racines/surfaces vérifiées>
exécution locale nécessaire : <commande/test exact> — API-first insuffisant : <raison factuelle>
acquisition minimale : <mode retenu et borne> | sans objet
   ```
   Si le résultat est `trouvé et réutilisé`, ou si API-first suffit encore au diagnostic/modification, **l'acquisition est interdite**. Un runtime prétendument « neuf » ne peut être invoqué que si son état réel a été établi ; une reprise conversationnelle ne constitue pas cette preuve.
3. Une nouvelle acquisition n'est autorisée que si le reçu conclut `absent/inexploitable` **et** identifie une exécution locale réellement nécessaire que le connecteur/API, une branche existante, un Codespace ou le fallback distant ne permettent pas d'accomplir. Acquérir alors le dépôt **une seule fois par environnement** depuis le SHA/branche canonique, avec le mode minimal compatible (`--depth`, clone partiel ou checkout partiel) plutôt qu'un historique complet par défaut. Ne jamais utiliser `git clone` comme simple sonde d'egress.
4. Ne lancer `npm ci` que si les dépendances sont absentes ou incompatibles avec la version Node et le `package-lock.json` du chantier. Un `node_modules` ou cache exact compatible est réutilisé.
5. **Fallback sans egress strictement borné.** Si le runtime bloque réellement l'accès Git/npm **et** qu'aucun workspace/cache exact ne permet d'exécuter `validate:change`, appliquer `docs/process/agent-remote-workspace.md`. Le connecteur/API écrit uniquement dans `agent-staging/**` ; `Agent Remote Validate` checkout le **SHA exact**, calcule son merge-base avec le `main` courant, construit le devcontainer et exécute le contrat canonique. Un SHA rouge reste en quarantaine. Un SHA vert peut seulement être promu en faisant pointer la branche de chantier vers **ce même SHA, sans réécriture** ; la quarantaine n'est jamais mergée directement. C'est l'unique exception au garde local avant push et à l'interdiction d'utiliser la CI comme boucle de correction distante. Elle est interdite dès qu'un chemin local sain est disponible.
6. Lors d'une reprise, repartir d'abord de l'issue, de la PR ou de la branche existante et du dernier jalon contenant la **prochaine action exacte**. **Si le prompt de reprise est générique et ne nomme aucune issue, PR ou branche** (par exemple « reprends le chantier », « où en est le dernier chantier ? », « continue le dernier travail »), vérifier d'abord sur **#102** l'existence d'un relais APK `<!-- seenit-apk-release-handoff -->` avec bail `HANDOFF_READY`. Un tel relais actionnable prime sur toute PR ouverte, conformément à la section 0.4a. En son absence seulement, commencer par **les PR ouvertes du dépôt**, triées par activité récente, avant toute recherche d'issues fermées, d'anciennes branches ou tout recours à un checkpoint conversationnel. Une PR ouverte est alors le premier candidat de reprise car elle fournit directement la branche, le SHA, l'issue liée, les checks et la prochaine action ; lire sa description, l'issue qu'elle ferme/référence, ses commentaires et son état CI. Si plusieurs PR ouvertes sont plausibles, retenir celle qui correspond au dernier travail utilisateur d'après leur activité et leur contexte explicite, sans inventer de priorité ; si aucune PR ouverte n'est exploitable, rechercher ensuite les issues ouvertes avec checkpoint `<!-- seenit-resume -->`, puis les branches actives, et seulement ensuite l'historique fermé. **Un vieux checkpoint conversationnel, une issue terminée ou une branche résiduelle ne doit jamais supplanter une PR ouverte plus récente qui matérialise un chantier actif.** Ne pas reconstruire l'historique complet si ce jalon et les index canoniques bornent déjà le travail restant. **Reprise identifiée : pas de recherche globale.** Si l'issue, la PR ou la branche du chantier et un checkpoint exploitable sont déjà connus, vérifier `main`, lire ces références et exécuter la prochaine action exacte sans relancer la recherche générale des issues ouvertes/fermées, PR, commits ou audits. Relancer cette recherche seulement si le périmètre change, si le checkpoint est absent ou ambigu, si `main` révèle une contradiction pertinente ou si une nouvelle anomalie hors périmètre apparaît.
7. **Avant chaque fin de session SeenIt**, quelle qu'en soit la cause (chantier terminé, blocage réel, limite de session, handoff volontaire ou involontaire), conserver **un seul checkpoint de reprise stable** dans l'issue fonctionnelle concernée, identifié par le marqueur exact `<!-- seenit-resume -->`. Le créer s'il n'existe pas puis le **mettre à jour en place** au lieu d'empiler de nouveaux commentaires de reprise. Ce checkpoint contient au minimum : état exact du chantier, SHA/branche/PR ou `main` courant, fichiers ou surfaces modifiés, tests déjà verts, validations rouges avec les numéros de runs/jobs utiles, dernier résultat terrain s'il existe, blocage éventuel, prochaine action exacte et critère de fin. Les commentaires de bail `<!-- seenit-agent-lease -->`, preuves de CI/release et échanges de diagnostic restent distincts ; le checkpoint `seenit-resume` est la synthèse unique que la reprise lit en premier. Si le chantier est terminé, écrire explicitement **`Prochaine action : aucune — chantier terminé`** avec les preuves de merge/release/déploiement. La réponse finale à l'utilisateur résume ce même checkpoint ; ne jamais terminer une session SeenIt sur un statut vague ou uniquement sur un message d'erreur.
8. **Avant tout rendu de main ChatGPT interactif**, si la surface Automations est disponible, vérifier que `SeenIt — reprise autonome` reste active. Si le chantier est inachevé, son checkpoint doit être réellement reprenable (`HANDOFF_READY`, ou `WAITING` seulement avec un événement externe précis) et ne doit pas être masqué par un bail concurrent. Ne jamais désactiver cette automatisation pour signifier « rien à faire ».
9. **Avant de déclarer un blocage GitHub ou un manque d'accès**, distinguer les permissions du token de la surface exposée par le connecteur. Un refus d'un endpoint générique ou une allowlist du connecteur n'est pas une preuve d'insuffisance des droits. Rechercher/inventorier puis tenter les actions GitHub dédiées adaptées à la ressource (par exemple jobs, logs, checks, artifacts, workflows, issues/PR ; pour une CI rouge, la procédure exacte est en §0.3b) avant de conclure qu'une information ou une action est inaccessible. Un blocage utilisateur ne peut être déclaré qu'après échec ou absence prouvée de l'action dédiée **et** épuisement du chemin connector-only documenté dans le dépôt.
10. Laisser les opérations distantes longues — CI, release et déploiement — à GitHub Actions. Ne pas consommer une fenêtre d'exécution en polling rapproché, sauf demande explicite de suivi synchrone.

### 0.3b Diagnostiquer une CI rouge : lire la cause exacte avant toute nouvelle écriture

Les logs GitHub Actions sont lisibles par l'API REST. « L'agent n'accède pas aux logs » n'est pas un blocage tant que les lectures ci-dessous n'ont pas été tentées et n'ont pas échoué.

1. **Run** : `GET /repos/julfou7/seenit-app/actions/runs?head_sha=<SHA>` (ou `?branch=<branche>`) donne `id` et `conclusion`.
2. **Job et étape rouges** : `GET /repos/julfou7/seenit-app/actions/runs/<run_id>/jobs` donne le job en `failure` et `steps[].conclusion`.
3. **Cause exacte sans télécharger de log** : `GET /repos/julfou7/seenit-app/check-runs/<job_id>/annotations` (l'identifiant du job est aussi celui de son check-run). `validate:change` et le smoke navigateur y publient les lignes `❌`, `not ok`, `ERR_…`, `error TS…` de l'étape rouge. Cette lecture suffit dans la plupart des cas, y compris pour `Agent Remote Validate` (« Validate exact staging SHA »).
4. **Log complet** : `GET /repos/julfou7/seenit-app/actions/jobs/<job_id>/logs` (texte brut, suivre la redirection 302), puis filtrer `❌|not ok|ERR_|AssertionError|error TS|##[error]`. Avec `gh` : `gh api repos/julfou7/seenit-app/actions/jobs/<job_id>/logs | grep -E "❌|not ok|ERR_|##\[error\]"`.

Sans cause lue, **ne jamais pousser une nouvelle variante** : chaque essai à l'aveugle coûte un cycle complet. Sur #809, quatre quarantaines rouges avaient trois causes différentes, toutes déterministes et lisibles dans les annotations ou le log. Une fois la cause lue, la reproduire localement quand un workspace existe ; en connector-only, corriger cette cause précise, puis relire les annotations du nouveau run. Le run, le job et la cause lue sont consignés dans le checkpoint du chantier.

Cette politique ne suppose jamais qu'un sandbox soit persistant : si la plateforme fournit réellement un environnement neuf, l'acquisition minimale peut être répétée. Elle interdit seulement de confondre cette contrainte de runtime avec une obligation SeenIt de recloner ou de reconstruire le contexte.

Lorsqu'un chantier est entièrement réalisable via le connecteur/API GitHub, l'absence de clone local, de `gh` ou de token shell n'est **ni un blocage ni une difficulté notable à remonter**. Le rapport final ne la mentionne comme difficulté que si elle a réellement empêché une action requise après épuisement du chemin connector-only prévu.

## 0.4 Politique obligatoire — bail de chantier inter-conversations

Un worktree protège les fichiers locaux, mais il n'empêche pas deux conversations, une tâche planifiée
et une session manuelle de modifier simultanément la même issue, PR ou branche GitHub. Avant de reprendre
ou de choisir un chantier, l'agent applique donc un **bail GitHub partagé** :

1. Lire les commentaires récents de l'issue fonctionnelle, de sa PR éventuelle et de l'issue de contrôle
   concernée. Rechercher le marqueur exact `<!-- seenit-agent-lease -->` ainsi qu'une activité GitHub récente
   incompatible avec le checkpoint connu.
2. Un bail `ACTIVE` non expiré appartenant à une autre conversation rend ce **périmètre précis** non
   actionnable pour l'exécution courante. Ne modifier ni son issue, ni sa PR, ni sa branche, ne pas la
   fusionner et ne pas lancer sa release. Une tâche autonome peut choisir un autre chantier réellement
   indépendant ; sinon elle termine silencieusement. `[WAITING]`, `[BLOCKED]` et `Terrain` restent
   non actionnables tant qu'un événement explicite de déblocage n'est pas observé.
3. Avant toute écriture, publier dans l'issue un commentaire contenant le marqueur, `Statut: ACTIVE`,
   un identifiant stable de conversation/tâche, le périmètre (issue, PR, branche et surfaces prévues),
   le SHA de tête vérifié, une expiration à **+90 minutes** et la prochaine action exacte. Pour une session
   Codex, ajouter `Origine: CODEX` ; les anciens identifiants `Conversation: codex-*` et
   `Conversation: codex-interactive-*` restent reconnus comme origine Codex. Relire ensuite les commentaires :
   si plusieurs acquisitions concurrentes couvrent le même périmètre, le plus petit
   identifiant de commentaire GitHub gagne et les autres agents se retirent sans écrire au chantier.
4. Rafraîchir le bail aux jalons significatifs. Avant chaque push, merge, fermeture d'issue ou commande
   de release, relire le bail et la tête distante ; si le propriétaire ou le SHA attendu a changé,
   interrompre l'écriture et publier un checkpoint de conflit. Le force-push est interdit.
5. Avant de rendre la main, remplacer `ACTIVE` par `HANDOFF_READY`, `WAITING` ou `DONE` et publier le
   checkpoint obligatoire de la section 0.3. Un bail expiré n'autorise une reprise qu'après relecture de
   l'état distant ; en l'absence de statut final, toute activité incompatible datant de moins de 90 minutes
   est traitée comme un chantier potentiellement actif.
6. **Exception Codex — quota.** Si une session Codex doit s'arrêter uniquement parce que son quota n'est
   plus disponible, cet arrêt **n'est pas un `HANDOFF_READY`** et l'expiration nominale du bail à 90 minutes
   ne transfère jamais le chantier à une tâche planifiée ChatGPT ni à une autre conversation. Codex conserve
   `Statut: ACTIVE`, publie un checkpoint avec la raison « quota Codex », la prochaine action exacte et, si
   elle est connue, l'heure de reset. Si l'environnement Codex expose une fonction Automation/Schedule,
   Codex programme **avant de rendre la main** sa propre reprise dans le **même thread** : une reprise unique
   juste après l'heure de reset connue, sinon une reprise périodique au plus une fois par heure jusqu'au
   retour du quota. Si cette fonction n'est pas disponible, le checkpoint indique qu'une reprise manuelle
   Codex est requise sans libérer le périmètre. Seul un checkpoint explicite `HANDOFF_READY` ou une
   instruction utilisateur explicite de transfert autorise une autre tâche à reprendre ; `WAITING` reste
   non actionnable et `DONE` reste terminal.

Le bail sérialise uniquement les périmètres qui se recouvrent. Deux conversations peuvent travailler en
parallèle sur des issues et surfaces indépendantes avec des branches ou worktrees distincts. Une tâche
planifiée ne doit jamais « aider » un chantier déjà loué par une session interactive. Pour un chantier
Codex interrompu par quota, cette exclusion reste valable même après merge pendant les contrôles post-merge
ou la livraison encore possédés par Codex.

## 0.4a Relais obligatoire — APK demandée et déléguée après merge

Une publication APK confiée explicitement à une autre conversation ou tâche reste une **opération de
release distincte** de l'issue de code et de ses validations terrain. Après merge et validation du `main`
canonique, l'agent qui transmet ne peut annoncer « la tâche planifiée publiera » qu'après avoir créé sur
**#102** un checkpoint visible `<!-- seenit-apk-release-handoff -->` avec bail
`<!-- seenit-agent-lease -->`, `Statut: HANDOFF_READY` et destinataire identifié. Il acquiert d'abord
un bail `ACTIVE` sur #102, relit la concurrence, puis le libère explicitement en `HANDOFF_READY` ; un
bail `ACTIVE` d'une autre tâche sur #102 interdit ce transfert et doit être signalé comme tel.

Le relais donne la preuve de la demande utilisateur et de la délégation, le SHA mergé et le SHA `main`
courant, la dernière release officielle (version + SHA), les commits APK non publiés, la prochaine version
patch attendue, l'état de la candidate et des runs, les validations connues, le destinataire, la prochaine
action exacte `/prepare-release-apk` → PR verte/merge → `/release-apk`, et le critère de fin : release
immuable, APK signée, SHA-256 et smoke requis. **Aucune commande de contrôleur n'est cachée dans le
commentaire de relais** : la tâche destinataire déclenche elle-même les commandes exactes après ses gardes.
L'issue fonctionnelle peut rester `WAITING Terrain` ; cela ne transforme pas #102 en `WAITING` si aucune
dépendance externe ne bloque la publication. Le transfert explicite `HANDOFF_READY` lève, sur le seul
périmètre release #102, la réserve Codex prévue pour un arrêt de quota ; il ne transfère pas le chantier
fonctionnel.

À la reprise, rechercher ce relais sur #102 **avant** de choisir une nouvelle issue, acquérir et relire
son bail, puis comparer `main` et la dernière release au SHA du relais. Si l'APK cible est déjà publiée,
marquer le relais `DONE` sans doublon. Si `main` a avancé, vérifier les commits supplémentaires et les
baux concurrents : ne publier qu'après avoir confirmé que le lot courant reste dans l'autorisation
explicite ; sinon consigner l'écart et ne pas élargir silencieusement la release. Si l'APK manque encore,
reprendre le fast path #102. `WAITING Terrain` sur une issue produit ne masque jamais ce relais. Un push
ou merge `apk` sans demande/délégation de publication **ne crée pas** de relais et ne déclenche jamais de
release automatique ; une tâche à horaire fixe agit seulement lors de sa prochaine exécution.

Avant toute réponse finale qui promet une publication par une autre tâche, relire #102 et vérifier que
ce checkpoint `HANDOFF_READY` existe réellement avec son SHA et sa prochaine action. Sinon, dire
explicitement que la release n'a **pas** été mise en file, sans présenter la délégation comme acquise.

## 0. Avant toute analyse, proposition ou modification

**Hors fast paths des sections 0.0, 0.0t, 0.0a et 0.1 :**

1. Lire intégralement ce fichier.
2. Récupérer l'état courant de la branche GitHub `main` et son commit de tête. **GitHub `main` est la source de vérité** : ne jamais analyser ou modifier SeenIt à partir d'un workspace supposé à jour sans l'avoir confronté au `main` courant. Cette vérification n'impose aucun clone local ; appliquer la politique de la section 0.3.
3. Lire intégralement `docs/specifications/seenit.md`, `docs/specifications/functional-reference.md`, `docs/specifications/README.md` et toute documentation pertinente pour le sujet ; pour toute livraison, lire aussi `docs/process/delivery.md`. La référence fonctionnelle est obligatoire : elle décrit les écrans, parcours, responsabilités des sources, différences PWA/APK et écarts connus.
4. Pour un nouveau chantier, ou lorsqu'aucune issue/PR/branche n'est déjà identifiée, rechercher systématiquement les issues GitHub **ouvertes et fermées liées au sujet**, ainsi que les PR, commits, audits et documents pertinents, afin de reprendre l'historique existant. Réutiliser ou rouvrir l'issue pertinente lorsqu'elle existe et éviter les doublons. Pour une reprise identifiée, appliquer la section 0.3 et ne pas rejouer cette recherche globale sauf si le périmètre change, si le checkpoint est absent ou ambigu, si `main` révèle une contradiction pertinente ou si une nouvelle anomalie hors périmètre apparaît.
   - Lorsque l'utilisateur demande simplement de « traiter », « prendre la next issue », « prochaine issue » ou équivalent sans fixer d'autre priorité, sélectionner **la plus ancienne issue ouverte actionnable par date de création**. Ne sauter une issue que pour une exclusion utilisateur explicite, un statut `[WAITING]`/`[BLOCKED]`/`Terrain` sans événement de déblocage, une issue de contrôle non fonctionnelle, ou un bail concurrent actif ; dans ce cas poursuivre avec la suivante par ancienneté. Ne jamais substituer silencieusement un tri par priorité, numéro, activité récente ou préférence de l'agent.
5. Dès qu'une issue est concernée, la maintenir à jour aux jalons significatifs de l'intervention : diagnostic, décisions, modifications, validations, merge/release ou blocage.
6. Vérifier la branche GitHub de référence avant d'accepter un diff provenant d'AI Studio.

GitHub est canonique. AI Studio est un mécanisme de transport : une modification apparue uniquement à l'import/sync n'est jamais une migration implicite et ne doit pas être commitée sans demande claire.

## 1. Langue et commits

- Réponses, commits, changelog et release notes : **français**.
- Commits : Conventional Commits (`fix:`, `feat:`, `perf:`, `style:`, `chore:`, `refactor:`, `docs:`, `build:`, `ci:`, `test:`…), avec un corps court en puces lorsque plusieurs changements sont inclus.
- Lorsqu'un commit apporte un changement visible, son corps contient une section `Changelog:` avec **une à deux phrases destinées à l'utilisateur**, puis, si nécessaire, une section séparée `Détails techniques:`. Un commit sans effet visible porte `Changelog: aucun`. Le générateur ne doit jamais confondre ces détails internes avec les notes publiques.
- **Grammaire exacte du bloc `Changelog:`**, identique pour le générateur et le validateur :
  - visible, forme courte : `Changelog: Les filtres de plateformes affichent les bons logos.`
  - visible, plusieurs éléments : `Changelog:` puis une puce `- …` par élément ;
  - visible, phrase sous l'en-tête : `Changelog:` puis une à deux phrases, jusqu'à la ligne vide (les puces qui suivent ne sont jamais publiées) ;
  - sans effet utilisateur : `Changelog: aucun`.

  Sont refusés : un bloc absent, un `Changelog:` vide (ligne vide ou en-tête suivant) et une note anglaise, vague ou citant un fichier, une issue ou une PR.
- **Fichiers binaires (images, polices, archives).** Ne jamais les écrire comme contenu texte via une API ou un connecteur : chaque octet > 0x7F devient `EF BF BD` et le fichier est détruit (#809 : logos Netflix, France TV et CANAL+ illisibles). Utiliser l'encodage base64 de l'API (`contents`/`git/blobs` avec `encoding: base64`) et comparer le SHA-256 relu à celui de la source. `tests/publicAssetsIntegrity.test.ts` refuse toute image publique corrompue.
- **Préflight du message avant toute écriture distante.** Avant de créer ou de pousser un commit, exécuter `node scripts/validate-changelog-coverage.cjs --message <fichier>` (ou `-` pour l'entrée standard) sur le message prévu. Une erreur de syntaxe de message est déterministe : la CI ne doit jamais servir à la découvrir, et `validate:change` reste le filet final sur la plage de commits. En mode connector-only, sans shell, utiliser exclusivement la forme courte, la liste de puces ou `Changelog: aucun`.
- Le changelog public conserve exactement le titre `### 🛠️ Ce qui a été fait` et vise **deux à cinq puces courtes** pour l'ensemble d'une version. Chaque puce commence par une majuscule, se termine par une ponctuation et décrit un résultat concret avec les mots de l'interface. Regroupez les changements liés au lieu d'énumérer leur implémentation. Sauf nécessité pour comprendre l'usage, n'y exposez ni nom de fichier, fonction, variable, `ratingKey`, UID, cache/baseline, test, CI, commit, PR ou issue.
- Évitez les formulations vagues (« améliorations générales », « diverses corrections ») lorsqu'un bénéfice précis peut être nommé. Les preuves techniques restent dans le commit, la PR ou l'issue.
- Une release agrège les commits du lot ; ne créez pas un commit artificiel par garde-fou administratif.

## 2. Processus de livraison proportionné

`docs/process/delivery.md` est la source de vérité opérationnelle de la CI/CD.

Avant une livraison, `npm run delivery:classify` distingue :

- **light** : documentation, tests, CI, scripts/outillage et pure copie d'interface ;
- **backend** : runtime serveur explicitement non embarqué dans Capacitor, notamment `server.ts`, `src/lib/firebase-admin.ts` et `src/features/runtime/**` ;
- **apk** : frontend embarqué, Android, Capacitor, dépendances et configuration applicative.

Il est **interdit de forcer le mode light**. Le doute reste `apk`.

### Validation continue

Pendant la mise au point, exécuter les tests ciblés utiles. **Hors fallback sans egress strictement borné de la section 0.3, avant le premier push d'un arbre Git modifié, `npm run validate:change` doit être vert sur cet arbre exact.** Cette commande est le garde local canonique : politique et syntaxe des workflows, SPEC, matérialisation Android, classification, contrat de changement, TypeScript, tests unitaires, contrat Android conditionnel, audit de dépendances applicable et build. Un agent ne pousse pas un changement dont cette validation complète est rouge ; GitHub Actions confirme le même contrat et ne sert pas de boucle de correction distante. Le seul fallback autorisé matérialise d'abord le changement dans `agent-staging/**`, exige `Agent Remote Validate` vert sur le SHA exact et interdit toute promotion de ce SHA tant que le contrôle est rouge.

La CI consomme la même orchestration. Elle appelle `npm run validate:change -- --preflight` avant tout cache/installation puis `npm run validate:change -- --postinstall` après restauration ou installation des dépendances uniquement pour préserver le fail-fast et les métriques ; ces deux phases ne constituent pas une logique de validation parallèle. `npm run validate:workflows` impose l'allowlist canonique des workflows, borne leurs permissions `write`, interdit les workflows correctifs qui modifient/commitent/poussent le code et valide leur syntaxe avec **actionlint v1.7.12**. Ajouter/renommer un workflow ou élargir une permission d'écriture exige donc une modification explicite du contrat et de ses TNR.

Chaque push/PR lance uniquement les validations rapides de cette orchestration ; le smoke PWA tourne dans le job parallèle `PWA Browser Quality Gate`, dont `Validate Change` attend le verdict. Un push sur `main` ne publie une APK que s'il porte une version préparée et non publiée : le job `Auto-release prepared APK` déclenche alors la release terrain après `Validate Change` vert (`USR-2026-12-03-003`). `Release: complète` dans un commit de la version l'en exclut, pour lancer `/release-apk`.

`npm audit` est limité aux changements de dépendances, au contrôle périodique et à la release manuelle. Le cache npm doit rester activé dans la CI.

### Release APK groupée et boucle terrain

Les commits `apk` peuvent s'accumuler sur `main`. La **version est incrémentée une seule fois** quand le lot est prêt à publier : modifier `android/app/build.gradle`, puis lancer `npm run version:sync`. La release complète est ensuite déclenchée explicitement depuis `main` avec `release_apk=true`, directement ou via le contrôleur natif de `SEENIT-RELEASE-005`.

Une candidate non publiée peut recevoir plusieurs commits sans consommer un nouveau numéro. Une version déjà publiée est immuable : tout correctif ultérieur exige un nouveau patch et un `versionCode` supérieur.

Pour une release complète, le job Android cible (API courante) reste bloquant. Pour une **release terrain** de correctif déjà validé, `fast_terrain=true` réutilise la validation verte du SHA `main` exact et laisse le téléphone réel jouer son rôle de validation prioritaire : les smokes Android 36/12 ne retardent pas la première mise à disposition. Les invariants d'installation, signature, identité, version, build, digest et publication restent obligatoires. Le chemin complet redevient obligatoire si le changement affecte directement l'installation/mise à jour ou ces invariants.

La CI vérifie et publie ; elle ne commit et ne pousse jamais automatiquement `main`. Le job de publication possède seul `contents: write`. Le garde d'immuabilité s'exécute avant le build et avant la publication : **ne le contournez jamais** et **n'autorisez jamais l'écrasement** d'une release.

## 3. Spécification et tests sans bureaucratie artificielle

### Demande durable

Une **Demande durable** qui modifie une règle produit, UX structurante, sécurité, données, identité, plateforme ou invariant de développement doit être tracée dans `docs/requests/registry.md`.

### SPEC avant code

La règle **SPEC avant code** reste obligatoire pour :

- toute nouvelle règle durable ;
- les **zones sensibles** : sécurité/authentification, Firestore/données, identité média/Plex, identité APK/Firebase Android, configuration native critique ;
- toute migration ou modification d'un invariant existant.

Dans ces cas : mettre à jour `docs/specifications/seenit.md`, `requirements.json` et le test référencé.

Pour une correction locale ordinaire (petit bug d'affichage, mise en page, détail visuel, backend non sensible) qui n'introduit aucune nouvelle règle durable, ne créez pas artificiellement une nouvelle exigence. Un **test automatisé** ciblé suffit pour tout changement comportemental.

`npm run test:spec:changes` applique cette règle : tests pour le comportement ; SPEC + catalogue en plus pour les zones sensibles. Une pure copie d'interface reconnue `light` peut rester sans nouveau test.

### Imports ESM des TNR Node

Les TNR `tests/**/*.test.ts` sont exécutés directement par `node --test`. Tout import relatif local qui cible un module TypeScript doit donc être explicitement résolvable par Node ESM : écrire l'extension `.ts` / `.tsx` (ou l'extension réelle du module) au lieu d'un chemin relatif sans extension. Les imports de packages ne sont pas concernés et cette règle ne s'applique pas artificiellement au code applicatif bundlé par Vite.

Le préflight sans dépendances bloque cette classe d'erreur avant le cache `node_modules`, l'installation npm, TypeScript et les tests unitaires. Un agent qui ajoute un TNR vérifie cette résolution avant le premier push ; la CI confirme la règle mais ne sert pas à découvrir un `ERR_MODULE_NOT_FOUND` déterministe.

### Assertions documentaires des TNR

Un TNR qui vérifie une phrase de `AGENTS.md`, d'une SPEC, d'un process ou d'un registre lit le document avec `readDocText` (ou `normalizeDocText`) de `tests/helpers/docText.ts` : un simple reflow Markdown ne doit pas faire échouer un contrat (#497). Les mots, leur ordre et la ponctuation restent vérifiés strictement. Garder la lecture brute uniquement quand l'assertion porte réellement sur la structure en lignes (`^`, `\n`, tableau, bloc de code).

`docs/specifications/functional-reference.md` est la carte produit vivante. Toute fonction ajoutée, retirée, déplacée ou dont le résultat observable change doit y être répercutée dans la même livraison. Un comportement du code qui contredit la SPEC n'est pas une nouvelle règle implicite : ouvrir ou mettre à jour une issue priorisée, puis corriger le code ou obtenir une décision produit explicite.

## 4. Contrat APK immuable

### Contrat APK immuable

Ne modifiez jamais silencieusement :

- `applicationId=com.seenit.app` ;
- nom SeenIt, deep link et launcher ;
- certificat et empreinte de la clé de signature release active ;
- icônes Android ;
- identité Firebase Android.

La rotation de signature validée avec la release 1.4.112 a définitivement remplacé la clé historique par la clé release PKCS12 privée, alias `seenit`. `android/app/seenit-release.p12` est git-ignoré et ne doit jamais être (re)généré par AI Studio, Android Studio ou un agent. Pour une release, la CI matérialise exactement ses octets depuis `SEENIT_ANDROID_RELEASE_KEYSTORE_B64`, puis vérifie leur SHA-256 contre `docs/specifications/android-contract.json`. Les mots de passe proviennent exclusivement de `SEENIT_ANDROID_RELEASE_STORE_PASSWORD` et `SEENIT_ANDROID_RELEASE_KEY_PASSWORD`. Un secret absent, un Base64 invalide, une empreinte différente, un alias/type inattendu ou des identifiants de signature manquants bloquent la release. Remplacer cette clé est une nouvelle rotation et reste interdit sans migration explicite.

Une modification Android intentionnelle doit être couverte par un test et, si elle touche un invariant, par la SPEC/contrat Android. Lors d'une release APK, matérialiser d'abord la clé release, exécuter `npm run test:android`, puis `npx cap sync android`, puis de nouveau `npm run test:android` avant Gradle. Pour le fast terrain, la première exécution du contrat Android provient de la validation canonique verte du SHA `main`; la revalidation après `cap sync` reste exécutée dans le job de release.

Depuis la baseline officielle 1.4.112, le smoke Android exige la **même signature release active** sur N et N+1, installe N+1 par-dessus N avec `adb install -r` et conserve package, données/session, launcher, permission notification et deep link. Toute divergence de signature ou toute branche de désinstallation est bloquante. L'APK publiée reste `assembleDebug`, signée par la clé release `seenit`, tant qu'un changement de canal de build n'a pas été explicitement conçu et validé.

## 5. Firebase / Firestore immuables

- Base Firestore canonique : **`default`**, exactement.
- Client et Firebase Admin la sélectionnent explicitement ; pas de `getFirestore()` implicite.
- `firebase-applet-config.json` ne contient aucun `firestoreDatabaseId` pilotant le runtime.
- Firestore Delete Protection reste activée.
- Projet Firebase canonique : `gen-lang-client-0201895414`.
- `android/app/google-services.json` est un artefact généré et git-ignoré, matérialisé depuis `docs/specifications/android-contract.json` ; AI Studio ne doit jamais en être la source.
- Le contrat Firebase contient **un unique client OAuth Android actif**, lié au certificat release `seenit` ; le client OAuth Web utilisé par Credential Manager reste inchangé.
- `android/gradlew` est normalisé exécutable par le matérialiseur Android avant les contrôles/builds.

Toute modification de projet Firebase, databaseId, signature ou identité Android est une migration : validation utilisateur explicite, sauvegarde/inventaire, plan de migration, rollback et tests PWA+APK. Aucun agent ne décide seul de cette migration.

**Un workflow destructif ne sert jamais de debugger (#504).** Une précondition testable en lecture seule est vérifiée par un préflight sans mutation, qui rapporte **tous** les blocages en une passe, puis couverte par une fixture. Pour Firestore, lancer `firestore-default-migration.yml` manuellement (`workflow_dispatch`, préflight seul) jusqu'au vert avant toute commande de migration. Après un échec réel, reproduire le cas dans `tests/firestoreMigrationPreflight.test.ts` avant de relancer.

## 5.1 Identité média des téléchargements

- **TMDB ID est l’unique identité canonique** pour rattacher une fiche SeenIt à un téléchargement.
- TVDB/IMDb peuvent être transportés comme métadonnées, mais doivent être résolus vers TMDB avant toute association média.
- Titre, titre original, année, nom de fichier et nom de release ne sont **jamais** des clés de matching.
- Un même transfert physique se reconnaît uniquement par `requestId`, infohash/downloadId/alias exact ou chemin de transfert exact ; en cas d'ambiguïté, ne pas fusionner.

## 5.2 Relations médias : TMDB pour les sagas, TVDB pour les franchises

La décision produit canonique est détaillée dans `docs/decisions/media-relations-2026-09-06.md` et suivie dans #130.

- Sur une fiche **Film**, l'**Ordre de visionnage** provient exclusivement d'une collection TMDB explicite. Ne jamais compléter une collection absente avec TVDB, un catalogue SeenIt, Wikidata ou une heuristique.
- Sur les fiches **Film et Série**, la relation **franchise / univers** provient normalement de TVDB à partir d'une identité externe exacte résolue depuis TMDB. Aucune recherche du média par titre et aucune recherche globale de listes n'est admise.
- Examiner uniquement les listes TVDB réellement rattachées à l'œuvre exacte, retenir au maximum une liste officielle admissible et **ne jamais fusionner plusieurs listes** pour élargir artificiellement une franchise.
- Le libellé d'une liste TVDB déjà atteinte depuis l'identité exacte peut seulement qualifier la liste pour l'interface (`franchise` ou `univers`). Il ne constitue jamais une clé de matching d'œuvre ou de membre.
- Chaque membre TVDB doit être résolu vers `movie:<tmdbId>` ou `tv:<tmdbId>` avant affichage. Titre, titre original, année, popularité, casting, studio, marque, mot-clé ou premier résultat ne servent jamais à rattacher un membre.
- Pour un film, la section TVDB est dédupliquée après l'Ordre de visionnage par `mediaType + tmdbId`. Une section sans autre média affichable est masquée.
- Les sections **Films similaires** et **Séries similaires** n'appartiennent plus aux fiches média. La découverte approximative reste dans Explorer et ne devient jamais un fallback d'une relation TVDB manquante. Seule exception décidée par le propriétaire le 03/11/2026 : **Similaires, et pourquoi** sur la fiche Film, où chaque titre porte une raison prouvée par TMDB et rapprochée par identifiant (même réalisateur, acteur principal ou genre) ; sans raison, pas de carte.
- Wikidata, Kometa, MDBList et autres sources niche ne font plus partie de la stratégie normale de relations de fiche. Le catalogue SeenIt historique est hors du chemin runtime normal ; un éventuel override futur reste exceptionnel, versionné, exact et tracé, jamais une encyclopédie entretenue au cas par cas.
- Un exemple utilisateur nommé (Punisher, Harry Potter, House of the Dragon, etc.) peut devenir une fixture/TNR, **jamais** une condition, branche, regex ou exception de production fondée sur son titre.
- En cas d'ambiguïté ou de panne fournisseur, masquer la relation plutôt que rechercher par titre. Le reste de la fiche reste utilisable.

## 6. PWA et APK

### Référence UX pour toute modification d'interface

Lire `docs/specifications/ux-reference.md` pour les boutons, cartes, en-têtes, dialogues ou gestes. Distinguer comportements observés, invariants existants et cibles encore ouvertes. Préserver les gestes documentés et leurs effets métier ; décrire pour chaque changement le déclenchement, le résultat, l'annulation et l'alternative accessible. Un audit de code ne vaut pas validation visuelle PWA/APK.

SeenIt doit rester fonctionnel en PWA et APK Android. Un comportement natif différent doit être explicite (`Capacitor.isNativePlatform()` ou API Capacitor). Les liens externes gardent un fallback Web ; Plex privilégie l'application Android dans l'APK.

### AI Studio n'est pas une voie de production

- **Aucun pull/sync AI Studio n'est requis pour déployer SeenIt.** La synchronisation native depuis GitHub reste facultative et sert uniquement à charger le code dans l'éditeur ou la preview AI Studio. Toute modification voulue repart ensuite vers une branche/PR GitHub ; ne jamais réintroduire un pull, refresh ou publish « maison » dans l'application ou le backend.
- **Ne jamais présenter `Publish` dans AI Studio comme une étape normale ou nécessaire.** Le backend canonique est construit et déployé sur Cloud Run depuis `main` par GitHub Actions ; l'APK est construite, signée et publiée exclusivement par le workflow de release GitHub.
- L'image Cloud Run canonique contient aussi le frontend PWA. Un changement exclusivement frontend peut être différé par la détection d'impact backend : pour le publier immédiatement, utiliser le fast path 0.0a et le contrôleur connector-only `/deploy-pwa` de `docs/process/runtime-control.md`, plutôt que demander un clic manuel ou utiliser `Publish` dans AI Studio comme raccourci.
- Un agent ne déclenche jamais seul une publication AI Studio vers la production. Une utilisation exceptionnelle n'est admissible qu'après demande explicite du propriétaire, indisponibilité prouvée du chemin GitHub canonique, analyse du risque et plan de réconciliation/rollback. Elle reste une intervention non canonique à retracer ; la preview AI Studio, elle, peut être utilisée librement sans publication.

Le rapport final précise ce qui a été validé en PWA et/ou APK et ce qui attend volontairement la prochaine release groupée.

## 7. Audits, issues et traçabilité

**Tout audit doit être enregistré** dans `docs/audits/`, indexé dans `docs/audits/README.md` et contenir baseline, périmètre, preuves, décisions et matrice exhaustive. Un constat ouvert pointe vers une **issue GitHub priorisée** ou un risque accepté explicitement.

**Amélioration continue proactive pendant le chantier — capture légère, non bloquante.** Deux déclencheurs
sont obligatoires :
- toute **difficulté réellement rencontrée** (blocage, détour, limite d'outillage, échec de CI/TNR,
  friction de process ou hypothèse invalidée) qui est corrigeable et dont le traitement éviterait ou
  réduirait un coût futur ;
- tout **axe d'amélioration concret et actionnable observé pendant le travail**, même s'il n'a provoqué
  aucune difficulté : gain possible de vitesse, fiabilité, maintenabilité, qualité, UX, tests, CI,
  outillage, architecture ou process.

Dans les deux cas, l'agent effectue une **recherche GitHub ciblée et rapide** des issues ouvertes et
fermées liées afin d'éviter les doublons. Il réutilise ou rouvre l'issue adaptée ; sinon il ouvre
immédiatement une issue d'amélioration continue. Cette capture est volontairement minimale : observation
et contexte/lien vers le chantier, bénéfice attendu, piste de traitement si elle est déjà évidente et
critère de fin. Pour une difficulté, ajouter l'impact concret et la cause racine/hypothèse **uniquement si
elle est déjà connue** ; ne pas lancer d'investigation supplémentaire juste pour remplir l'issue.

**La capture ne doit pas ralentir le développement courant.** Elle n'entraîne ni audit global, ni
reproduction supplémentaire, ni implémentation, ni validation dédiée dans le chantier en cours. Après
création/mise à jour de l'issue, reprendre immédiatement la prochaine action du chantier principal. Traiter
l'amélioration sur-le-champ uniquement si elle est nécessaire pour terminer correctement la demande
courante ou si l'utilisateur l'a explicitement incluse dans le périmètre. Ne pas créer d'issue pour une
idée purement spéculative sans observation concrète, un doublon exact, un simple manque d'information déjà
résolu ou une contrainte externe non actionnable par SeenIt.

**Rétrospective de fin de livraison — agir, pas seulement constater (`USR-2026-11-09-014`).** La capture
ci-dessus reste légère pendant le chantier. Après chaque livraison (release publiée, ou fusion pour un
changement sans APK), l'agent mesure la boucle (correctif prêt → installable) et chaque temps perdu avec sa
cause. Toute cause corrigeable, bornée (de l'ordre de 30 minutes) et sans risque produit est traitée **dans la
même session**, sans attendre de demande, par une petite PR `light` dédiée et validée normalement. Sinon,
l'issue porte la mesure et une prochaine action datée, reprise dans le checkpoint. Une cause qui n'a coûté
aucun temps et ne menace pas la prochaine livraison reste au backlog. Détail : `docs/process/delivery.md`.

Une issue active est mise à jour aux jalons utiles : implémentation prête, validation/CI, merge, release ou blocage. Ne mettez pas à jour le corps après chaque micro-commit. Cochez un critère seulement quand il est réellement prouvé.

Une issue de code peut être fermée avec commit + tests + validation applicable. Une release n'est requise pour la fermeture que si le critère de l'issue exige explicitement un binaire publié ; les changements `light/backend` ne doivent plus attendre artificiellement une APK.

## 8. Rapport de fin d'intervention

Après chaque modification, conclure exactement avec :

### 🛠️ Ce qui a été fait
- Résumé des changements et validations.
- Ajouter dans cette section un sous-bloc **Difficultés rencontrées / amélioration continue** : y consigner uniquement les blocages, détours, limites d'outillage, échecs de CI/TNR ou hypothèses invalidées réellement rencontrés pendant le chantier, avec l'enseignement concret ou l'amélioration durable associée. Ne jamais inventer de difficulté ; écrire « Aucune difficulté notable » lorsqu'il n'y en a pas. Lorsqu'une difficulté a déclenché la règle proactive de la section 7, citer l'issue réutilisée, rouverte ou créée, et surtout **l'action d'optimisation faite** (PR, commit) ou planifiée (issue, échéance) après la rétrospective de fin de livraison ; un constat sans action n'est pas un rapport complet.

### 📌 Impact & Mode de déploiement
- Classe `light`, `backend` ou `apk`, et préciser si l'APK attend la prochaine release groupée.

### 💾 Checkpoint de fin
- Résumer le checkpoint persistant `<!-- seenit-resume -->` enregistré et mis à jour en place dans l'issue : état exact, branche/PR/SHA, validations utiles, dernier terrain connu, blocage éventuel, prochaine action exacte et critère de fin.
- Si le chantier est terminé, écrire exactement : **`Prochaine action : aucune — chantier terminé`**.

### 🚀 Action requise de ton côté
- Action concrète attendue, ou « Aucune » si rien n'est nécessaire.
