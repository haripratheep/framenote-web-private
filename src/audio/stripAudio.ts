import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
} from 'mediabunny';
import { getFileExtension, isVideoFile, stripExtension } from '../utils/format.ts';

export interface StrippedAudio {
  blob: Blob;
  filename: string;
  mimeType: string;
}

export interface StripProgress {
  fraction: number;
}

const COMPRESSED_AUDIO_EXTS = new Set(['.mp3', '.m4a']);
const MAX_DIRECT_AUDIO_BYTES = 100 * 1024 * 1024;

/**
 * Strips ONLY the audio track from a local file for Fast mode upload.
 * Video stays completely on the user's device and is never decoded or uploaded.
 */
export async function stripAudioForFastMode(
  file: File,
  options: {
    signal?: AbortSignal;
    onProgress?: (p: StripProgress) => void;
  } = {},
): Promise<StrippedAudio> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');

  const ext = getFileExtension(file.name);
  const baseName = stripExtension(file.name) || 'audio';

  if (!isVideoFile(file) && COMPRESSED_AUDIO_EXTS.has(ext) && file.size <= MAX_DIRECT_AUDIO_BYTES) {
    onProgress?.({ fraction: 1 });
    return {
      blob: file,
      filename: file.name,
      mimeType: file.type || (ext === '.mp3' ? 'audio/mpeg' : 'audio/mp4'),
    };
  }

  try {
    return await runConversion(file, baseName, 'opus-webm', signal, onProgress);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    try {
      return await runConversion(file, baseName, 'remux-m4a', signal, onProgress);
    } catch (remuxErr) {
      if (remuxErr instanceof DOMException && remuxErr.name === 'AbortError') throw remuxErr;
      if (!isVideoFile(file) && file.size <= MAX_DIRECT_AUDIO_BYTES) {
        onProgress?.({ fraction: 1 });
        return {
          blob: file,
          filename: file.name,
          mimeType: file.type || 'audio/wav',
        };
      }
      throw new Error('Could not prepare the audio from this video. Try Chrome or Edge, or switch to Private mode.');
    }
  }
}

async function runConversion(
  file: File,
  baseName: string,
  mode: 'opus-webm' | 'remux-m4a',
  signal?: AbortSignal,
  onProgress?: (p: StripProgress) => void,
): Promise<StrippedAudio> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  try {
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!audioTrack) {
      throw new Error('No audio found in this file.');
    }

    const target = new BufferTarget();
    const output = new Output({
      format: mode === 'opus-webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });

    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: { discard: true },
      audio:
        mode === 'opus-webm'
          ? {
              codec: 'opus',
              numberOfChannels: 1,
              sampleRate: 48_000,
              bitrate: 48_000,
              forceTranscode: true,
            }
          : { forceTranscode: false },
    });

    if (!conversion.isValid) {
      throw new Error('Audio format not supported for fast preparation.');
    }

    const onAbort = () => {
      conversion.cancel().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    conversion.onProgress = (progress: number) => {
      onProgress?.({ fraction: Math.max(0, Math.min(1, progress)) });
    };

    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }

    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (!target.buffer) {
      throw new Error('Could not prepare audio.');
    }

    const mimeType = mode === 'opus-webm' ? 'audio/webm' : 'audio/mp4';
    const outExt = mode === 'opus-webm' ? '.webm' : '.m4a';
    return {
      blob: new Blob([target.buffer], { type: mimeType }),
      filename: `${baseName}${outExt}`,
      mimeType,
    };
  } finally {
    input.dispose();
  }
}
