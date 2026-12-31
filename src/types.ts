export type ComputeBackend = 'webgpu' | 'wasm';
export type ModelDtype = 'q4f16' | 'q4';
export type TranscriptMode = 'verbatim' | 'clean';

export interface WordTimestamp {
  text: string;
  startSec: number;
  endSec: number;
}

export interface TranscriptSegment {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string | null;
  words?: WordTimestamp[];
}

export interface AudioChunk {
  index: number;
  startSample: number;
  endSample: number;
  startSec: number;
  endSec: number;
  rms: number;
  samples: Float32Array;
}

export interface ChunkingStats {
  totalDurationSec: number;
  chunkCount: number;
  skippedSilentCount: number;
  maxChunkSec: number;
  avgChunkSec: number;
}

export interface RepeatGuardResult {
  text: string;
  dropped: boolean;
  trimmed: boolean;
  reason?: string;
}

export interface EngineCapabilities {
  webgpuAvailable: boolean;
  shaderF16: boolean;
  webCodecsAvailable: boolean;
  adapterLabel?: string;
  recommendedDevice: ComputeBackend;
  recommendedDtype: ModelDtype;
  estimatedDownloadMb: number;
}

export interface FileDownloadProgress {
  file: string;
  loaded: number;
  total: number;
  progress: number;
  status: string;
}

export interface WorkerInitMessage {
  type: 'init';
  device: ComputeBackend;
  dtype: ModelDtype;
}

export interface WorkerTranscribeChunkMessage {
  type: 'transcribe-chunk';
  requestId: number;
  chunkIndex: number;
  totalChunks: number;
  startSec: number;
  endSec: number;
  samples: Float32Array;
  language: string | null;
  transcriptMode: TranscriptMode;
}

export interface WorkerCancelMessage {
  type: 'cancel';
}

export type WorkerInboundMessage =
  | WorkerInitMessage
  | WorkerTranscribeChunkMessage
  | WorkerCancelMessage;

export type WorkerOutboundMessage =
  | {
      type: 'model-progress';
      file: string;
      status: string;
      loaded: number;
      total: number;
      overallPercent: number;
      totalLoadedBytes: number;
      totalBytes: number;
    }
  | {
      type: 'model-ready';
      device: ComputeBackend;
      dtype: ModelDtype;
      fallbackUsed: boolean;
      fallbackReason?: string;
      loadTimeMs: number;
    }
  | {
      type: 'chunk-result';
      requestId: number;
      chunkIndex: number;
      totalChunks: number;
      segments: TranscriptSegment[];
      droppedLoop: boolean;
      trimmedLoop: boolean;
      loopReason?: string;
      elapsedMs: number;
    }
  | {
      type: 'device-fallback';
      from: ComputeBackend;
      to: ComputeBackend;
      dtype: ModelDtype;
      reason: string;
    }
  | {
      type: 'error';
      requestId?: number;
      message: string;
    };

export type AppPhase =
  | 'idle'
  | 'demuxing'
  | 'chunking'
  | 'loading-model'
  | 'transcribing'
  | 'done'
  | 'cancelled'
  | 'error';

export interface RunStats {
  elapsedSec: number;
  audioDurationSec: number;
  chunksDone: number;
  chunksTotal: number;
  skippedSilentChunks: number;
  droppedLoopChunks: number;
  trimmedLoopChunks: number;
  wordCount: number;
  deviceUsed: ComputeBackend | null;
  dtypeUsed: ModelDtype | null;
  fallbackUsed: boolean;
}
