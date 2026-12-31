import type { ComputeBackend, ModelDtype, TranscriptSegment } from '../types.ts';
import { formatSrtTimestamp, formatTimestamp, stripExtension } from './format.ts';

export interface ExportMetadata {
  filename: string;
  durationSec?: number;
  language?: string | null;
  mode?: string;
  appMode?: 'private' | 'fast';
  keyTerms?: string;
  device?: ComputeBackend | null;
  dtype?: ModelDtype | null;
}

export function buildTxt(segments: TranscriptSegment[], meta: ExportMetadata): string {
  const heading = meta.appMode === 'fast' ? 'FrameNote Web — Fast' : 'FrameNote Web — Private';
  const lines: string[] = [
    heading,
    `File: ${meta.filename}`,
    `Language: ${meta.language || 'auto-detect'}`,
  ];
  if (meta.mode) lines.push(`Style: ${meta.mode}`);
  if (meta.appMode === 'fast') {
    lines.push(`Key terms: ${meta.keyTerms || '(none)'}`);
    lines.push('Privacy: Audio deleted from server after transcription. Video stayed on your device.');
  } else {
    lines.push('Privacy: Processed 100% on your device. Nothing uploaded.');
  }
  if (meta.durationSec && meta.durationSec > 0) {
    lines.push(`Duration: ${formatTimestamp(meta.durationSec)}`);
  }
  lines.push('');

  for (const seg of segments) {
    const clean = seg.text.trim();
    if (!clean) continue;
    lines.push(`[${formatTimestamp(seg.startSec)}] ${clean}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function buildSrt(segments: TranscriptSegment[]): string {
  const blocks: string[] = [];
  let index = 1;
  for (const seg of segments) {
    const clean = seg.text.trim();
    if (!clean) continue;
    const start = formatSrtTimestamp(seg.startSec);
    const end = formatSrtTimestamp(Math.max(seg.endSec, seg.startSec + 0.5));
    blocks.push(`${index}\n${start} --> ${end}\n${clean}`);
    index += 1;
  }
  return blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '';
}

export function getExportFilename(sourceFilename: string, ext: 'txt' | 'srt'): string {
  const base = stripExtension(sourceFilename).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'transcript';
  return `${base}.framenote.${ext}`;
}

export function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
