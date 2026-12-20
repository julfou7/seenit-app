const { execFileSync } = require('node:child_process');
const {
  classifyDelivery,
  readAt,
  readGitChanges
} = require('./classify-delivery.cjs');

const VERSION_ONLY_PATTERNS = {
  'android/app/build.gradle': [
    /^versionCode\s+\d+$/,
    /^versionName\s+"\d+\.\d+\.\d+"$/
  ],
  'docs/specifications/android-contract.json': [
    /^"applicationVersion":\s*"\d+\.\d+\.\d+",?$/,
    /^"versionCode":\s*\d+,?$/
  ],
  'docs/specifications/requirements.json': [
    /^"applicationVersion":\s*"\d+\.\d+\.\d+",?$/
  ],
  'docs/specifications/seenit.md': [
    /^Version applicative\s*:\s*\*\*\d+\.\d+\.\d+\*\*$/
  ],
  'package-lock.json': [
    /^"version":\s*"\d+\.\d+\.\d+",?$/
  ],
  'package.json': [
    /^"version":\s*"\d+\.\d+\.\d+",?$/
  ],
  'server.ts': [
    /^'X-Plex-Version':\s*'\d+\.\d+\.\d+',?$/
  ],
  'src/store/updateStore.ts': [
    /^export const CURRENT_APP_VERSION\s*=\s*'\d+\.\d+\.\d+';$/
  ]
};

const VERSION_ONLY_JSON_FIELDS = {
  'docs/specifications/android-contract.json': ['applicationVersion', 'versionCode'],
  'docs/specifications/requirements.json': ['applicationVersion']
};

function normalizePath(file) {
  return String(file || '').trim().replace(/\\/g, '/');
}

function getChangedContentLines(patch) {
  const source = String(patch || '');
  const changed = source
    .split(/\r?\n/)
    .filter(line => (line.startsWith('+') && !line.startsWith('+++'))
      || (line.startsWith('-') && !line.startsWith('---')))
    .map(line => ({ sign: line[0], content: line.slice(1).trim() }))
    .filter(entry => Boolean(entry.content));

  if (!source.includes('\\ No newline at end of file')) {
    return changed.map(entry => entry.content);
  }

  const effective = [];
  for (let index = 0; index < changed.length; index += 1) {
    const current = changed[index];
    const next = changed[index + 1];
    if (
      next
      && current.sign !== next.sign
      && current.content === next.content
    ) {
      index += 1;
      continue;
    }
    effective.push(current.content);
  }
  return effective;
}

function isVersionOnlyPatch(file, patch) {
  const patterns = VERSION_ONLY_PATTERNS[normalizePath(file)];
  if (!patterns) return false;
  const lines = getChangedContentLines(patch);
  return lines.length > 0 && lines.every(line => patterns.some(pattern => pattern.test(line)));
}

function isVersionOnlyJsonChange(file, before, after) {
  const normalized = normalizePath(file);
  const fields = VERSION_ONLY_JSON_FIELDS[normalized];
  if (!fields) return false;

  const beforeJson = JSON.parse(String(before || ''));
  const afterJson = JSON.parse(String(after || ''));

  const hasExpectedFields = fields.every(field => (
    Object.prototype.hasOwnProperty.call(beforeJson, field)
    && Object.prototype.hasOwnProperty.call(afterJson, field)
  ));
  if (!hasExpectedFields) return false;

  const allVersionFieldsChanged = fields.every(field => beforeJson[field] !== afterJson[field]);
  if (!allVersionFieldsChanged) return false;

  for (const field of fields) {
    delete beforeJson[field];
    delete afterJson[field];
  }

  return JSON.stringify(beforeJson) === JSON.stringify(afterJson);
}

function isPureVersionAlignment(changedFiles, readPatch, readBefore, readAfter) {
  return changedFiles.length > 0 && changedFiles.every(file => {
    const normalized = normalizePath(file);
    if (!VERSION_ONLY_PATTERNS[normalized]) return false;

    if (
      VERSION_ONLY_JSON_FIELDS[normalized]
      && typeof readBefore === 'function'
      && typeof readAfter === 'function'
    ) {
      return isVersionOnlyJsonChange(
        normalized,
        readBefore(normalized),
        readAfter(normalized)
      );
    }

    return isVersionOnlyPatch(normalized, readPatch(normalized));
  });
}

function countLineChurn(before, after) {
  const left = String(before || '').split(/\r?\n/);
  const right = String(after || '').split(/\r?\n/);
  const previous = new Uint32Array(right.length + 1);

  for (const leftLine of left) {
    const current = new Uint32Array(right.length + 1);
    for (let index = 1; index <= right.length; index += 1) {
      current[index] = leftLine === right[index - 1]
        ? previous[index - 1] + 1
        : Math.max(previous[index], current[index - 1]);
    }
    previous.set(current);
  }

  const commonLines = previous[right.length];
  return left.length + right.length - (2 * commonLines);
}

