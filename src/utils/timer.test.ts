import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDoneTime, formatElapsedClock, formatEtaRemaining } from './timer.ts';

test('formatElapsedClock formats mm:ss and h:mm:ss', () => {
  assert.equal(formatElapsedClock(0), '00:00');
  assert.equal(formatElapsedClock(75.9), '01:15');
  assert.equal(formatElapsedClock(3661), '1:01:01');
});

test('formatDoneTime matches human wording', () => {
  assert.equal(formatDoneTime(42), '42 s');
  assert.equal(formatDoneTime(582), '9 min 42 s');
  assert.equal(formatDoneTime(120), '2 min');
  assert.equal(formatDoneTime(3725), '1 h 2 min 5 s');
});

test('formatEtaRemaining waits for 3 completed parts and formats plainly', () => {
  assert.equal(formatEtaRemaining(10, 2, 20), null);
  assert.equal(formatEtaRemaining(18, 3, 63), 'about 6 min left');
  assert.equal(formatEtaRemaining(20, 4, 10), 'about 30 s left');
  assert.equal(formatEtaRemaining(50, 9, 10), 'almost done');
  assert.equal(formatEtaRemaining(50, 10, 10), null);
});
