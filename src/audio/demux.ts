import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { TARGET_SAMPLE_RATE } from './chunker.ts';
import { isVideoFile } from '../utils/format.ts';

export interface DemuxProgress {
  fraction: number;
  currentSec: number;
  totalSec: number;
  method: 'mediabunny-webcodecs' | 'audio-context-fallback';
}

export interface DemuxResult {
  samples: Float32Array;
  durationSec: number;
  originalSampleRate: number;
  originalChannels: number;
  method: 'mediabunny-webcodecs' | 'audio-context-fallback';
}

const MAX_FALLBACK_AUDIO_BYTES = 150 * 1024 * 1024; // Never read large video/audio files whole into RAM.

/**
 * Dynamically growing Float32 buffer for streaming 16 kHz mono output.
 * An hour of 16 kHz mono float32 audio is ~230 MB; typical calls are much smaller.
 * Video frames are never decoded or buffered in memory.
 */
class GrowableFloat32 {
  private buffer: Float32Array;
  private length = 0;

  constructor(initialCapacity = TARGET_SAMPLE_RATE * 60) {
    this.buffer = new Float32Array(Math.max(1024, initialCapacity));
  }

  private ensureCapacity(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.buffer.length) return;
    let nextCap = this.buffer.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Float32Array(nextCap);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }

  pushResampledMono(
    channels: Float32Array[],
    frameCount: number,
    srcRate: number,
    dstRate: number,
  ): void {
    if (frameCount <= 0 || channels.length === 0) return;

    const numCh = channels.length;
    if (srcRate === dstRate) {
      this.ensureCapacity(frameCount);
      for (let i = 0; i < frameCount; i++) {
        let sum = 0;
        for (let c = 0; c < numCh; c++) sum += channels[c][i];
        this.buffer[this.length++] = sum / numCh;
      }
      return;
    }

    const ratio = srcRate / dstRate;
    const outCount = Math.max(1, Math.floor(frameCount / ratio));
    this.ensureCapacity(outCount);

    for (let o = 0; o < outCount; o++) {
      const srcPos = o * ratio;
      const i0 = Math.floor(srcPos);
      const i1 = Math.min(frameCount - 1, i0 + 1);
      const frac = srcPos - i0;

      let s0 = 0;
      let s1 = 0;
      for (let c = 0; c < numCh; c++) {
        const ch = channels[c];
        s0 += ch[i0];
        s1 += ch[i1];
      }
      const m0 = s0 / numCh;
      const m1 = s1 / numCh;
      this.buffer[this.length++] = m0 + (m1 - m0) * frac;
    }
  }

  finish(): Float32Array {
    return this.buffer.slice(0, this.length);
  }
}

function downmixAndResampleAudioBuffer(audioBuffer: AudioBuffer, dstRate: number): Float32Array {
  const numCh = audioBuffer.numberOfChannels;
  const srcRate = audioBuffer.sampleRate;
  const frameCount = audioBuffer.length;
  const channels: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  const expectedOut = Math.ceil((frameCount * dstRate) / srcRate) + 16;
  const writer = new GrowableFloat32(expectedOut);
  writer.pushResampledMono(channels, frameCount, srcRate, dstRate);
  return writer.finish();
}

