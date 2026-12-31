import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileAudio,
  FileVideo,
  Info,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Upload,
} from 'lucide-react';
import { chunkAtSilences } from './audio/chunker.ts';
import { extractAudio16kMono } from './audio/demux.ts';
import { Header } from './components/Header.tsx';
import { TranscriptPanel } from './components/TranscriptPanel.tsx';
import type {
  AppPhase,
  ComputeBackend,
  EngineCapabilities,
  ModelDtype,
  RunStats,
  TranscriptMode,
  TranscriptSegment,
  WorkerOutboundMessage,
} from './types.ts';
import { detectCapabilities, MODEL_DOWNLOAD_MB } from './utils/capabilities.ts';
import { buildSrt, buildTxt, downloadTextFile, getExportFilename } from './utils/export.ts';
import {
  formatBytes,
  formatDuration,
  isSupportedMediaFile,
  isVideoFile,
  SUPPORTED_ACCEPT_ATTR,
} from './utils/format.ts';

type BackendPreference = 'auto' | 'webgpu' | 'wasm';

const EMPTY_STATS: RunStats = {
  elapsedSec: 0,
  audioDurationSec: 0,
  chunksDone: 0,
  chunksTotal: 0,
  skippedSilentChunks: 0,
  droppedLoopChunks: 0,
  trimmedLoopChunks: 0,
  wordCount: 0,
  deviceUsed: null,
  dtypeUsed: null,
  fallbackUsed: false,
};

