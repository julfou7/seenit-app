import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { deriveCandidateTag, prepareCandidateService } = require('../scripts/prepare-cloud-run-candidate.cjs');

const image = `us-west1-docker.pkg.dev/gen-lang-client-0201895414/cloud-run-source-deploy/seenit-app@sha256:${'a'.repeat(64)}`;
const baseOptions = {
  image,
  service: 'seenit-app',
  previousRevision: 'seenit-app-00014-wjw',
  candidateRevision: 'seenit-app-gh-12345'
};

const exportedService = `apiVersion: serving.knative.dev/v1
kind: Service
metadata:
  annotations:
    run.googleapis.com/ingress: all
  name: seenit-app
spec:
  template:
    metadata:
      annotations:
        autoscaling.knative.dev/maxScale: '2'
        run.googleapis.com/base-images: '{"default":"nodejs24"}'
        run.googleapis.com/sources: '{"default":"gs://legacy/source.tgz"}'
      labels:
        client.knative.dev/nonce: keep-me
      name: seenit-app-00014-wjw
    spec:
      containerConcurrency: 80
      containers:
      - env:
        - name: NODE_ENV
          value: development
        - name: OMDB_API_KEY
          value: legacy-omdb-secret-reference
        - name: KEEP_ENV
          value: keep-value
        image: us-west1-docker.pkg.dev/legacy/source/app:old
        resources:
          limits:
            cpu: 1000m
            memory: 512Mi
      runtimeClassName: run.googleapis.com/linux-base-image-update
      serviceAccountName: runtime@example.iam.gserviceaccount.com
  traffic:
  - percent: 100
    revisionName: seenit-app-00014-wjw
`;