function analyzeRequirementsChurn(before, after) {
  const beforeJson = JSON.parse(String(before || ''));
  const afterJson = JSON.parse(String(after || ''));
  const beforeById = new Map((beforeJson.requirements || []).map(item => [item.id, JSON.stringify(item)]));
  const afterById = new Map((afterJson.requirements || []).map(item => [item.id, JSON.stringify(item)]));
  const requirementIds = new Set([...beforeById.keys(), ...afterById.keys()]);
  const changedRequirements = [...requirementIds].filter(id => beforeById.get(id) !== afterById.get(id));
  const topLevelFields = ['schemaVersion', 'applicationVersion', 'specification'];
  const changedTopLevelFields = topLevelFields.filter(field => beforeJson[field] !== afterJson[field]);
  const semanticChanges = changedRequirements.length + changedTopLevelFields.length;
  const lineChurn = countLineChurn(before, after);
  const lineBudget = 30 + (semanticChanges * 40);

  return {
    changedRequirements,
    changedTopLevelFields,
    lineBudget,
    lineChurn,
    excessive: semanticChanges > 0 && lineChurn > lineBudget
  };
}

function isAndroidLocalUnitTestFile(file) {
  return normalizePath(file).startsWith('android/app/src/test/');
}

function isBehavioralFile(file) {
  const normalized = normalizePath(file);
  return (normalized.startsWith('src/') && normalized !== 'src/store/updateStore.ts')
    || normalized === 'server.ts'
    || (normalized.startsWith('android/app/src/') && !isAndroidLocalUnitTestFile(normalized))
    || normalized === 'public/firebase-messaging-sw.js'
    || normalized === 'capacitor.config.ts';
}

function isCanonicalVersionOnlyBehaviorChange(file, patch, readAfter) {
  const normalized = normalizePath(file);
  if (!isVersionOnlyPatch(normalized, patch)) return false;
  if (normalized !== 'server.ts') return true;
  if (typeof readAfter !== 'function') return false;

  const packageVersion = JSON.parse(String(readAfter('package.json') || '')).version;
  const serverSource = String(readAfter('server.ts') || '');
  const plexVersion = serverSource.match(/'X-Plex-Version':\s*'(\d+\.\d+\.\d+)'/)?.[1];

  return typeof packageVersion === 'string'
    && typeof plexVersion === 'string'
    && plexVersion === packageVersion;
}

function findBehavioralChanges(changedFiles, readPatch, readAfter) {
  return changedFiles.filter(file => {
    const normalized = normalizePath(file);
    if (!isBehavioralFile(normalized)) return false;
    if (!VERSION_ONLY_PATTERNS[normalized]) return true;
    return !isCanonicalVersionOnlyBehaviorChange(
      normalized,
      readPatch(normalized),
      readAfter
    );
  });
}

/**
 * #769 : un contrôle navigateur réellement branché dans le smoke PWA canonique (`scripts/pwa-browser-smoke.cjs`, en CI
 * `PWA Browser Quality Gate`) est un TNR de rendu exécuté. Seuls les modules atteints depuis ce point d'entrée, par
 * `require('./…-browser-checks.cjs')` direct ou transitif, comptent ; un script orphelin ne couvre rien.
 */
