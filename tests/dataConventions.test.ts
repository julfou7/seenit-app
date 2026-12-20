import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file: string) => readFileSync(file, 'utf8');

test('SEENIT-DATA-013 conventions de données documentées et aucun jeton factice dans un rappel', () => {
  const spec = read('docs/specifications/seenit.md');
  assert.match(spec, /SEENIT-DATA-013/);
  assert.match(spec, /millisecondes epoch/);
  const reminder = read('src/features/notifications/episodeReminder.ts');
  assert.doesNotMatch(reminder, /fcmToken/);
  assert.doesNotMatch(reminder, /native-android-granted/);
});
