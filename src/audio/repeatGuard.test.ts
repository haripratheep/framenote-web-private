import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRepeatGuard, trimWordsToText } from './repeatGuard.ts';

test('preserves normal speech and everyday double words', () => {
  const text = 'Yeah yeah, I think we should review the quarterly roadmap next Tuesday morning.';
  const res = applyRepeatGuard(text, 6);
  assert.equal(res.dropped, false);
  assert.equal(res.trimmed, false);
  assert.equal(res.text, text);
});

test('drops runaway single-word loop', () => {
  const res = applyRepeatGuard('sorry sorry sorry sorry sorry sorry sorry', 10);
  assert.equal(res.dropped, true);
  assert.equal(res.text, '');
  assert.match(res.reason ?? '', /repeated/i);
});

test('drops runaway short-phrase loop', () => {
  const res = applyRepeatGuard('thank you for watching thank you for watching thank you for watching thank you for watching', 12);
  assert.equal(res.dropped, true);
  assert.equal(res.text, '');
  assert.match(res.reason ?? '', /phrase/i);
});

test('keeps clean speech prefix and trims trailing loop', () => {
  const res = applyRepeatGuard(
    'We agreed to ship the prototype Friday. Okay okay okay okay okay okay',
    12,
  );
  assert.equal(res.dropped, false);
  assert.equal(res.trimmed, true);
  assert.equal(res.text, 'We agreed to ship the prototype Friday.');
});

test('drops runaway word-rate flood', () => {
  const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const res = applyRepeatGuard(words, 2); // 20 words/sec -> runaway
  assert.equal(res.dropped, true);
  assert.equal(res.text, '');
  assert.match(res.reason ?? '', /word rate/i);
});

test('trimWordsToText aligns timestamp array with trimmed prefix', () => {
  const words = [
    { text: 'We', startSec: 0, endSec: 0.2 },
    { text: 'agreed', startSec: 0.2, endSec: 0.5 },
    { text: 'now.', startSec: 0.5, endSec: 0.8 },
    { text: 'okay', startSec: 1.0, endSec: 1.2 },
    { text: 'okay', startSec: 1.2, endSec: 1.4 },
  ];
  const trimmed = trimWordsToText(words, 'We agreed now.');
  assert.equal(trimmed?.length, 3);
  assert.equal(trimmed?.[2].text, 'now.');
});