test('SEENIT-RUNTIME-001 prépare une candidate image en conservant la configuration et le trafic', () => {
  const prepared = prepareCandidateService(exportedService, baseOptions);

  assert.match(prepared, /name: seenit-app-gh-12345/);
  assert.match(prepared, new RegExp(image.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(prepared, /run\.googleapis\.com\/sources/);
  assert.doesNotMatch(prepared, /run\.googleapis\.com\/base-images/);
  assert.doesNotMatch(prepared, /runtimeClassName:\s*run\.googleapis\.com\/linux-base-image-update/);

  assert.match(prepared, /run\.googleapis\.com\/ingress: all/);
  assert.match(prepared, /autoscaling\.knative\.dev\/minScale: '0'/);
  assert.match(prepared, /autoscaling\.knative\.dev\/maxScale: '2'/);
  assert.match(prepared, /run\.googleapis\.com\/cpu-throttling: 'true'/);
  assert.doesNotMatch(prepared, /run\.googleapis\.com\/(?:vpc-access-connector|vpc-access-egress|network-interfaces)/);
  // SEENIT-PLEX-012 : délai de requête porté à 900 s pour la synchro Plex complète (bornée à 10 min).
  assert.match(prepared, /\n    spec:\n      timeoutSeconds: 900\n      containerConcurrency: 80/);
  assert.equal((prepared.match(/timeoutSeconds:/g) || []).length, 1);
  const withTimeout = prepareCandidateService(exportedService.replace('      containerConcurrency: 80', '      timeoutSeconds: 300\n      containerConcurrency: 80'), baseOptions);
  assert.match(withTimeout, /timeoutSeconds: 900/);
  assert.doesNotMatch(withTimeout, /timeoutSeconds: 300/);
  assert.match(prepared, /client\.knative\.dev\/nonce: keep-me/);
  assert.match(prepared, /KEEP_ENV/);
  assert.match(prepared, /keep-value/);
  assert.match(prepared, /memory: 512Mi/);
  assert.match(prepared, /serviceAccountName: runtime@example\.iam\.gserviceaccount\.com/);
  assert.match(prepared, /name: NODE_ENV\n\s+value: production/);
  assert.doesNotMatch(prepared, /name: NODE_ENV\n\s+value: development/);
  assert.equal((prepared.match(/name: NODE_ENV/g) || []).length, 1);
  assert.doesNotMatch(prepared, /OMDB_API_KEY|legacy-omdb-secret-reference/);
  assert.match(prepared, /name: TMDB_API_KEY[\s\S]*name: TMDB_API_KEY/);
  assert.match(prepared, /name: TVDB_API_KEY[\s\S]*name: TVDB_API_KEY/);
  assert.match(prepared, /- name: SETTINGS_ENCRYPTION_KEY\n {10}valueFrom:\n {12}secretKeyRef:\n {14}key: latest\n {14}name: SETTINGS_ENCRYPTION_KEY/);
  assert.match(prepared, /percent: 100\n    revisionName: seenit-app-00014-wjw/);
  assert.match(prepared, /percent: 0\n    revisionName: seenit-app-gh-12345\n    tag: candidate-12345/);
});

test('SEENIT-COST-001 borne Cloud Run et retire tout réseau VPC payant hérité', () => {
  const unbounded = exportedService.replace(
    "        autoscaling.knative.dev/maxScale: '2'\n",
    `        autoscaling.knative.dev/minScale: '3'
        autoscaling.knative.dev/maxScale: '50'
        run.googleapis.com/cpu-throttling: 'false'
        run.googleapis.com/vpc-access-connector: costly-connector
        run.googleapis.com/vpc-access-egress: all-traffic
        run.googleapis.com/network-interfaces: '[{"network":"default"}]'
`
  );
  const prepared = prepareCandidateService(unbounded, baseOptions);

  assert.match(prepared, /autoscaling\.knative\.dev\/minScale: '0'/);
  assert.match(prepared, /autoscaling\.knative\.dev\/maxScale: '2'/);
  assert.match(prepared, /run\.googleapis\.com\/cpu-throttling: 'true'/);
  assert.doesNotMatch(prepared, /costly-connector|all-traffic|network-interfaces/);
});

test('SEENIT-COST-001 ajoute les bornes Cloud Run même si l’export historique ne les déclare pas', () => {
  const withoutBounds = exportedService.replace("        autoscaling.knative.dev/maxScale: '2'\n", '');
  const prepared = prepareCandidateService(withoutBounds, baseOptions);

  assert.match(prepared, /autoscaling\.knative\.dev\/minScale: '0'/);
  assert.match(prepared, /autoscaling\.knative\.dev\/maxScale: '2'/);
  assert.match(prepared, /run\.googleapis\.com\/cpu-throttling: 'true'/);
});
test('SEENIT-RUNTIME-001 retire command et args hérités quand ils portent la puce du conteneur', () => {
  const inheritedLaunch = exportedService.replace(
    '      - env:\n',
    `      - command:\n        - /bin/sh\n        args:\n        - -c\n        - npm run dev\n        env:\n`
  );
  const prepared = prepareCandidateService(inheritedLaunch, baseOptions);

  assert.doesNotMatch(prepared, /command:/);
  assert.doesNotMatch(prepared, /args:/);
  assert.doesNotMatch(prepared, /npm run dev/);
  assert.match(prepared, /      - env:\n/);
  assert.match(prepared, /KEEP_ENV/);
  assert.match(prepared, /image: .*@sha256:/);
  assert.match(prepared, /memory: 512Mi/);
});

test('SEENIT-RUNTIME-001 retire command et args secondaires sans perdre les ports du conteneur', () => {
  const inheritedLaunch = exportedService.replace(
    `      - env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`,
    `      - ports:\n        - containerPort: 3000\n          name: http1\n        command:\n        - legacy-launcher\n        args:\n        - --serve\n        env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`
  );
  const prepared = prepareCandidateService(inheritedLaunch, baseOptions);

  assert.doesNotMatch(prepared, /legacy-launcher|--serve|command:|args:/);
  assert.match(prepared, /      - ports:\n/);
  assert.match(prepared, /containerPort: 3000/);
  assert.match(prepared, /name: http1/);
  assert.match(prepared, /name: NODE_ENV\n\s+value: production/);
  assert.doesNotMatch(prepared, /OMDB_API_KEY/);
});

test('SEENIT-RUNTIME-001 retire les anciennes cibles à 0 % avant de créer la candidate', () => {
  const stale = exportedService.replace(
    '  - percent: 100\n    revisionName: seenit-app-00014-wjw\n',
    `  - percent: 100\n    revisionName: seenit-app-00014-wjw\n  - percent: 0\n    revisionName: seenit-app-gh-old-1\n    tag: candidate-old-1\n`
  );
  const prepared = prepareCandidateService(stale, baseOptions);

  assert.doesNotMatch(prepared, /seenit-app-gh-old-1/);
  assert.doesNotMatch(prepared, /candidate-old-1/);
  assert.equal((prepared.match(/- percent:/g) || []).length, 2);
  assert.match(prepared, /percent: 100\n    revisionName: seenit-app-00014-wjw/);
  assert.match(prepared, /percent: 0\n    revisionName: seenit-app-gh-12345\n    tag: candidate-12345/);
});

test('SEENIT-RUNTIME-001 retire une ancienne cible taguée dont le 0 % est implicite', () => {
  const staleImplicitZero = exportedService.replace(
    '  - percent: 100\n    revisionName: seenit-app-00014-wjw\n',
    `  - percent: 100\n    revisionName: seenit-app-00014-wjw\n  - revisionName: seenit-app-gh-old-1\n    tag: candidate-old-1\n`
  );
  const prepared = prepareCandidateService(staleImplicitZero, baseOptions);

  assert.doesNotMatch(prepared, /seenit-app-gh-old-1/);
  assert.doesNotMatch(prepared, /candidate-old-1/);
  assert.equal((prepared.match(/- percent:/g) || []).length, 2);
  assert.match(prepared, /percent: 100\n    revisionName: seenit-app-00014-wjw/);
  assert.match(prepared, /percent: 0\n    revisionName: seenit-app-gh-12345\n    tag: candidate-12345/);
});

test('SEENIT-RUNTIME-001 refuse une cible non taguée sans pourcentage explicite', () => {
  const unsafe = exportedService.replace(
    '  - percent: 100\n    revisionName: seenit-app-00014-wjw\n',
    `  - percent: 100\n    revisionName: seenit-app-00014-wjw\n  - revisionName: seenit-app-other\n`
  );

  assert.throws(() => prepareCandidateService(unsafe, baseOptions), /sans pourcentage explicite/);
});

test('SEENIT-RUNTIME-001 refuse toute autre cible de trafic active', () => {
  const unsafe = exportedService.replace(
    '  - percent: 100\n    revisionName: seenit-app-00014-wjw\n',
    `  - percent: 100\n    revisionName: seenit-app-00014-wjw\n  - percent: 1\n    revisionName: seenit-app-other\n`
  );

  assert.throws(() => prepareCandidateService(unsafe, baseOptions), /exclusivement fixé/);
});

test('SEENIT-RUNTIME-001 ajoute NODE_ENV=production quand le service exporté n’a pas de bloc env', () => {
  const noEnv = exportedService.replace(
    `      - env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`,
    '      - image:'
  );
  const prepared = prepareCandidateService(noEnv, baseOptions);

  const envIndex = prepared.indexOf('      - env:');
  const nodeEnvIndex = prepared.indexOf('- name: NODE_ENV');
  const imageIndex = prepared.indexOf('        image:');
  assert.ok(envIndex >= 0, 'le bloc env doit être ajouté au conteneur');
  assert.ok(nodeEnvIndex > envIndex, 'NODE_ENV doit appartenir au bloc env ajouté');
  assert.ok(imageIndex > nodeEnvIndex, 'le bloc env doit précéder le champ image');
  assert.match(prepared, /name: NODE_ENV\n\s+value: production/);
});

test('SEENIT-RUNTIME-001 force NODE_ENV quand env et image sont des champs secondaires du conteneur', () => {
  const secondaryFields = exportedService.replace(
    `      - env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`,
    `      - ports:\n        - containerPort: 3000\n          name: http1\n        env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`
  );
  const prepared = prepareCandidateService(secondaryFields, baseOptions);

  assert.match(prepared, /containerPort: 3000/);
  assert.match(prepared, /name: http1/);
  assert.match(prepared, /name: NODE_ENV\n\s+value: production/);
  assert.doesNotMatch(prepared, /name: NODE_ENV\n\s+value: development/);
  assert.match(prepared, /KEEP_ENV/);
  assert.doesNotMatch(prepared, /OMDB_API_KEY/);
  assert.equal((prepared.match(/name: NODE_ENV/g) || []).length, 1);
});

test('SEENIT-RUNTIME-001 ajoute env quand image est un champ secondaire du conteneur', () => {
  const noEnvSecondaryImage = exportedService.replace(
    `      - env:\n        - name: NODE_ENV\n          value: development\n        - name: OMDB_API_KEY\n          value: legacy-omdb-secret-reference\n        - name: KEEP_ENV\n          value: keep-value\n        image:`,
    `      - ports:\n        - containerPort: 3000\n          name: http1\n        image:`
  );
  const prepared = prepareCandidateService(noEnvSecondaryImage, baseOptions);

  assert.match(prepared, /containerPort: 3000/);
  assert.match(prepared, /name: http1/);
  const envIndex = prepared.indexOf('        env:');
  const nodeEnvIndex = prepared.indexOf('- name: NODE_ENV');
  const imageIndex = prepared.indexOf('        image:');
  assert.ok(envIndex >= 0, 'le bloc env secondaire doit être ajouté au conteneur');
  assert.ok(nodeEnvIndex > envIndex, 'NODE_ENV doit appartenir au bloc env ajouté');
  assert.ok(imageIndex > nodeEnvIndex, 'le bloc env doit précéder le champ image secondaire');
  assert.match(prepared, /name: NODE_ENV\n\s+value: production/);
  assert.equal((prepared.match(/name: NODE_ENV/g) || []).length, 1);
});

test('SEENIT-RUNTIME-001 dérive le tag candidat attendu par le workflow', () => {
  assert.equal(deriveCandidateTag('seenit-app', 'seenit-app-gh-34014482896-1'), 'candidate-34014482896-1');
  assert.throws(() => deriveCandidateTag('seenit-app', 'seenit-app-blue'), /hors convention seenit-app-gh-/);
});

test('SEENIT-RUNTIME-001 refuse un export dont le trafic suit latestRevision', () => {
  const unsafe = exportedService.replace('  - percent: 100\n    revisionName: seenit-app-00014-wjw', '  - latestRevision: true\n    percent: 100');
  assert.throws(() => prepareCandidateService(unsafe, baseOptions), /latestRevision=true/);
});

test('SEENIT-RUNTIME-001 refuse une configuration multi-conteneurs ambiguë', () => {
  const ambiguous = exportedService.replace('        resources:\n', `        resources:\n      - image: us-west1-docker.pkg.dev/sidecar/image:latest\n`);
  assert.throws(() => prepareCandidateService(ambiguous, baseOptions), /2 ligne\(s\) image détectée\(s\)/);
});


test('SEENIT-SECURITY-003 retire les credentials historiques en clair sans supprimer un secretKeyRef GitHub', () => {
  const leaked = exportedService.replace(
    '        - name: KEEP_ENV\n          value: keep-value\n',
    `        - name: KEEP_ENV
          value: keep-value
        - name: GITHUB_PAT
          value: legacy-exposed-pat
        - name: WEBHOOK_SECRET
          value: legacy-webhook
        - name: DATABASE_URL
          value: postgres://legacy
`
  );
  const prepared = prepareCandidateService(leaked, baseOptions);
  assert.doesNotMatch(prepared, /legacy-exposed-pat|legacy-webhook|postgres:\/\/legacy/);
  // Dépôt privé (01/12/2026) : le PAT en clair est retiré, puis réinjecté uniquement par Secret Manager.
  assert.match(prepared, /- name: GITHUB_PAT\n {10}valueFrom:\n {12}secretKeyRef:\n {14}key: latest\n {14}name: GITHUB_PAT/);
  assert.doesNotMatch(prepared, /name: WEBHOOK_SECRET|name: DATABASE_URL/);

  const secretBacked = exportedService.replace(
    '        - name: KEEP_ENV\n          value: keep-value\n',
    `        - name: KEEP_ENV
          value: keep-value
        - name: GITHUB_PAT
          valueFrom:
            secretKeyRef:
              key: latest
              name: GITHUB_PAT
`
  );
  const preserved = prepareCandidateService(secretBacked, baseOptions);
  assert.match(preserved, /name: GITHUB_PAT[\s\S]*secretKeyRef:[\s\S]*name: GITHUB_PAT/);
});

test('SEENIT-SECURITY-003 refuse un secret inconnu encore injecté en clair', () => {
  const unsafe = exportedService.replace(
    '        - name: KEEP_ENV\n          value: keep-value\n',
    `        - name: KEEP_ENV
          value: keep-value
        - name: PARTNER_PASSWORD
          value: should-never-be-copied
`
  );
  assert.throws(
    () => prepareCandidateService(unsafe, baseOptions),
    /Secret runtime en clair interdit.*PARTNER_PASSWORD/
  );
});
