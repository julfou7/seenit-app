import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GithubReleaseAssetError,
  isGithubSignedAssetLocation,
  officialReleaseAssetApiUrl,
  resolveLatestApkDownloadLocation,
  toPublicReleaseList
} from '../src/features/release/githubReleaseAssetDownload.ts';
import { verifyOfficialReleaseNotification } from '../src/features/release/releaseUpdatePushCore.ts';

// Dépôt GitHub privé depuis le 01/12/2026 : `browser_download_url` répond 404 sans jeton ; seule l'API
// d'asset authentifiée sert le fichier, par redirection vers une URL signée `*.githubusercontent.com`.
const TOKEN = 'test-token';
const VERSION = '1.4.358';
const TAG = `v${VERSION}`;
const APK_NAME = `SeenIt-v${VERSION}.apk`;
const SHA_NAME = `${APK_NAME}.sha256`;
const APK_SHA = 'c'.repeat(64);
const HEAD_SHA = 'a'.repeat(40);
const ASSETS_API = 'https://api.github.com/repos/julfou7/seenit-app/releases/assets';
const BROWSER_BASE = `https://github.com/julfou7/seenit-app/releases/download/${TAG}`;
const SIGNED_APK = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/apk?sig=x';

const release = {
  tag_name: TAG,
  draft: false,
  prerelease: false,
  published_at: '2026-12-01T10:07:30Z',
  assets: [
    { name: APK_NAME, url: `${ASSETS_API}/101`, browser_download_url: `${BROWSER_BASE}/${APK_NAME}`, digest: `sha256:${APK_SHA}` },
    { name: SHA_NAME, url: `${ASSETS_API}/102`, browser_download_url: `${BROWSER_BASE}/${SHA_NAME}` }
  ]
};

function authorized(init?: RequestInit): boolean {
  return (init?.headers as Record<string, string> | undefined)?.Authorization === `Bearer ${TOKEN}`;
}

/** GitHub d'un dépôt privé : tout appel sans le jeton du backend répond 404. */
function privateGithub(calls: string[] = []) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    if (!authorized(init)) return new Response('not found', { status: 404 });
    if (url.endsWith('/actions/runs/7')) {
      return Response.json({
        repository: { full_name: 'julfou7/seenit-app' }, path: '.github/workflows/build-apk.yml', event: 'workflow_dispatch',
        head_branch: 'main', head_sha: HEAD_SHA, status: 'completed', conclusion: 'success',
        run_started_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:08:00Z'
      });
    }
    if (url.endsWith('/releases/latest')) return Response.json(release);
    if (url.endsWith(`/git/ref/tags/${TAG}`)) return Response.json({ object: { type: 'commit', sha: HEAD_SHA } });
    if (url === `${ASSETS_API}/101`) {
      assert.equal((init?.headers as Record<string, string>).Accept, 'application/octet-stream');
      assert.equal(init?.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: SIGNED_APK } });
    }
    if (url === `${ASSETS_API}/102`) {
      assert.equal((init?.headers as Record<string, string>).Accept, 'application/octet-stream');
      return new Response(`${APK_SHA}  ${APK_NAME}\n`, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

test('SEENIT-UPDATE-003 dépôt privé : l’empreinte SHA-256 officielle est lue par l’API d’asset avec le jeton', async () => {
  const calls: string[] = [];
  const verification = await verifyOfficialReleaseNotification(
    { repository: 'julfou7/seenit-app', runId: 7, headSha: HEAD_SHA },
    { fetchImpl: privateGithub(calls), githubToken: TOKEN }
  );
  assert.equal(verification.eligible, true);
  assert.equal(verification.eligible && verification.apkSha256, APK_SHA);
  assert.ok(calls.includes(`${ASSETS_API}/102`));
  assert.ok(!calls.some(url => url.startsWith(BROWSER_BASE)), 'aucun lien public non authentifié');
});

test('SEENIT-UPDATE-008 dépôt privé : le backend redirige vers l’URL signée de l’APK de la dernière release', async () => {
  assert.equal(await resolveLatestApkDownloadLocation(VERSION, { fetchImpl: privateGithub(), githubToken: TOKEN }), SIGNED_APK);
});

test('SEENIT-UPDATE-008 le backend ne sert ni une autre version, ni une version invalide, ni sans jeton valide', async () => {
  const expectFailure = async (version: string, status: number, code: string, token = TOKEN) => {
    await assert.rejects(resolveLatestApkDownloadLocation(version, { fetchImpl: privateGithub(), githubToken: token }), (error: unknown) => {
      assert.ok(error instanceof GithubReleaseAssetError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      return true;
    });
  };
  await expectFailure('1.4.357', 404, 'not_latest_release');
  await expectFailure('../../evil', 400, 'invalid_version');
  await expectFailure(VERSION, 502, 'github_release_unavailable', '');
});

test('SEENIT-UPDATE-008 seules les URL d’asset du dépôt officiel et les redirections signées GitHub sont acceptées', () => {
  assert.equal(officialReleaseAssetApiUrl({ url: `${ASSETS_API}/101` }), `${ASSETS_API}/101`);
  assert.equal(officialReleaseAssetApiUrl({ url: 'https://api.github.com/repos/evil/seenit-app/releases/assets/101' }), null);
  assert.equal(officialReleaseAssetApiUrl({ url: `${ASSETS_API}/101/../../x` }), null);
  assert.equal(isGithubSignedAssetLocation(SIGNED_APK), true);
  assert.equal(isGithubSignedAssetLocation('https://evil.example/apk'), false);
  assert.equal(isGithubSignedAssetLocation('http://objects.githubusercontent.com/apk'), false);
  assert.equal(isGithubSignedAssetLocation('https://githubusercontent.com.evil.example/apk'), false);
});

test('SEENIT-UPDATE-005 l’historique public du backend ne laisse sortir ni brouillon, ni pré-release, ni champ interne', () => {
  const list = toPublicReleaseList([
    { ...release, author: { login: 'julfou7' }, assets: [{ ...release.assets[0], uploader: { login: 'x' } }] },
    { ...release, tag_name: 'v1.4.360', draft: true, body: 'notes non publiées' },
    { ...release, tag_name: 'v1.4.361', prerelease: true },
    { ...release, tag_name: 'nightly' },
    null
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].tag_name, TAG);
  assert.equal('author' in list[0], false);
  assert.deepEqual(list[0].assets, [{ name: APK_NAME, browser_download_url: `${BROWSER_BASE}/${APK_NAME}`, digest: `sha256:${APK_SHA}` }]);
  assert.deepEqual(toPublicReleaseList({ message: 'Bad credentials' }), []);
});
