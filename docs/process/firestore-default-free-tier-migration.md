# Migration Firestore `default` vers le quota gratuit

Ce runbook exécute la décision explicite de l’issue #23 sans changer l’identité applicative :
`default` reste la base canonique, en édition Standard et dans la multi-région `eur3`.

**État : migration réussie le 22 septembre 2026 (run 35699950625).** `default` est la seule base active ; le
préflight refuse donc toute nouvelle exécution. Une autre migration exige d'abord d'adapter `PLAN` dans
`scripts/firestore-migration-preflight.cjs`, les constantes du script Bash et les fixtures.

## Baseline vérifiée le 21 septembre 2026

- `default` : Standard, `eur3`, `freeTier=false`, Delete Protection activée, PITR désactivé ;
- `ai-studio-seenit-065aead8-cc5a-4b86-9f25-dd812194ffa4` : Enterprise, `us-west1`,
  `freeTier=true`, Delete Protection/PITR désactivés ;
- la base AI Studio n’a produit aucune série temporelle de lecture, mise à jour temps réel, écriture ou
  suppression gérée pendant les sept derniers jours, mais occupe entre **21,671 MiB et 26,116 MiB** ;
- `default` ne possède aucun index composite manuel dans la console ; toute exception d’index/TTL ou tout
  trigger Firestore découvert par le préflight bloque la bascule ;
- le code PWA/APK et Firebase Admin ciblent uniquement `default`.

La base AI Studio est donc inactive, mais pas vide. Elle est exportée et restaurée dans une base de
répétition Enterprise avant toute suppression. Son contenu n’est jamais journalisé : seuls le nombre de
documents, les noms de groupes de collections et un SHA-256 déterministe sont exposés. Le parcours du
digest utilise `showMissing=true` et suit récursivement les parents inexistants afin d’inclure aussi les
documents de sous-collections « orphelines » invisibles à une requête SDK ordinaire.

## Autorité et rôles temporaires

Le workflow utilise l’identité WIF sans clé
`seenit-github-deployer@gen-lang-client-0201895414.iam.gserviceaccount.com`. Pour la fenêtre de migration,
le propriétaire lui ajoute puis retire immédiatement après succès :

- `roles/datastore.owner` ;
- `roles/storage.admin` ;
- `roles/firebaserules.admin` ;
- `roles/run.admin` ;
- `roles/eventarc.viewer` ;
- `roles/cloudfunctions.viewer`.

Le rôle existant `SeenIt FinOps Inventory Viewer` reste inchangé. Aucune clé JSON n’est créée.

## Déclenchement borné

Le contrôleur n’accepte qu’un commentaire du propriétaire sur #23, avec le projet et le SHA `main` exacts :

```text
/migrate-firestore-default project=gen-lang-client-0201895414 sha=<SHA_MAIN>
```

La commande est idempotente côté orchestration : elle refuse une topologie déjà migrée, un SHA différent,
une base inattendue, un trigger Firestore, un index/TTL non capturé ou un export existant incohérent.

## Préflight en lecture seule (#504)