const BROWSER_SMOKE_ENTRY = 'scripts/pwa-browser-smoke.cjs';
function findWiredBrowserChecks(readAfter) {
  const wired = new Set();
  const queue = [BROWSER_SMOKE_ENTRY];
  while (queue.length > 0) {
    const current = queue.shift();
    let source = '';
    try { source = readAfter(current) || ''; } catch { continue; }
    for (const match of source.matchAll(/require\(\s*['"]\.\/([\w.-]+-browser-checks\.cjs)['"]\s*\)/g)) {
      const file = `scripts/${match[1]}`;
      if (!wired.has(file)) { wired.add(file); queue.push(file); }
    }
  }
  return wired;
}

function hasAutomatedTestChange(changedFiles, readAfter) {
  if (changedFiles.some(file => /^tests\/.+\.test\.ts$/.test(normalizePath(file)))) return true;
  const browserChecks = changedFiles.map(normalizePath).filter(file => /^scripts\/[\w.-]+-browser-checks\.cjs$/.test(file));
  if (browserChecks.length === 0) return false;
  const wired = findWiredBrowserChecks(readAfter);
  return browserChecks.some(file => wired.has(file));
}

function requiresSpecification(file) {
  const normalized = normalizePath(file);
  return (normalized.startsWith('android/app/src/') && !isAndroidLocalUnitTestFile(normalized))
    || normalized === 'capacitor.config.ts'
    || normalized === 'src/lib/firebase.ts'
    || normalized === 'src/lib/firebase-admin.ts'
    || normalized === 'src/lib/apiAuth.ts'
    || normalized === 'src/lib/seenitApi.ts'
    || normalized.startsWith('src/features/plex/')
    || normalized === 'src/features/downloads/downloadBackendSecurity.ts'
    || normalized === 'firebase-applet-config.json'
    || normalized === 'android/app/google-services.json';
}

function main() {
  const base = String(process.env.SPEC_BASE_SHA || '').trim();
  const head = String(process.env.GITHUB_SHA || 'HEAD').trim();

  if (!/^[a-f0-9]{40}$/i.test(base) || /^0{40}$/.test(base)) {
    console.log('[SPEC] Contrat de changement ignoré : aucune base Git fournie.');
    return 0;
  }

  let changedFiles;
  let deliveryClassification;
  try {
    const changes = readGitChanges(base, head);
    changedFiles = changes.map(change => normalizePath(change.path));
    deliveryClassification = classifyDelivery({
      changes,
      readBefore: file => readAt(base, file),
      readAfter: file => readAt(head, file)
    });
  } catch (error) {
    console.error('[SPEC] Impossible de calculer les fichiers modifiés :', error.message);
    return 1;
  }

  const declaredMode = String(process.env.DELIVERY_MODE || '').toLowerCase();
  if (declaredMode && declaredMode !== deliveryClassification.mode) {
    console.error(
      `[SPEC] La classe déclarée ${declaredMode} ne correspond pas au diff contrôlé (${deliveryClassification.mode}).`
    );
    return 1;
  }

  const readPatch = file => execFileSync(
    'git',
    ['diff', '--unified=0', `${base}..${head}`, '--', file],
    { encoding: 'utf8' }
  );

  try {
    const pureVersionAlignment = isPureVersionAlignment(
      changedFiles,
      readPatch,
      file => readAt(base, file),
      file => readAt(head, file)
    );
    if (pureVersionAlignment) {
      console.log('[SPEC] Alignement de version pur : contrat comportemental non requis.');
      return 0;
    }

    if (changedFiles.includes('docs/specifications/requirements.json')) {
      const churn = analyzeRequirementsChurn(
        readAt(base, 'docs/specifications/requirements.json'),
        readAt(head, 'docs/specifications/requirements.json')
      );
      if (churn.excessive) {
        console.error(
          `[SPEC] Reformatage massif du catalogue refusé : ${churn.lineChurn} lignes de churn ` +
          `pour ${churn.changedRequirements.length} exigence(s) modifiée(s).`
        );
        return 1;
      }
    }
  } catch (error) {
    console.error('[SPEC] Impossible de vérifier l’alignement de version ou le catalogue :', error.message);
    return 1;
  }

  if (deliveryClassification.mode === 'light') {
    console.log('[SPEC] Changement light vérifié : aucun contrat comportemental supplémentaire.');
    return 0;
  }

  let behavioralFiles;
  try {
    behavioralFiles = findBehavioralChanges(
      changedFiles,
      readPatch,
      file => readAt(head, file)
    );
  } catch (error) {
    console.error('[SPEC] Impossible d’identifier les changements comportementaux :', error.message);
    return 1;
  }
  if (behavioralFiles.length === 0) {
    console.log('[SPEC] Aucun comportement applicatif modifié.');
    return 0;
  }

  const hasAutomatedTests = hasAutomatedTestChange(changedFiles, file => readAt(head, file));
  if (!hasAutomatedTests) {
    console.error('[SPEC] Changement comportemental sans test automatisé ciblé.');
    console.error(`[SPEC] Fichiers applicatifs : ${behavioralFiles.join(', ')}`);
    console.error('[SPEC] Ajoute ou adapte au moins un test dans tests/*.test.ts, ou un contrôle navigateur branché dans scripts/pwa-browser-smoke.cjs.');
    return 1;
  }

  const sensitiveFiles = behavioralFiles.filter(requiresSpecification);
  if (sensitiveFiles.length > 0) {
    const hasSpecification = changedFiles.includes('docs/specifications/seenit.md')
      && changedFiles.includes('docs/specifications/requirements.json');
    if (!hasSpecification) {
      console.error('[SPEC] Changement sensible sans mise à jour de la SPEC et du catalogue.');
      console.error(`[SPEC] Zones sensibles : ${sensitiveFiles.join(', ')}`);
      return 1;
    }
    console.log(`[SPEC] Contrat complet requis et présent pour ${sensitiveFiles.length} fichier(s) sensible(s).`);
    return 0;
  }

  console.log(
    `[SPEC] ${behavioralFiles.length} fichier(s) comportemental(aux) couvert(s) par des tests ; ` +
    'aucune nouvelle exigence durable n’est imposée artificiellement.'
  );
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  VERSION_ONLY_PATTERNS,
  VERSION_ONLY_JSON_FIELDS,
  analyzeRequirementsChurn,
  countLineChurn,
  findBehavioralChanges,
  findWiredBrowserChecks,
  hasAutomatedTestChange,
  getChangedContentLines,
  isAndroidLocalUnitTestFile,
  isBehavioralFile,
  isCanonicalVersionOnlyBehaviorChange,
  isVersionOnlyJsonChange,
  isVersionOnlyPatch,
  isPureVersionAlignment,
  main,
  requiresSpecification
};
