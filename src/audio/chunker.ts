import type { AudioChunk, ChunkingStats } from '../types.ts';

export const TARGET_SAMPLE_RATE = 16_000;

export interface ChunkOptions {
  sampleRate?: number;
  /** Minimum chunk duration before searching for a silence cut (seconds). */
  minChunkSec?: number;
  /** Preferred chunk duration when searching for the deepest silence valley (seconds). */
  targetChunkSec?: number;
  /** Hard maximum duration per chunk (seconds). Never exceeded. */
  maxChunkSec?: number;
  /** RMS averaging window used to find silence valleys (milliseconds). */
  valleyWindowMs?: number;
  /** Skip chunks whose overall RMS is below this threshold (prevents hallucinating on silence). */
  silenceRmsThreshold?: number;
}

export interface ChunkPlan {
  chunks: AudioChunk[];
  stats: ChunkingStats;
}

export function computeRms(samples: Float32Array, start = 0, end = samples.length): number {
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.min(samples.length, end);
  const count = clampedEnd - clampedStart;
  if (count <= 0) return 0;
  let sumSq = 0;
  for (let i = clampedStart; i < clampedEnd; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / count);
}

/**
 * Splits a mono 16 kHz Float32 waveform at real silence valleys into chunks
 * strictly <= maxChunkSec (default 30s). Near-silent chunks are skipped so
 * the ASR model does not enter runaway repetition loops on dead air.
 */
export function chunkAtSilences(
  audio: Float32Array,
  options: ChunkOptions = {},
): ChunkPlan {
  const sampleRate = options.sampleRate ?? TARGET_SAMPLE_RATE;
  const maxChunkSec = Math.min(30, options.maxChunkSec ?? 30);
  const targetChunkSec = Math.min(maxChunkSec, options.targetChunkSec ?? 26);
  const minChunkSec = Math.min(targetChunkSec, options.minChunkSec ?? 10);
  const valleyWindowMs = options.valleyWindowMs ?? 250;
  const silenceRmsThreshold = options.silenceRmsThreshold ?? 0.002;

  const totalSamples = audio.length;
  const totalDurationSec = totalSamples / sampleRate;

  if (totalSamples === 0) {
    return {
      chunks: [],
      stats: {
        totalDurationSec: 0,
        chunkCount: 0,
        skippedSilentCount: 0,
        maxChunkSec: 0,
        avgChunkSec: 0,
      },
    };
  }

  const maxSamples = Math.floor(maxChunkSec * sampleRate);
  const targetSamples = Math.floor(targetChunkSec * sampleRate);
  const minSamples = Math.floor(minChunkSec * sampleRate);
  const valleyWin = Math.max(1, Math.floor((valleyWindowMs / 1000) * sampleRate));
  const step = Math.max(1, Math.floor(valleyWin / 4));

  const chunks: AudioChunk[] = [];
  let skippedSilentCount = 0;
  let cursor = 0;

  while (cursor < totalSamples) {
    const remaining = totalSamples - cursor;
    let cut: number;

    if (remaining <= maxSamples) {
      cut = totalSamples;
    } else {
      const searchStart = cursor + minSamples;
      const searchEnd = cursor + maxSamples - valleyWin;
      const ideal = cursor + targetSamples;

      // Compute baseline RMS across the search window so we pick genuinely quiet cuts.
      const windowBaseRms = computeRms(audio, searchStart, cursor + maxSamples);

      let bestPos = Math.min(cursor + maxSamples, ideal);
      let bestScore = Number.POSITIVE_INFINITY;

      for (let pos = searchStart; pos <= searchEnd; pos += step) {
        const rms = computeRms(audio, pos, pos + valleyWin);
        // Slightly prefer cuts closer to targetChunkSec when two valleys are similarly quiet.
        const distPenalty = Math.abs(pos + valleyWin / 2 - ideal) / (maxSamples - minSamples);
        const normalizedRms = windowBaseRms > 0 ? rms / windowBaseRms : rms;
        const score = normalizedRms + distPenalty * 0.12;
        if (score < bestScore) {
          bestScore = score;
          bestPos = pos + Math.floor(valleyWin / 2);
        }
      }

      cut = Math.max(cursor + 1, Math.min(cursor + maxSamples, bestPos));
    }

    const slice = audio.subarray(cursor, cut);
    const rms = computeRms(slice);

    if (rms < silenceRmsThreshold) {
      skippedSilentCount += 1;
    } else {
      chunks.push({
        index: chunks.length,
        startSample: cursor,
        endSample: cut,
        startSec: cursor / sampleRate,
        endSec: cut / sampleRate,
        rms,
        samples: slice,
      });
    }

    cursor = cut;
  }

  const durations = chunks.map((c) => c.endSec - c.startSec);
  const maxDur = durations.length > 0 ? Math.max(...durations) : 0;
  const avgDur = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;

  return {
    chunks,
    stats: {
      totalDurationSec,
      chunkCount: chunks.length,
      skippedSilentCount,
      maxChunkSec: maxDur,
      avgChunkSec: avgDur,
    },
  };
}
