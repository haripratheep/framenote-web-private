import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkAtSilences, TARGET_SAMPLE_RATE } from './chunker.ts';

function fillTone(buf: Float32Array, startSec: number, endSec: number, amp = 0.25): void {
  const s = Math.max(0, Math.floor(startSec * TARGET_SAMPLE_RATE));
  const e = Math.min(buf.length, Math.floor(endSec * TARGET_SAMPLE_RATE));
  for (let i = s; i < e; i++) {
    buf[i] = amp * Math.sin((2 * Math.PI * 220 * i) / TARGET_SAMPLE_RATE);
  }
}

test('empty waveform returns zero chunks', () => {
  const res = chunkAtSilences(new Float32Array(0));
  assert.equal(res.chunks.length, 0);
  assert.equal(res.stats.totalDurationSec, 0);
  assert.equal(res.stats.skippedSilentCount, 0);
});

test('all chunks are strictly <= 30s on long speech', () => {
  const buf = new Float32Array(95 * TARGET_SAMPLE_RATE);
  fillTone(buf, 0, 95, 0.2);
  const res = chunkAtSilences(buf, { maxChunkSec: 30, targetChunkSec: 26, minChunkSec: 10 });
  assert.ok(res.chunks.length >= 4);
  for (const chunk of res.chunks) {
    const dur = chunk.endSec - chunk.startSec;
    assert.ok(dur <= 30.0001, `Chunk exceeded 30s: ${dur}`);
    assert.ok(dur > 0);
  }
  assert.ok(res.stats.maxChunkSec <= 30.0001);
});

test('cuts inside real silence valley rather than mid-tone', () => {
  // 50s audio with continuous tone except a real 1.5s silence valley from 22.0s to 23.5s
  const buf = new Float32Array(50 * TARGET_SAMPLE_RATE);
  fillTone(buf, 0, 22.0, 0.25);
  fillTone(buf, 23.5, 50.0, 0.25);

  const res = chunkAtSilences(buf, { minChunkSec: 10, targetChunkSec: 26, maxChunkSec: 30 });
  assert.equal(res.chunks.length, 2);
  const cutSec = res.chunks[0].endSec;
  assert.ok(cutSec >= 22.0 && cutSec <= 23.5, `Expected cut in [22.0, 23.5], got ${cutSec}`);
  assert.equal(res.chunks[1].startSec, cutSec);
});

test('skips near-silent chunks to prevent silence hallucinations', () => {
  const buf = new Float32Array(45 * TARGET_SAMPLE_RATE);
  // First 26s audible, remaining ~19s pure silence
  fillTone(buf, 0, 20.0, 0.2);

  const res = chunkAtSilences(buf, { minChunkSec: 10, targetChunkSec: 26, maxChunkSec: 30 });
  assert.ok(res.stats.skippedSilentCount >= 1);
  assert.ok(res.chunks.every((c) => c.rms >= 0.002));
});
