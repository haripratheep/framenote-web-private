import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, FileText, Search, X } from 'lucide-react';
import type { TranscriptSegment } from '../types.ts';
import { formatTimestamp } from '../utils/format.ts';
import {
  applyCssHighlights,
  clearCssHighlights,
  collectMatchRanges,
  scrollRangeIntoView,
  supportsCssHighlights,
} from '../utils/searchHighlight.ts';

interface TranscriptPanelProps {
  segments: TranscriptSegment[];
  currentTimeSec: number;
  isTranscribing: boolean;
  onSeek: (timeSec: number) => void;
  onExportTxt: () => void;
  onExportSrt: () => void;
  onExportDocx: () => void;
}

interface FallbackMatchPos {
  segmentId: number;
  occurrenceInSegment: number;
}

function renderTextWithMarks(
  text: string,
  query: string,
  segmentId: number,
  activeMatch: FallbackMatchPos | null,
) {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let occ = 0;

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerQ, cursor);
    if (idx === -1) {
      nodes.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    const isActive =
      activeMatch !== null &&
      activeMatch.segmentId === segmentId &&
      activeMatch.occurrenceInSegment === occ;
    nodes.push(
      <mark
        key={`${segmentId}-${idx}`}
        data-match-active={isActive ? 'true' : undefined}
        className={isActive ? 'fn-search-mark-active' : 'fn-search-mark'}
      >
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
    occ += 1;
  }

  return nodes;
}

