import { useCallback, useEffect, useRef, useState } from 'react';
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
  EngineCapabilities,
  RunStats,
  TranscriptMode,
  TranscriptSegment,
  WorkerOutboundMessage,
} from './types.ts';
import { detectCapabilities, isModelCached } from './utils/capabilities.ts';
import { buildSrt, buildTxt, downloadTextFile, getExportFilename } from './utils/export.ts';
import {
  formatBytes,
  formatDuration,
  isSupportedMediaFile,
  isVideoFile,
  SUPPORTED_ACCEPT_ATTR,
} from './utils/format.ts';

type SetupState = 'checking' | 'preparing' | 'ready' | 'failed';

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
  const [setupState, setSetupState] = useState<SetupState>('checking');
  const [setupProgress, setSetupProgress] = useState<number | undefined>(undefined);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [language, setLanguage] = useState<'en' | 'auto'>('en');
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>('verbatim');

  const [phase, setPhase] = useState<AppPhase>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [progressValue, setProgressValue] = useState<number | undefined>(0);

  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [stats, setStats] = useState<RunStats>(EMPTY_STATS);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);
  const runStartRef = useRef(0);
  const engineReadyRef = useRef(false);

  const ensureWorker = useCallback(() => {
    if (!workerRef.current) {
      workerRef.current = new Worker(
        new URL('./workers/transcribeWorker.ts', import.meta.url),
        { type: 'module' },
      );
    }
    return workerRef.current;
  }, []);

  const initEngine = useCallback(
    (caps: EngineCapabilities, onProgress?: (pct: number | undefined) => void) => {
      const worker = ensureWorker();
      return new Promise<void>((resolve, reject) => {
        const onMessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
          const msg = ev.data;
          if (msg.type === 'model-progress') {
            const pct = Math.min(100, Math.round(msg.overallPercent));
            onProgress?.(pct > 0 ? pct : undefined);
          } else if (msg.type === 'device-fallback') {
            setNoticeMessage('Switched to a slower compatibility mode so transcription can finish.');
          } else if (msg.type === 'model-ready') {
            engineReadyRef.current = true;
            setStats((prev) => ({
              ...prev,
              deviceUsed: msg.device,
              dtypeUsed: msg.dtype,
              fallbackUsed: msg.fallbackUsed,
            }));
            cleanup();
            resolve();
          } else if (msg.type === 'error' && msg.requestId === undefined) {
            cleanup();
            reject(new Error('Could not finish setting up FrameNote. Check your connection and try again.'));
          }
        };
        const onError = () => {
          cleanup();
          reject(new Error('Could not start FrameNote in this browser. Try refreshing the page.'));
        };
        const cleanup = () => {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
        };
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({
          type: 'init',
          device: caps.recommendedDevice,
          dtype: caps.recommendedDtype,
        });
      });
    },
    [ensureWorker],
  );

  // First visit: run one-time setup with friendly progress bar.
  // Once cached locally, skip that screen completely!
  const runFirstVisitSetup = useCallback(
    async (caps: EngineCapabilities) => {
      setSetupError(null);
      setSetupState('preparing');
      setSetupProgress(undefined);
      try {
        await initEngine(caps, (pct) => setSetupProgress(pct));
        setSetupProgress(100);
        setSetupState('ready');
      } catch (err) {
        setSetupError(
          err instanceof Error
            ? err.message
            : 'Could not finish setup. Check your internet connection and try again.',
        );
        setSetupState('failed');
      }
    },
    [initEngine],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      const caps = await detectCapabilities();
      if (!alive) return;
      setCapabilities(caps);
      const cached = await isModelCached(caps.recommendedDtype);
      if (!alive) return;
      if (cached) {
        // Already cached — skip the setup screen entirely!
        setSetupState('ready');
      } else {
        await runFirstVisitSetup(caps);
      }
    })();
    return () => {
      alive = false;
    };
  }, [runFirstVisitSetup]);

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
      setStatusMessage('Ready to transcribe.');
      setProgressValue(0);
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
      engineReadyRef.current = false;
    }
    setPhase('cancelled');
    setProgressValue(0);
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
    setCurrentTimeSec(0);
  }, [isBusy, handleCancel]);

  const startTranscription = useCallback(async () => {
    if (!file || isBusy || !capabilities) return;

    const runId = activeRunIdRef.current + 1;
    activeRunIdRef.current = runId;
    runStartRef.current = performance.now();

    const controller = new AbortController();
    abortRef.current = controller;

    setSegments([]);
    setStats(EMPTY_STATS);
    setErrorMessage(null);
    setNoticeMessage(null);
    setPhase('demuxing');
    setProgressValue(0);
    setStatusMessage(
      isVideoFile(file)
        ? 'Reading audio from your video...'
        : 'Preparing your audio...',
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
              `Preparing audio: ${formatDuration(p.currentSec)} / ${formatDuration(p.totalSec)}`,
            );
          }
        },
      });
      if (isStale()) return;

      setPhase('chunking');
      setProgressValue(undefined);
      setStatusMessage('Finding natural pauses...');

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
        setStatusMessage('No audible speech found in this file.');
        return;
      }

      setStats((prev) => ({
        ...prev,
        audioDurationSec: demuxed.durationSec,
        chunksTotal: plan.chunks.length,
        skippedSilentChunks: plan.stats.skippedSilentCount,
      }));

      // If cached on disk from a previous visit (or after cancel), load quietly from local cache.
      if (!engineReadyRef.current) {
        setPhase('loading-model');
        setProgressValue(undefined);
        setStatusMessage('Getting ready...');
        await initEngine(capabilities, (pct) => {
          if (!isStale() && typeof pct === 'number') setProgressValue(pct);
        });
        if (isStale()) return;
      }

      const worker = ensureWorker();

      setPhase('transcribing');
      setProgressValue(0);

      let totalWords = 0;
      let droppedLoops = 0;
      let trimmedLoops = 0;

      for (let i = 0; i < plan.chunks.length; i++) {
        if (isStale()) return;
        const chunk = plan.chunks[i];
        setStatusMessage(
          `Transcribing part ${i + 1} of ${plan.chunks.length}`,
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
              setNoticeMessage('Switched to a slower compatibility mode so transcription can finish.');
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
              reject(new Error('Something went wrong while transcribing this part.'));
            }
          };
          const onError = () => {
            cleanup();
            reject(new Error('Transcription stopped unexpectedly. Try again with a shorter clip.'));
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
        `Done in ${formatDuration(totalElapsedSec)} · ${totalWords} words transcribed.`,
      );
    } catch (err) {
      if (isStale()) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setPhase('error');
      setProgressValue(0);
      setErrorMessage(err instanceof Error ? err.message : 'Transcription failed. Please try again.');
      setStatusMessage('Transcription stopped.');
    }
  }, [file, isBusy, capabilities, language, transcriptMode, initEngine, ensureWorker]);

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
    });
    downloadTextFile(content, getExportFilename(file.name, 'txt'), 'text/plain');
  }, [file, segments, stats.audioDurationSec, language, transcriptMode]);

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
  const isSlowBrowser = capabilities !== null && !capabilities.webgpuAvailable;

  // First-visit one-time setup screen (skipped entirely once saved locally).
  if (setupState === 'checking') {
    return (
      <div className="flex min-h-screen flex-col bg-[#0B0F17] text-[#F3F4F6]">
        <Header />
        <main className="mx-auto flex w-full max-w-md flex-1 items-center justify-center px-4" />
      </div>
    );
  }

  if (setupState === 'preparing' || setupState === 'failed') {
    return (
      <div className="flex min-h-screen flex-col bg-[#0B0F17] text-[#F3F4F6]">
        <Header />
        <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-4 py-12 text-center">
          <div className="w-full rounded-2xl border border-[#1F2937] bg-[#111827] p-7">
            <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[#1E3A8A]/40 text-[#60A5FA]">
              <ShieldCheck className="h-5.5 w-5.5" aria-hidden="true" />
            </div>

            <h2 className="text-[17px] font-semibold text-[#F3F4F6]">
              Getting FrameNote ready
            </h2>
            <p className="mt-1.5 text-[13.5px] text-[#94A3B8]">
              One-time, then it works offline.
            </p>

            {setupState === 'preparing' ? (
              <div className="mt-6 space-y-2">
                <progress
                  aria-label="Getting FrameNote ready"
                  max={100}
                  value={setupProgress}
                  className="fn-progress"
                />
                <p className="font-mono text-[12px] text-[#CBD5E1] tabular-nums" role="status" aria-live="polite">
                  {typeof setupProgress === 'number' ? `${setupProgress}%` : 'Starting...'}
                </p>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <p className="rounded-lg border border-[#991B1B]/80 bg-[#7F1D1D]/25 px-3 py-2 text-[12.5px] text-[#FECACA]" role="alert">
                  {setupError}
                </p>
                <button
                  type="button"
                  onClick={() => capabilities && runFirstVisitSetup(capabilities)}
                  className="inline-flex w-full items-center justify-center rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-medium text-white transition hover:bg-[#1D4ED8]"
                >
                  Try again
                </button>
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0F17] text-[#F3F4F6]">
      <Header />

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
        {isSlowBrowser && (
          <div
            role="note"
            className="flex items-start gap-2.5 rounded-xl border border-[#92400E]/70 bg-[#78350F]/25 px-4 py-3 text-[13px] text-[#FDE68A]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" aria-hidden="true" />
            <div>
              <strong className="font-semibold text-[#FEF3C7]">This browser may be slower.</strong>{' '}
              For faster transcription, try Chrome or Edge.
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
                  <p className="mt-0.5 text-[#94A3B8]">No server, tracking, or account. Files play straight from your device.</p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <FileVideo className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-[#F3F4F6]">Handles big videos</p>
                  <p className="mt-0.5 text-[#94A3B8]">Reads only the sound track — smooth even on long recordings.</p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-[#F3F4F6]">Works offline</p>
                  <p className="mt-0.5 text-[#94A3B8]">Saved right in your browser after the one-time setup.</p>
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
                <div className="grid grid-cols-2 gap-3">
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
                </div>

                <p className="mt-2.5 text-[11.5px] text-[#94A3B8]">
                  Key terms available in the desktop app.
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
                  </div>
                )}

                {stats.chunksTotal > 0 && (
                  <dl className="mt-3.5 grid grid-cols-2 gap-2 rounded-lg bg-[#0B0F17] p-2.5 text-center text-[11px]">
                    <div>
                      <dt className="text-[#94A3B8]">Progress</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-[#F3F4F6] tabular-nums">
                        {stats.chunksDone} / {stats.chunksTotal}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#94A3B8]">Words</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-[#F3F4F6] tabular-nums">
                        {stats.wordCount}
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
