import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ERROR_REQUEST_RETENTION_MS,
  WAITING_REQUEST_RETENTION_MS,
  isUnresolvedRequestExpired,
  unresolvedRequestExpiresAt
} from '../src/features/downloads/unresolvedRequestRetention.ts';

const DAY = 86_400_000;

test('#1170 erreur gardée 30 jours, attente 90 jours, depuis le dernier changement d’état', () => {
  const now = 1_000 * DAY;
  assert.equal(ERROR_REQUEST_RETENTION_MS, 30 * DAY);
  assert.equal(WAITING_REQUEST_RETENTION_MS, 90 * DAY);
  assert.equal(isUnresolvedRequestExpired({ status: 'error', statusChangedAt: now - 29 * DAY }, now), false);
  assert.equal(isUnresolvedRequestExpired({ status: 'error', statusChangedAt: now - 30 * DAY }, now), true);
  assert.equal(isUnresolvedRequestExpired({ status: 'waiting', statusChangedAt: now - 89 * DAY, addedAt: now - 200 * DAY }, now), false);
  assert.equal(isUnresolvedRequestExpired({ status: 'waiting', addedAt: now - 91 * DAY }, now), true);
});

test('#1170 les autres états et une date illisible ne sont jamais purgés par cette règle', () => {
  const now = 1_000 * DAY;
  assert.equal(unresolvedRequestExpiresAt({ status: 'searching', addedAt: 1 }, now), undefined);
  assert.equal(isUnresolvedRequestExpired({ status: 'downloading', addedAt: 1 }, now), false);
  assert.equal(isUnresolvedRequestExpired({ status: 'waiting', statusChangedAt: Number.MAX_SAFE_INTEGER }, now), false);
  assert.equal(unresolvedRequestExpiresAt({ status: 'error', statusChangedAt: 'x' }, now), now + ERROR_REQUEST_RETENTION_MS);
});