export function TranscriptPanel({
  segments,
  currentTimeSec,
  isTranscribing,
  onSeek,
  onExportTxt,
  onExportSrt,
  onExportDocx,
}: TranscriptPanelProps) {
  const [query, setQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [cssMatchCount, setCssMatchCount] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rangesRef = useRef<Range[]>([]);
  const useCssHighlights = useMemo(() => supportsCssHighlights(), []);

  const fallbackMatches = useMemo<FallbackMatchPos[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const list: FallbackMatchPos[] = [];
    for (const seg of segments) {
      const lower = seg.text.toLowerCase();
      let pos = lower.indexOf(q);
      let occ = 0;
      while (pos !== -1) {
        list.push({ segmentId: seg.id, occurrenceInSegment: occ });
        occ += 1;
        pos = lower.indexOf(q, pos + q.length);
      }
    }
    return list;
  }, [segments, query]);

  const totalMatches = useCssHighlights ? cssMatchCount : fallbackMatches.length;

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [query]);

  useEffect(() => {
    if (!useCssHighlights) return;
    const container = listRef.current;
    if (!container || !query.trim()) {
      rangesRef.current = [];
      setCssMatchCount(0);
      clearCssHighlights();
      return;
    }

    const ranges = collectMatchRanges(container, query);
    rangesRef.current = ranges;
    setCssMatchCount(ranges.length);

    if (ranges.length === 0) {
      clearCssHighlights();
      return;
    }

    const clamped = Math.min(activeMatchIndex, ranges.length - 1);
    applyCssHighlights(ranges, clamped);

    return () => {
      clearCssHighlights();
    };
  }, [useCssHighlights, query, segments, activeMatchIndex]);

  const jumpToMatch = (nextIdx: number) => {
    if (totalMatches === 0) return;
    const wrapped = ((nextIdx % totalMatches) + totalMatches) % totalMatches;
    setActiveMatchIndex(wrapped);

    if (useCssHighlights) {
      const range = rangesRef.current[wrapped];
      if (range) {
        applyCssHighlights(rangesRef.current, wrapped);
        scrollRangeIntoView(range);
      }
    } else {
      requestAnimationFrame(() => {
        const el = listRef.current?.querySelector('mark[data-match-active="true"]');
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  };

  const activeSegmentId = useMemo(() => {
    for (let i = segments.length - 1; i >= 0; i--) {
      if (currentTimeSec >= segments[i].startSec - 0.15) {
        return segments[i].id;
      }
    }
    return null;
  }, [segments, currentTimeSec]);

  const activeFallbackMatch =
    !useCssHighlights && fallbackMatches.length > 0
      ? fallbackMatches[Math.min(activeMatchIndex, fallbackMatches.length - 1)]
      : null;

  const hasTranscript = segments.length > 0;

  return (
    <section
      aria-label="Transcript"
      className="flex h-full min-h-[440px] flex-col overflow-hidden rounded-xl border border-[#1F2937] bg-[#111827]"
    >
      {/* Toolbar: Search + Export */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1F2937] px-4 py-3">
        <div className="relative flex min-w-[200px] flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-4 w-4 text-[#64748B]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && totalMatches > 0) {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? activeMatchIndex - 1 : activeMatchIndex + 1);
              }
            }}
            placeholder="Search transcript..."
            aria-label="Search transcript"
            className="w-full rounded-lg border border-[#334155] bg-[#0B0F17] py-1.5 pl-8 pr-24 text-[13px] text-[#F3F4F6] placeholder:text-[#64748B] focus:border-[#3B82F6] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/25"
          />
          {query && (
            <div className="absolute right-1.5 flex items-center gap-0.5">
              <span className="mr-1 font-mono text-[11px] text-[#CBD5E1]" aria-live="polite">
                {totalMatches > 0 ? `${Math.min(activeMatchIndex + 1, totalMatches)}/${totalMatches}` : '0 matches'}
              </span>
              <button
                type="button"
                onClick={() => jumpToMatch(activeMatchIndex - 1)}
                disabled={totalMatches === 0}
                aria-label="Previous match"
                className="rounded p-0.5 text-[#CBD5E1] hover:bg-[#1F2937] disabled:opacity-35"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => jumpToMatch(activeMatchIndex + 1)}
                disabled={totalMatches === 0}
                aria-label="Next match"
                className="rounded p-0.5 text-[#CBD5E1] hover:bg-[#1F2937] disabled:opacity-35"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="rounded p-0.5 text-[#CBD5E1] hover:bg-[#1F2937]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onExportTxt}
            disabled={!hasTranscript}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#334155] bg-[#161F30] px-2.5 py-1.5 text-[12px] font-medium text-[#F3F4F6] transition hover:bg-[#1E293B] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            .txt
          </button>
          <button
            type="button"
            onClick={onExportSrt}
            disabled={!hasTranscript}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#334155] bg-[#161F30] px-2.5 py-1.5 text-[12px] font-medium text-[#F3F4F6] transition hover:bg-[#1E293B] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            .srt
          </button>
          <button
            type="button"
            onClick={onExportDocx}
            disabled={!hasTranscript}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#334155] bg-[#161F30] px-2.5 py-1.5 text-[12px] font-medium text-[#F3F4F6] transition hover:bg-[#1E293B] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            .docx
          </button>
        </div>
      </div>

      {/* Scrollable transcript body */}
      <div
        ref={listRef}
        className="fn-scroll flex-1 space-y-1 overflow-y-auto px-3 py-3"
      >
        {!hasTranscript ? (
          <div className="flex h-full min-h-[280px] flex-col items-center justify-center px-6 text-center">
            <p className="text-[14px] font-medium text-[#E2E8F0]">
              {isTranscribing ? 'Transcribing locally...' : 'Your transcript will appear here'}
            </p>
            <p className="mt-1 max-w-sm text-[12.5px] text-[#94A3B8]">
              {isTranscribing
                ? 'Lines appear live as transcription progresses. Click any line to jump the player.'
                : 'Select a local audio or video file and click Start transcription. Audio never leaves this tab.'}
            </p>
          </div>
        ) : (
          segments.map((seg) => {
            const isCurrent = seg.id === activeSegmentId;
            return (
              <button
                key={seg.id}
                type="button"
                onClick={() => onSeek(seg.startSec)}
                className={`group flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                  isCurrent
                    ? 'bg-[#1E3A8A]/35 ring-1 ring-[#2563EB]/70'
                    : 'hover:bg-[#161F30]'
                }`}
              >
                <span
                  className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                    isCurrent
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#1F2937] text-[#CBD5E1] group-hover:bg-[#334155]'
                  }`}
                >
                  {formatTimestamp(seg.startSec)}
                </span>
                <span className="flex-1 text-[14px] leading-relaxed text-[#F1F5F9]">
                  {seg.speaker && seg.speaker.trim() && (
                    <strong className="mr-1.5 font-semibold text-[#93C5FD]">
                      {seg.speaker.trim()}:
                    </strong>
                  )}
                  {useCssHighlights
                    ? seg.text
                    : renderTextWithMarks(seg.text, query, seg.id, activeFallbackMatch)}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Footer summary */}
      <div className="flex items-center justify-between border-t border-[#1F2937] bg-[#0F1522] px-4 py-2 text-[11.5px] text-[#94A3B8]">
        <span>{segments.length} {segments.length === 1 ? 'line' : 'lines'}</span>
        <span>Click any line to seek · No watermark, no limit</span>
      </div>
    </section>
  );
}