async function decodeSmallAudioFallback(
  file: File,
  onProgress?: (p: DemuxProgress) => void,
): Promise<DemuxResult> {
  if (isVideoFile(file)) {
    throw new Error(
      'Streaming audio decoding for this video failed in your browser. Try Chrome or Edge (WebCodecs), or export the audio track as M4A/MP3/WAV.',
    );
  }
  if (file.size > MAX_FALLBACK_AUDIO_BYTES) {
    throw new Error(
      'This audio file is too large for the browser AudioContext fallback. Please use Chrome or Edge with WebCodecs support.',
    );
  }
  onProgress?.({ fraction: 0.15, currentSec: 0, totalSec: 0, method: 'audio-context-fallback' });
  const arrayBuf = await file.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf);
    onProgress?.({
      fraction: 0.85,
      currentSec: decoded.duration,
      totalSec: decoded.duration,
      method: 'audio-context-fallback',
    });
    const mono16k = downmixAndResampleAudioBuffer(decoded, TARGET_SAMPLE_RATE);
    onProgress?.({
      fraction: 1,
      currentSec: decoded.duration,
      totalSec: decoded.duration,
      method: 'audio-context-fallback',
    });
    return {
      samples: mono16k,
      durationSec: mono16k.length / TARGET_SAMPLE_RATE,
      originalSampleRate: decoded.sampleRate,
      originalChannels: decoded.numberOfChannels,
      method: 'audio-context-fallback',
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Extracts ONLY the audio track from a local File using Mediabunny's streaming
 * BlobSource + WebCodecs AudioSampleSink. Multi-GB MP4/MOV files are read in
 * small byte slices via File.slice() — video frames are never loaded into RAM.
 */
export async function extractAudio16kMono(
  file: File,
  options: {
    signal?: AbortSignal;
    onProgress?: (p: DemuxProgress) => void;
  } = {},
): Promise<DemuxResult> {
  const { signal, onProgress } = options;

  let input: Input | null = null;
  try {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');

    input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(file),
    });

    const audioTrack = await input.getPrimaryAudioTrack();
    if (!audioTrack) {
      throw new Error('No audio track found in this file.');
    }

    const canDecode = await audioTrack.canDecode();
    if (!canDecode) {
      throw new Error('Browser WebCodecs cannot decode this audio codec.');
    }

    const totalSec = (await audioTrack.computeDuration().catch(() => 0)) || 0;
    const origRate = audioTrack.sampleRate;
    const origChannels = audioTrack.numberOfChannels;

    // Pre-allocate conservatively based on duration (capped at 45 min initial buffer).
    const initialSamples =
      totalSec > 0
        ? Math.min(TARGET_SAMPLE_RATE * 60 * 45, Math.ceil(totalSec * TARGET_SAMPLE_RATE) + TARGET_SAMPLE_RATE * 2)
        : TARGET_SAMPLE_RATE * 60;
    const writer = new GrowableFloat32(initialSamples);

    const sink = new AudioSampleSink(audioTrack);
    let lastReport = 0;

    for await (const sample of sink.samples()) {
      try {
        if (signal?.aborted) {
          throw new DOMException('Cancelled', 'AbortError');
        }

        const numCh = sample.numberOfChannels;
        const frames = sample.numberOfFrames;
        const rate = sample.sampleRate;
        const channels: Float32Array[] = [];

        // Extract planar float32 per channel (copyTo handles all WebCodecs sample formats).
        for (let c = 0; c < numCh; c++) {
          const chBuf = new Float32Array(frames);
          sample.copyTo(chBuf, { planeIndex: c, format: 'f32-planar' });
          channels.push(chBuf);
        }

        writer.pushResampledMono(channels, frames, rate, TARGET_SAMPLE_RATE);

        const now = performance.now();
        if (now - lastReport > 120) {
          lastReport = now;
          const currentSec = sample.timestamp + sample.duration;
          const fraction = totalSec > 0 ? Math.min(0.99, currentSec / totalSec) : 0;
          onProgress?.({
            fraction,
            currentSec,
            totalSec,
            method: 'mediabunny-webcodecs',
          });
        }
      } finally {
        sample.close();
      }
    }

    const mono16k = writer.finish();
    const durationSec = mono16k.length / TARGET_SAMPLE_RATE;
    onProgress?.({
      fraction: 1,
      currentSec: durationSec,
      totalSec: totalSec || durationSec,
      method: 'mediabunny-webcodecs',
    });

    return {
      samples: mono16k,
      durationSec,
      originalSampleRate: origRate,
      originalChannels: origChannels,
      method: 'mediabunny-webcodecs',
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Only fall back to AudioContext for small audio-only files (never multi-GB video).
    if (!isVideoFile(file) && file.size <= MAX_FALLBACK_AUDIO_BYTES) {
      return decodeSmallAudioFallback(file, onProgress);
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not stream-extract audio from "${file.name}": ${detail}. Try a Chromium browser (Chrome/Edge) for best MP4/MOV WebCodecs support.`,
    );
  } finally {
    input?.dispose();
  }
}
