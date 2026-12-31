import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSrt, buildTxt, getExportFilename } from './export.ts';

const SAMPLE = [
  { id: 1, startSec: 0.5, endSec: 3.2, text: 'Hello everyone, thanks for joining.' },
  { id: 2, startSec: 65.125, endSec: 68.9, text: 'Let us walk through the timeline.' },
];

test('buildTxt includes FrameNote Web privacy header without technical jargon', () => {
  const out = buildTxt(SAMPLE, {
    filename: 'meeting.mp4',
    durationSec: 70,
    language: 'en',
    mode: 'verbatim',
    device: 'webgpu',
    dtype: 'q4f16',
  });
  assert.match(out, /FrameNote Web — Private/);
  assert.match(out, /Nothing uploaded/i);
  assert.doesNotMatch(out, /ONNX|WebGPU|q4f16/i);
  assert.match(out, /\[00:00\] Hello everyone, thanks for joining\./);
  assert.match(out, /\[01:05\] Let us walk through the timeline\./);
});

test('buildSrt formats cues with millisecond commas', () => {
  const out = buildSrt(SAMPLE);
  assert.equal(
    out,
    [
      '1',
      '00:00:00,500 --> 00:00:03,200',
      'Hello everyone, thanks for joining.',
      '',
      '2',
      '00:01:05,125 --> 00:01:08,900',
      'Let us walk through the timeline.',
      '',
    ].join('\n'),
  );
});

test('getExportFilename strips extension and sanitizes characters', () => {
  assert.equal(getExportFilename('team:sync/2026.mp4', 'srt'), 'team_sync_2026.framenote.srt');
  assert.equal(getExportFilename('interview.m4a', 'txt'), 'interview.framenote.txt');
});