export default function App() {
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [language, setLanguage] = useState<'en' | 'auto'>('en');
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>('verbatim');
  const [backendPref, setBackendPref] = useState<BackendPreference>('auto');

  const [phase, setPhase] = useState<AppPhase>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const [progressValue, setProgressValue] = useState<number | undefined>(0);
  const [downloadLabel, setDownloadLabel] = useState<string | null>(null);

  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [stats, setStats] = useState<RunStats>(EMPTY_STATS);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);
  const runStartRef = useRef(0);

  useEffect(() => {
    let alive = true;
    detectCapabilities().then((caps) => {
      if (alive) setCapabilities(caps);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!file) {
      setMediaUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setMediaUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const plannedDevice = useMemo<ComputeBackend>(() => {
    if (backendPref === 'wasm') return 'wasm';
    if (backendPref === 'webgpu') {
      return capabilities?.webgpuAvailable ? 'webgpu' : 'wasm';
    }
    return capabilities?.recommendedDevice ?? 'wasm';
  }, [backendPref, capabilities]);

  const plannedDtype = useMemo<ModelDtype>(() => {
    if (plannedDevice === 'webgpu' && capabilities?.shaderF16) return 'q4f16';
    return 'q4';
  }, [plannedDevice, capabilities]);

  const plannedDownloadMb = MODEL_DOWNLOAD_MB[plannedDtype];
  const isBusy =
    phase === 'demuxing' ||
    phase === 'chunking' ||
    phase === 'loading-model' ||
    phase === 'transcribing';

  const handleFileChosen = useCallback(
    (chosen: File | undefined) => {
      if (!chosen) return;
      if (!isSupportedMediaFile(chosen)) {
        setErrorMessage('Please choose an MP4, MOV, MP3, M4A, or WAV file.');
        return;
      }
      if (isBusy) {
        setNoticeMessage('Stop the current transcription before changing files.');
        return;
      }
      setFile(chosen);
      setSegments([]);
      setStats(EMPTY_STATS);
      setPhase('idle');
      setErrorMessage(null);
      setNoticeMessage(null);
      setStatusMessage('Ready to transcribe locally.');
      setProgressValue(0);
      setDownloadLabel(null);
      setCurrentTimeSec(0);
    },
    [isBusy],
  );

  const handleCancel = useCallback(() => {
    activeRunIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (workerRef.current) {
      workerRef.current.postMessage({ type: 'cancel' });
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setPhase('cancelled');
    setProgressValue(0);
    setDownloadLabel(null);
    setStatusMessage('Cancelled. Partial transcript kept below.');
  }, []);

  const handleReset = useCallback(() => {
    if (isBusy) handleCancel();
    setFile(null);
    setSegments([]);
    setStats(EMPTY_STATS);
    setPhase('idle');
    setErrorMessage(null);
    setNoticeMessage(null);
    setStatusMessage('');
    setProgressValue(0);
    setDownloadLabel(null);
    setCurrentTimeSec(0);
  }, [isBusy, handleCancel]);

  const startTranscription = useCallback(async () => {
    if (!file || isBusy) return;

    const runId = activeRunIdRef.current + 1;
    activeRunIdRef.current = runId;
    runStartRef.current = performance.now();

    const controller = new AbortController();
    abortRef.current = controller;

    setSegments([]);
    setStats(EMPTY_STATS);
    setErrorMessage(null);
    setNoticeMessage(null);
    setDownloadLabel(null);
    setPhase('demuxing');
    setProgressValue(0);
    setStatusMessage(
      isVideoFile(file)
        ? 'Extracting audio track locally (video stays on disk)...'
        : 'Decoding audio locally...',
    );

    const isStale = () => activeRunIdRef.current !== runId;

    try {
      const demuxed = await extractAudio16kMono(file, {
        signal: controller.signal,
        onProgress: (p) => {
          if (isStale()) return;
          setProgressValue(Math.round(p.fraction * 100));
          if (p.totalSec > 0) {
            setStatusMessage(
              `Extracting audio: ${formatDuration(p.currentSec)} / ${formatDuration(p.totalSec)}`,
            );
          }
        },
      });
      if (isStale()) return;

      setPhase('chunking');
      setProgressValue(undefined);
      setStatusMessage('Splitting audio at silences (<= 30s chunks)...');

      await new Promise((r) => setTimeout(r, 0));
      if (isStale()) return;

      const plan = chunkAtSilences(demuxed.samples, {
        minChunkSec: 10,
        targetChunkSec: 26,
        maxChunkSec: 30,
      });

      if (plan.chunks.length === 0) {
        setPhase('done');
        setProgressValue(100);
        setStats({
          ...EMPTY_STATS,
          audioDurationSec: demuxed.durationSec,
          skippedSilentChunks: plan.stats.skippedSilentCount,
          elapsedSec: (performance.now() - runStartRef.current) / 1000,
        });
        setStatusMessage('No audible speech detected in this file.');
        return;
      }

      setStats((prev) => ({
        ...prev,
        audioDurationSec: demuxed.durationSec,
        chunksTotal: plan.chunks.length,
        skippedSilentChunks: plan.stats.skippedSilentCount,
      }));

      setPhase('loading-model');
      setProgressValue(undefined);
      setStatusMessage(
        `Preparing local model (${plannedDevice.toUpperCase()}, ~${plannedDownloadMb} MB first visit, cached after)...`,
      );

      if (!workerRef.current) {
        workerRef.current = new Worker(
          new URL('./workers/transcribeWorker.ts', import.meta.url),
          { type: 'module' },
        );
      }
      const worker = workerRef.current;

      await new Promise<void>((resolve, reject) => {
        const onMessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
          if (isStale()) {
            cleanup();
            return;
          }
          const msg = ev.data;
          if (msg.type === 'model-progress') {
            setProgressValue(Math.round(msg.overallPercent));
            if (msg.totalBytes > 0) {
              setDownloadLabel(
                `${formatBytes(msg.totalLoadedBytes)} / ${formatBytes(msg.totalBytes)} · ${msg.file}`,
              );
            } else {
              setDownloadLabel(msg.file);
            }
            setStatusMessage(
              msg.overallPercent >= 100
                ? 'Loading model into memory...'
                : `Downloading model (${Math.round(msg.overallPercent)}%) — cached in browser after first visit`,
            );
          } else if (msg.type === 'device-fallback') {
            setNoticeMessage(
              `WebGPU was unavailable or failed (${msg.reason}). Switched automatically to CPU / WASM (${msg.dtype}).`,
            );
          } else if (msg.type === 'model-ready') {
            setStats((prev) => ({
              ...prev,
              deviceUsed: msg.device,
              dtypeUsed: msg.dtype,
              fallbackUsed: msg.fallbackUsed,
            }));
            setDownloadLabel(null);
            cleanup();
            resolve();
          } else if (msg.type === 'error' && msg.requestId === undefined) {
            cleanup();
            reject(new Error(msg.message));
          }
        };
        const onError = (err: ErrorEvent) => {
          cleanup();
          reject(new Error(err.message || 'Worker failed to start.'));
        };
        const cleanup = () => {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
        };
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({ type: 'init', device: plannedDevice, dtype: plannedDtype });
      });

      if (isStale()) return;

      setPhase('transcribing');
      setProgressValue(0);

      let totalWords = 0;
      let droppedLoops = 0;
      let trimmedLoops = 0;

      for (let i = 0; i < plan.chunks.length; i++) {
        if (isStale()) return;
        const chunk = plan.chunks[i];
        setStatusMessage(
          `Transcribing chunk ${i + 1} of ${plan.chunks.length} (${formatDuration(chunk.startSec)} – ${formatDuration(chunk.endSec)})`,
        );

        const requestId = i + 1;
        const chunkCopy = new Float32Array(chunk.samples);

        const result = await new Promise<
          Extract<WorkerOutboundMessage, { type: 'chunk-result' }>
        >((resolve, reject) => {
          const onMessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
            if (isStale()) {
              cleanup();
              return;
            }
            const msg = ev.data;
            if (msg.type === 'device-fallback') {
              setNoticeMessage(
                `WebGPU hit an error mid-run (${msg.reason}). Continuing on CPU / WASM (${msg.dtype}).`,
              );
              setStats((prev) => ({
                ...prev,
                deviceUsed: msg.to,
                dtypeUsed: msg.dtype,
                fallbackUsed: true,
              }));
            } else if (msg.type === 'chunk-result' && msg.requestId === requestId) {
              cleanup();
              resolve(msg);
            } else if (msg.type === 'error' && (msg.requestId === requestId || msg.requestId === undefined)) {
              cleanup();
              reject(new Error(msg.message));
            }
          };
          const onError = (err: ErrorEvent) => {
            cleanup();
            reject(new Error(err.message || 'Transcription worker crashed.'));
          };
          const cleanup = () => {
            worker.removeEventListener('message', onMessage);
            worker.removeEventListener('error', onError);
          };
          worker.addEventListener('message', onMessage);
          worker.addEventListener('error', onError);
          worker.postMessage(
            {
              type: 'transcribe-chunk',
              requestId,
              chunkIndex: i,
              totalChunks: plan.chunks.length,
              startSec: chunk.startSec,
              endSec: chunk.endSec,
              samples: chunkCopy,
              language: language === 'auto' ? null : language,
              transcriptMode,
            },
            [chunkCopy.buffer],
          );
        });

        if (isStale()) return;

        if (result.droppedLoop) droppedLoops += 1;
        if (result.trimmedLoop) trimmedLoops += 1;

        if (result.segments.length > 0) {
          const addedWords = result.segments.reduce(
            (sum, s) => sum + s.text.split(/\s+/).filter(Boolean).length,
            0,
          );
          totalWords += addedWords;
          setSegments((prev) => [...prev, ...result.segments]);
        }

        const doneCount = i + 1;
        setProgressValue(Math.round((doneCount / plan.chunks.length) * 100));
        setStats((prev) => ({
          ...prev,
          chunksDone: doneCount,
          droppedLoopChunks: droppedLoops,
          trimmedLoopChunks: trimmedLoops,
          wordCount: totalWords,
          elapsedSec: (performance.now() - runStartRef.current) / 1000,
        }));
      }

      if (isStale()) return;

      const totalElapsedSec = (performance.now() - runStartRef.current) / 1000;
      setPhase('done');
      setProgressValue(100);
      setStats((prev) => ({ ...prev, elapsedSec: totalElapsedSec }));
      setStatusMessage(
        `Done in ${formatDuration(totalElapsedSec)} · ${totalWords} words transcribed locally.`,
      );
    } catch (err) {
      if (isStale()) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setPhase('error');
      setProgressValue(0);
      setDownloadLabel(null);
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setStatusMessage('Transcription stopped.');
    }
  }, [file, isBusy, language, transcriptMode, plannedDevice, plannedDtype, plannedDownloadMb]);

  const handleSeek = useCallback((timeSec: number) => {
    const el = mediaRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, timeSec);
    el.play().catch(() => {});
  }, []);

  const handleExportTxt = useCallback(() => {
    if (!file || segments.length === 0) return;
    const content = buildTxt(segments, {
      filename: file.name,
      durationSec: stats.audioDurationSec,
      language: language === 'auto' ? null : language,
      mode: transcriptMode,
      device: stats.deviceUsed,
      dtype: stats.dtypeUsed,
    });
    downloadTextFile(content, getExportFilename(file.name, 'txt'), 'text/plain');
  }, [file, segments, stats, language, transcriptMode]);

  const handleExportSrt = useCallback(() => {
    if (!file || segments.length === 0) return;
    downloadTextFile(buildSrt(segments), getExportFilename(file.name, 'srt'), 'application/x-subrip');
  }, [file, segments]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      handleFileChosen(e.dataTransfer.files?.[0]);
    },
    [handleFileChosen],
  );

  const fileIsVideo = file ? isVideoFile(file) : false;

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0F17] text-[#F3F4F6]">
      <Header capabilities={capabilities} activeDevice={stats.deviceUsed} />

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
        {plannedDevice === 'wasm' && capabilities !== null && (
          <div
            role="note"
            className="flex items-start gap-2.5 rounded-xl border border-[#92400E]/70 bg-[#78350F]/25 px-4 py-3 text-[13px] text-[#FDE68A]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" aria-hidden="true" />
            <div>
              <strong className="font-semibold text-[#FEF3C7]">WebGPU unavailable — running on CPU.</strong>{' '}
              Transcription will be slower in a browser tab (first load ~{MODEL_DOWNLOAD_MB.q4} MB, cached after). For faster local transcription, use Chrome or Edge with WebGPU enabled.
            </div>
          </div>
        )}

        {noticeMessage && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-[#1E40AF]/70 bg-[#1E3A8A]/25 px-4 py-3 text-[13px] text-[#BFDBFE]"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
            <span>{noticeMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xl border border-[#991B1B]/80 bg-[#7F1D1D]/25 px-4 py-3 text-[13px] text-[#FECACA]"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F87171]" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="shrink-0 text-[12px] font-medium underline"
            >
              Dismiss
            </button>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept={SUPPORTED_ACCEPT_ATTR}
          onChange={(e) => {
            handleFileChosen(e.target.files?.[0]);
            e.target.value = '';
          }}
          className="hidden"
        />

        {!file ? (
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 py-8">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              aria-label="Drop or select a local video or audio file"
              className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-16 text-center transition ${
                isDragging
                  ? 'border-[#3B82F6] bg-[#1E3A8A]/20'
                  : 'border-[#334155] bg-[#111827] hover:border-[#3B82F6]/70 hover:bg-[#161F30]'
              }`}
            >
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#1E3A8A]/40 text-[#60A5FA]">
                <Upload className="h-6 w-6" aria-hidden="true" />
              </div>
              <p className="text-[16px] font-semibold text-[#F3F4F6]">
                Drop a video or audio file to transcribe locally
              </p>
              <p className="mt-1.5 text-[13px] text-[#94A3B8]">
                MP4, MOV, MP3, M4A, or WAV · Stays on this device, never uploaded
              </p>
              <span className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition hover:bg-[#1D4ED8]">
                Choose file
              </span>
            </div>

            <div className="grid gap-3 rounded-xl border border-[#1F2937] bg-[#111827] p-4 text-[12.5px] text-[#CBD5E1] sm:grid-cols-3">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-[#F3F4F6]">Zero uploads</p>
                  <p className="mt-0.5 text-[#94A3B8]">No server, analytics, or account. Files play directly from disk.</p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <FileVideo className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-[#F3F4F6]">Streaming audio strip</p>
                  <p className="mt-0.5 text-[#94A3B8]">Reads only the audio track — safe for large videos.</p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-[#F3F4F6]">Cached after first load</p>
                  <p className="mt-0.5 text-[#94A3B8]">
                    ~{MODEL_DOWNLOAD_MB.q4f16} MB on WebGPU or ~{MODEL_DOWNLOAD_MB.q4} MB on CPU, cached locally.
                  </p>
                </div>
              </div>
            </div>

            <p className="text-center text-[12px] text-[#94A3B8]">
              Key terms available in the desktop app.
            </p>
          </div>
        ) : (
          <div className="grid flex-1 gap-5 lg:grid-cols-12">
            <div className="flex flex-col gap-4 lg:col-span-5">
              <div className="overflow-hidden rounded-xl border border-[#1F2937] bg-[#111827]">
                <div className="flex items-center justify-between gap-2 border-b border-[#1F2937] px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    {fileIsVideo ? (
                      <FileVideo className="h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                    ) : (
                      <FileAudio className="h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                    )}
                    <span className="truncate text-[13px] font-medium text-[#F3F4F6]" title={file.name}>
                      {file.name}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11.5px] text-[#94A3B8]">
                    {formatBytes(file.size)}
                  </span>
                </div>

                {mediaUrl && fileIsVideo && (
                  <video
                    ref={mediaRef as React.RefObject<HTMLVideoElement>}
                    src={mediaUrl}
                    controls
                    preload="metadata"
                    onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
                    className="aspect-video w-full bg-black"
                  />
                )}

                {mediaUrl && !fileIsVideo && (
                  <div className="px-4 py-6">
                    <audio
                      ref={mediaRef as React.RefObject<HTMLAudioElement>}
                      src={mediaUrl}
                      controls
                      preload="metadata"
                      onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
                      className="w-full"
                    />
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#1F2937] bg-[#111827] p-4">
                <div className="grid grid-cols-3 gap-3">
                  <label className="flex flex-col gap-1 text-[11.5px] font-medium text-[#94A3B8]">
                    Language
                    <select
                      value={language}
                      disabled={isBusy}
                      onChange={(e) => setLanguage(e.target.value as 'en' | 'auto')}
                      className="rounded-lg border border-[#334155] bg-[#0B0F17] px-2.5 py-1.5 text-[13px] text-[#F3F4F6] disabled:opacity-50"
                    >
                      <option value="en">English</option>
                      <option value="auto">Auto-detect</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px] font-medium text-[#94A3B8]">
                    Style
                    <select
                      value={transcriptMode}
                      disabled={isBusy}
                      onChange={(e) => setTranscriptMode(e.target.value as TranscriptMode)}
                      className="rounded-lg border border-[#334155] bg-[#0B0F17] px-2.5 py-1.5 text-[13px] text-[#F3F4F6] disabled:opacity-50"
                    >
                      <option value="verbatim">Verbatim</option>
                      <option value="clean">Clean</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px] font-medium text-[#94A3B8]">
                    Engine
                    <select
                      value={backendPref}
                      disabled={isBusy}
                      onChange={(e) => setBackendPref(e.target.value as BackendPreference)}
                      className="rounded-lg border border-[#334155] bg-[#0B0F17] px-2.5 py-1.5 text-[13px] text-[#F3F4F6] disabled:opacity-50"
                    >
                      <option value="auto">Auto ({capabilities?.recommendedDevice === 'webgpu' ? 'WebGPU' : 'CPU'})</option>
                      {capabilities?.webgpuAvailable && <option value="webgpu">WebGPU</option>}
                      <option value="wasm">CPU / WASM</option>
                    </select>
                  </label>
                </div>

                <p className="mt-2.5 text-[11.5px] text-[#94A3B8]">
                  First load downloads <strong className="font-medium text-[#E2E8F0]">~{plannedDownloadMb} MB</strong> (cached in your browser afterward). Key terms available in the desktop app.
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {!isBusy ? (
                    <button
                      type="button"
                      onClick={startTranscription}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition hover:bg-[#1D4ED8]"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {segments.length > 0 ? 'Transcribe again' : 'Start transcription'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#991B1B] bg-[#7F1D1D]/35 px-4 py-2 text-[13px] font-medium text-[#FECACA] transition hover:bg-[#7F1D1D]/55"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      Cancel
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isBusy}
                    className="rounded-lg border border-[#334155] bg-[#161F30] px-3 py-2 text-[13px] font-medium text-[#E2E8F0] transition hover:bg-[#1E293B] disabled:opacity-40"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={handleReset}
                    aria-label="Clear file"
                    className="rounded-lg border border-[#334155] bg-[#161F30] p-2 text-[#CBD5E1] transition hover:bg-[#1E293B]"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                {(isBusy || phase === 'done' || phase === 'cancelled' || statusMessage) && (
                  <div className="mt-4 space-y-1.5 border-t border-[#1F2937] pt-3.5">
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="truncate text-[#E2E8F0]" role="status" aria-live="polite">
                        {statusMessage}
                      </span>
                      {typeof progressValue === 'number' && (
                        <span className="shrink-0 font-mono text-[11.5px] font-medium text-[#CBD5E1] tabular-nums">
                          {progressValue}%
                        </span>
                      )}
                    </div>
                    <progress
                      aria-label="Transcription progress"
                      max={100}
                      value={progressValue}
                      className={`fn-progress ${phase === 'done' ? 'fn-progress-success' : ''}`}
                    />
                    {downloadLabel && (
                      <p className="truncate font-mono text-[11px] text-[#94A3B8]" title={downloadLabel}>
                        {downloadLabel}
                      </p>
                    )}
                  </div>
                )}

                {(stats.chunksTotal > 0 || stats.skippedSilentChunks > 0) && (
                  <dl className="mt-3.5 grid grid-cols-3 gap-2 rounded-lg bg-[#0B0F17] p-2.5 text-center text-[11px]">
                    <div>
                      <dt className="text-[#94A3B8]">Chunks (&le;30s)</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-[#F3F4F6] tabular-nums">
                        {stats.chunksDone}/{stats.chunksTotal}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#94A3B8]">Quiet skipped</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-[#F3F4F6] tabular-nums">
                        {stats.skippedSilentChunks}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#94A3B8]">Loops blocked</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-[#F3F4F6] tabular-nums">
                        {stats.droppedLoopChunks + stats.trimmedLoopChunks}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>
            </div>

            <div className="lg:col-span-7">
              <TranscriptPanel
                segments={segments}
                currentTimeSec={currentTimeSec}
                isTranscribing={isBusy}
                onSeek={handleSeek}
                onExportTxt={handleExportTxt}
                onExportSrt={handleExportSrt}
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
