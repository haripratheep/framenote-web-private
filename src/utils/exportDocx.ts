import type { TranscriptSegment } from '../types.ts';
import type { ExportMetadata } from './export.ts';
import { getExportFilename } from './export.ts';
import { formatTimestamp } from './format.ts';

/**
 * Generates a .docx file 100% in the browser using a lazy-loaded `docx` import
 * so it adds zero overhead to initial load or transcription speed/accuracy.
 */
export async function exportDocxFile(
  segments: TranscriptSegment[],
  meta: ExportMetadata,
): Promise<void> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');

  const heading = meta.appMode === 'fast' ? 'FrameNote Web — Fast' : 'FrameNote Web — Private';
  const privacyLine =
    meta.appMode === 'fast'
      ? 'Audio deleted from server after transcription. Video stayed on your device.'
      : 'Processed 100% on your device. Nothing uploaded.';

  const metaLines: string[] = [
    `File: ${meta.filename}`,
    `Language: ${meta.language || 'auto-detect'}`,
  ];
  if (meta.mode) metaLines.push(`Style: ${meta.mode}`);
  if (meta.appMode === 'fast') {
    metaLines.push(`Key terms: ${meta.keyTerms || '(none)'}`);
  }
  if (meta.durationSec && meta.durationSec > 0) {
    metaLines.push(`Duration: ${formatTimestamp(meta.durationSec)}`);
  }
  metaLines.push(`Privacy: ${privacyLine}`);

  const children = [
    new Paragraph({
      text: heading,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 140 },
    }),
    ...metaLines.map(
      (line) =>
        new Paragraph({
          children: [new TextRun({ text: line, size: 20, color: '4B5563' })],
          spacing: { after: 40 },
        }),
    ),
    new Paragraph({ text: '', spacing: { after: 160 } }),
  ];

  for (const seg of segments) {
    const clean = seg.text.trim();
    if (!clean) continue;

    const runs = [
      new TextRun({
        text: `[${formatTimestamp(seg.startSec)}] `,
        bold: true,
        font: 'Consolas',
        size: 20,
        color: '1D4ED8',
      }),
    ];

    if (seg.speaker && seg.speaker.trim()) {
      runs.push(
        new TextRun({
          text: `${seg.speaker.trim()}: `,
          bold: true,
          size: 22,
          color: '111827',
        }),
      );
    }

    runs.push(
      new TextRun({
        text: clean,
        size: 22,
        color: '111827',
      }),
    );

    children.push(
      new Paragraph({
        children: runs,
        spacing: { after: 120, line: 276 },
      }),
    );
  }

  const doc = new Document({
    creator: 'FrameNote Web',
    title: heading,
    sections: [{ children }],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = getExportFilename(meta.filename, 'txt').replace(/\.txt$/i, '.docx');
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
