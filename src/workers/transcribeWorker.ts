import { pipeline, env } from '@huggingface/transformers';
import { applyRepeatGuard, trimWordsToText } from '../audio/repeatGuard.ts';
import type {
  ComputeBackend,
  ModelDtype,
  TranscriptMode,
  TranscriptSegment,
  WordTimestamp,
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from '../types.ts';

const MODEL_ID = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';

// Never touch local filesystem paths; use browser Cache API so the model is downloaded once.
env.allowLocalModels = false;
env.useBrowserCache = true;

interface ProgressPayload {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

interface RawChunk {
  text?: string;
  timestamp?: [number | null, number | null];
}

interface RawAsrOutput {
  text?: string;
  chunks?: RawChunk[];
}

type AsrCallable = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<RawAsrOutput>;

interface LoadedEngine {
  asr: AsrCallable;
  device: ComputeBackend;
  dtype: ModelDtype;
}

let engine: LoadedEngine | null = null;
let cancelled = false;
let nextSegmentId = 1;
let queue: Promise<void> = Promise.resolve();

const fileTotals = new Map<string, { loaded: number; total: number }>();

function post(msg: WorkerOutboundMessage): void {
  self.postMessage(msg);
}

function handleProgress(event: ProgressPayload): void {
  const file = event.file || 'model';
  const status = event.status || 'progress';

  if (typeof event.loaded === 'number' && typeof event.total === 'number' && event.total > 0) {
    fileTotals.set(file, { loaded: Math.min(event.loaded, event.total), total: event.total });
  } else if (status === 'done' && fileTotals.has(file)) {
    const entry = fileTotals.get(file)!;
    fileTotals.set(file, { loaded: entry.total, total: entry.total });
  }

  let totalLoaded = 0;
  let totalBytes = 0;
  for (const entry of fileTotals.values()) {
    totalLoaded += entry.loaded;
    totalBytes += entry.total;
  }

  const overallPercent =
    totalBytes > 0
      ? Math.min(100, (totalLoaded / totalBytes) * 100)
      : typeof event.progress === 'number'
        ? Math.min(100, event.progress)
        : 0;

  post({
    type: 'model-progress',
    file,
    status,
    loaded: event.loaded ?? 0,
    total: event.total ?? 0,
    overallPercent,
    totalLoadedBytes: totalLoaded,
    totalBytes,
  });
}

async function createPipeline(device: ComputeBackend, dtype: ModelDtype): Promise<LoadedEngine> {
  fileTotals.clear();
  const asr = (await pipeline('automatic-speech-recognition', MODEL_ID, {
    device,
    dtype,
    progress_callback: handleProgress,
  })) as unknown as AsrCallable;

  return { asr, device, dtype };
}

async function initEngine(requestedDevice: ComputeBackend, requestedDtype: ModelDtype): Promise<void> {
  cancelled = false;
  nextSegmentId = 1;

  if (engine && engine.device === requestedDevice && engine.dtype === requestedDtype) {
    post({
      type: 'model-ready',
      device: engine.device,
      dtype: engine.dtype,
      fallbackUsed: false,
      loadTimeMs: 0,
    });
    return;
  }

  const t0 = performance.now();
  let fallbackUsed = false;
  let fallbackReason: string | undefined;

  try {
    engine = await createPipeline(requestedDevice, requestedDtype);
  } catch (err) {
    if (requestedDevice === 'webgpu') {
      fallbackReason = err instanceof Error ? err.message : String(err);
      fallbackUsed = true;
      post({
        type: 'device-fallback',
        from: 'webgpu',
        to: 'wasm',
        dtype: 'q4',
        reason: fallbackReason,
      });
      engine = await createPipeline('wasm', 'q4');
    } else {
      throw err;
    }
  }

  post({
    type: 'model-ready',
    device: engine.device,
    dtype: engine.dtype,
    fallbackUsed,
    fallbackReason,
    loadTimeMs: performance.now() - t0,
  });
}

/**
 * Groups word-level timestamps into readable transcript segments (sentence break,
 * natural pause >= 1.1s, or ~22 words per line) so clicking any line seeks accurately.
 */
function buildSegmentsFromWords(
  chunkStartSec: number,
  chunkEndSec: number,
  cleanText: string,
  words: WordTimestamp[] | undefined,
): TranscriptSegment[] {
  const trimmed = cleanText.trim();
  if (!trimmed) return [];

  if (!words || words.length === 0) {
    return [
      {
        id: nextSegmentId++,
        startSec: chunkStartSec,
        endSec: chunkEndSec,
        text: trimmed,
      },
    ];
  }

  const segments: TranscriptSegment[] = [];
  let bucket: WordTimestamp[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const text = bucket.map((w) => w.text.trim()).filter(Boolean).join(' ');
    if (text) {
      segments.push({
        id: nextSegmentId++,
        startSec: bucket[0].startSec,
        endSec: Math.max(bucket[bucket.length - 1].endSec, bucket[0].startSec + 0.4),
        text,
        words: bucket,
      });
    }
    bucket = [];
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const pause = word.startSec - prev.endSec;
      const endsSentence = /[.?!]["')\]»”’]*$/.test(prev.text.trim());
      if (pause >= 1.15 || (endsSentence && bucket.length >= 6) || bucket.length >= 24) {
        flush();
      }
    }
    bucket.push(word);
  }
  flush();

  return segments.length > 0
    ? segments
    : [{ id: nextSegmentId++, startSec: chunkStartSec, endSec: chunkEndSec, text: trimmed }];
}

function mapRawChunksToWords(rawChunks: RawChunk[] | undefined, offsetSec: number): WordTimestamp[] | undefined {
  if (!rawChunks || rawChunks.length === 0) return undefined;
  const words: WordTimestamp[] = [];
  for (const c of rawChunks) {
    const text = (c.text ?? '').trim();
    if (!text) continue;
    const rawStart = c.timestamp?.[0];
    const rawEnd = c.timestamp?.[1];
    const startSec = offsetSec + (typeof rawStart === 'number' && Number.isFinite(rawStart) ? rawStart : 0);
    const endSec =
      offsetSec +
      (typeof rawEnd === 'number' && Number.isFinite(rawEnd) ? rawEnd : startSec - offsetSec + 0.2);
    words.push({
      text,
      startSec: Math.max(0, startSec),
      endSec: Math.max(startSec, endSec),
    });
  }
  return words.length > 0 ? words : undefined;
}

async function runChunk(msg: Extract<WorkerInboundMessage, { type: 'transcribe-chunk' }>): Promise<void> {
  if (cancelled) return;
  if (!engine) {
    post({ type: 'error', requestId: msg.requestId, message: 'Model is not initialized.' });
    return;
  }

  const t0 = performance.now();
  const durationSec = Math.max(0.1, msg.endSec - msg.startSec);
  // Cap decoder tokens strictly proportional to chunk duration so runaway loops can't stall a tab.
  const maxNewTokens = Math.min(256, Math.max(48, Math.ceil(durationSec * 9)));

  const callOpts: Record<string, unknown> = {
    return_timestamps: 'word',
    transcript_mode: msg.transcriptMode as TranscriptMode,
    max_new_tokens: maxNewTokens,
  };
  if (msg.language) {
    callOpts.language = msg.language;
  }

  let output: RawAsrOutput;
  try {
    output = await engine.asr(msg.samples, callOpts);
  } catch (err) {
    // If WebGPU fails mid-run (e.g. driver reset / OOM / device loss), fall back to WASM once.
    if (engine.device === 'webgpu') {
      const reason = err instanceof Error ? err.message : String(err);
      post({
        type: 'device-fallback',
        from: 'webgpu',
        to: 'wasm',
        dtype: 'q4',
        reason,
      });
      engine = await createPipeline('wasm', 'q4');
      output = await engine.asr(msg.samples, callOpts);
    } else {
      throw err;
    }
  }

  if (cancelled) return;

  const rawText = output.text ?? '';
  const guard = applyRepeatGuard(rawText, durationSec);

  let segments: TranscriptSegment[] = [];
  if (!guard.dropped && guard.text) {
    const rawWords = mapRawChunksToWords(output.chunks, msg.startSec);
    const words = guard.trimmed ? trimWordsToText(rawWords, guard.text) : rawWords;
    segments = buildSegmentsFromWords(msg.startSec, msg.endSec, guard.text, words);
  }

  post({
    type: 'chunk-result',
    requestId: msg.requestId,
    chunkIndex: msg.chunkIndex,
    totalChunks: msg.totalChunks,
    segments,
    droppedLoop: guard.dropped,
    trimmedLoop: guard.trimmed,
    loopReason: guard.reason,
    elapsedMs: performance.now() - t0,
  });
}

self.addEventListener('message', (event: MessageEvent<WorkerInboundMessage>) => {
  const data = event.data;
  if (data.type === 'cancel') {
    cancelled = true;
    return;
  }

  // Serialize GPU/WASM work so one chunk finishes and releases KV cache before the next starts.
  queue = queue
    .then(async () => {
      if (data.type === 'init') {
        await initEngine(data.device, data.dtype);
      } else if (data.type === 'transcribe-chunk') {
        await runChunk(data);
      }
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      post({
        type: 'error',
        requestId: data.type === 'transcribe-chunk' ? data.requestId : undefined,
        message,
      });
    });
});
