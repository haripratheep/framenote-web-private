import type { ComputeBackend, ModelDtype, TranscriptSegment } from '../types.ts';
import { formatSrtTimestamp, formatTimestamp, stripExtension } from './format.ts';

export interface ExportMetadata {
  filename: string;
  durationSec?: number;
  language?: string | null;
  mode?: string;
  device?: ComputeBackend | null;
  dtype?: ModelDtype | null;
}

export function buildTxt(segments: TranscriptSegment[], meta: ExportMetadata): string {
  const lines: string[] = [
    'FrameNote Web — Private',
    `File: ${meta.filename}`,
    `Language: ${meta.language || 'auto-detect'}`,
  ];
  if (meta.mode) lines.push(`Mode: ${meta.mode}`);
  if (meta.device && meta.dtype) {
    lines.push(`Engine: Local browser (${meta.device.toUpperCase()}, ${meta.dtype} ONNX)`);
  }
  if (meta.durationSec && meta.durationSec > 0) {
    lines.push(`Duration: ${formatTimestamp(meta.durationSec)}`);
  }
  lines.push('Privacy: Processed 100% locally in the browser. Nothing uploaded.');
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
  // Revoke after a short tick so the browser starts the download cleanly.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