Lancer le workflow `Migrate Firestore Default Free Tier` manuellement depuis `main` : il exécute uniquement
`SEENIT_MIGRATION_MODE=preflight-only`. Le tableau du run donne chaque précondition en PASS, FAIL ou SKIP (SKIP :
non applicable ou dépendante d'un FAIL). Les commandes `gcloud` passent par une allowlist de lectures et
l'activation automatique d'API est désactivée. Coût : au plus une lecture Firestore par base sondée, sauf une
éventuelle base `(default)` résiduelle, parcourue en entier pour prouver qu'elle est vide.

Sont vérifiés ensemble : projet, SHA, dépôt, fichiers de règles et d'expiration, topologie et tombstones,
métadonnées des bases, forme des requêtes du digest, index, TTL, triggers, noms et format des buckets, mode
d'invocation Cloud Run, `/api/health` canonique et droits d'écriture (`testIamPermissions`). La migration rejoue le
même préflight et s'arrête avant le premier bucket s'il échoue.

Un service est considéré public par `invoker-iam-disabled`, par `allUsers`, ou par les deux. L'IAM de production
n'est jamais assoupli pour satisfaire ce contrôle.

## Phases et reprise

`prepare → lock → export → rehearsal → cutover → restore → reopen → finalize`. Le verrou précède volontairement
l'export : un export pris pendant des écritures n'aurait pas de digest source comparable.

`migration-state.json`, conservé 30 jours comme les exports, enregistre la phase, l'export, le digest source et le
mode public d'origine, sans contenu de document. Après `ROLLBACK INCOMPLET`, reprendre par :

```text
/migrate-firestore-default project=gen-lang-client-0201895414 sha=<SHA_MAIN> resume=<RUN_ID>
```

La reprise ne supprime rien et ne rejoue que `restore → reopen → finalize`. Elle refuse un service déjà rouvert,
car réimporter l'export écraserait des écritures plus récentes. Après un rollback complet, repartir du début :
les écritures ont repris et l'ancien export est périmé.

## Séquence de bascule

1. Inventorier les bases actives, les triggers Eventarc/Cloud Functions, les index, les TTL et la liaison
   publique Cloud Run. `gcloud firestore databases list` expose l’identifiant API `default` (sans
   parenthèses) et uniquement les bases actives ; toute entrée éventuellement marquée par `deleteTime` est
   aussi exclue par sécurité. Les configurations Firebase CLI ciblent elles aussi explicitement `default` :
   dans ce projet, `(default)` désigne une autre base et ne doit jamais être utilisé comme alias. Le rollback
   ne redéploie les règles canoniques que si les règles de maintenance ont effectivement été engagées.
   Refuser toute autre divergence de la baseline.
2. Créer deux buckets privés dédiés : `EU` pour `default`, `us-west1` pour la base AI Studio. Ils restent en
   Standard, sans versioning, avec prévention d’accès public et suppression automatique après 30 jours.
3. Suspendre le mode public constaté sur `seenit-app` (contrôle IAM désactivé, `allUsers` ou les deux), puis déployer les règles
   `firestore.migration-lockdown.rules`. Les SDK serveur contournant les règles, les deux barrières sont
   nécessaires. Le service ne revient jamais en ligne avant preuve d’intégrité.
4. Attendre les requêtes en vol, calculer les digests sources, puis exporter intégralement les deux bases.
5. Créer deux bases de répétition à identifiant unique, réimporter chaque export et exiger l’égalité exacte
   des nombres de documents, groupes de collections et SHA-256. Supprimer uniquement ces bases temporaires.
6. Supprimer d’abord la base AI Studio qui porte le quota gratuit. Désactiver ensuite Delete Protection sur
   `default`, supprimer `default`, attendre que son identifiant soit réutilisable, puis la recréer en Standard
   `eur3` avec Delete Protection activée.
7. Refuser de poursuivre si la nouvelle `default` n’expose pas `freeTier=true`. Réimporter l’export, comparer
   le digest final à la source et vérifier à nouveau édition, région, quota, PITR et Delete Protection.
8. Redéployer les règles canoniques `firestore.rules`, rétablir l’accès public Cloud Run, puis vérifier
   `/api/health` et l’inventaire final.

## Rollback et état d’échec

Avant la première suppression, tout échec restaure automatiquement les règles et l’accès Cloud Run ; les
bases sources sont intactes. Si un ancien rollback a créé la base distincte `(default)`, le préflight ne
l’accepte que si ses métadonnées correspondent à l’artefact connu et si son digest prouve zéro document et
zéro groupe de collections ; elle est alors supprimée avant la création des nouveaux exports. Après la
première suppression, le gestionnaire d’erreur tente de recréer `default`, réimporte son export et compare
le digest. Il ne rouvre le trafic que si cette preuve est verte.
Sinon, Cloud Run et les règles restent verrouillés, les exports demeurent disponibles 30 jours et le run
publie l’opération exacte à reprendre. La base AI Studio supprimée reste récupérable depuis son export dédié.

## Coût et fin du chantier

Les exports facturent une lecture par document et les répétitions une écriture par document. Ce coût unique
et borné est accepté pour éliminer le coût récurrent ; les buckets expirent automatiquement. #23 reste
ouverte après la migration jusqu’aux preuves exigées de sept jours consécutifs puis d’une période de
facturation complète à 0,00 €.
