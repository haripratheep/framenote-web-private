import type { RepeatGuardResult, WordTimestamp } from '../types.ts';

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

export interface RepeatGuardOptions {
  /** Minimum consecutive identical single words considered a loop (default: 5). */
  maxSingleWordRepeat?: number;
  /** Minimum consecutive identical 2..6 word phrases considered a loop (default: 3). */
  maxPhraseRepeat?: number;
  /** Maximum phrase n-gram length to scan (default: 6). */
  maxPhraseLength?: number;
  /** Reject chunk outright if normalized tokens collapse to tiny unique ratio (default: true). */
  dropDominantLoop?: boolean;
  /** Max plausible words per second before treating output as degenerate flood (default: 7.5). */
  maxWordsPerSecond?: number;
}

/**
 * Detects and stops runaway decoder loops (repeated single word or short phrase
 * hallucinations on quiet or noisy audio). Preserves a legitimate non-looped
 * prefix if one precedes the loop; otherwise drops the looped gibberish cleanly.
 */
export function applyRepeatGuard(
  rawText: string,
  chunkDurationSec: number,
  options: RepeatGuardOptions = {},
): RepeatGuardResult {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) {
    return { text: '', dropped: false, trimmed: false };
  }

  const maxSingleRepeat = options.maxSingleWordRepeat ?? 5;
  const maxPhraseRepeat = options.maxPhraseRepeat ?? 3;
  const maxPhraseLength = options.maxPhraseLength ?? 6;
  const dropDominantLoop = options.dropDominantLoop ?? true;
  const maxWordsPerSecond = options.maxWordsPerSecond ?? 7.5;

  const rawWords = text.split(' ');
  const norm = rawWords.map(normalizeWord);

  // 1. Scan for earliest consecutive single-word loop (e.g. "the the the the the").
  let earliestLoopStart: number | null = null;
  let loopReason: string | undefined;

  let runStart = 0;
  for (let i = 1; i <= norm.length; i++) {
    const same = i < norm.length && norm[i] !== '' && norm[i] === norm[runStart];
    if (!same) {
      const runLen = i - runStart;
      if (norm[runStart] !== '' && runLen >= maxSingleRepeat) {
        if (earliestLoopStart === null || runStart < earliestLoopStart) {
          earliestLoopStart = runStart;
          loopReason = `word "${rawWords[runStart]}" repeated ${runLen}x`;
        }
        break;
      }
      runStart = i;
    }
  }

  // 2. Scan for consecutive n-gram phrase loops (n = 2..maxPhraseLength).
  for (let n = 2; n <= maxPhraseLength; n++) {
    for (let i = 0; i + n * maxPhraseRepeat <= norm.length; i++) {
      let allEmpty = true;
      for (let k = 0; k < n; k++) {
        if (norm[i + k] !== '') {
          allEmpty = false;
          break;
        }
      }
      if (allEmpty) continue;

      let repeats = 1;
      while (i + (repeats + 1) * n <= norm.length) {
        let matches = true;
        for (let k = 0; k < n; k++) {
          if (norm[i + k] !== norm[i + repeats * n + k]) {
            matches = false;
            break;
          }
        }
        if (!matches) break;
        repeats += 1;
      }

      if (repeats >= maxPhraseRepeat) {
        if (earliestLoopStart === null || i < earliestLoopStart) {
          const phrase = rawWords.slice(i, i + n).join(' ');
          earliestLoopStart = i;
          loopReason = `phrase "${phrase}" repeated ${repeats}x`;
        }
        break;
      }
    }
  }

  if (earliestLoopStart !== null) {
    // Keep any clean speech before the loop began (excluding a degenerate 1-2 word stub).
    const prefix = rawWords.slice(0, earliestLoopStart).join(' ').trim();
    if (earliestLoopStart >= 3 && prefix.length > 0) {
      return {
        text: prefix,
        dropped: false,
        trimmed: true,
        reason: loopReason,
      };
    }
    return {
      text: '',
      dropped: true,
      trimmed: false,
      reason: loopReason,
    };
  }

  // 3. Check for dominant non-adjacent loop (e.g. alternating gibberish filler).
  if (dropDominantLoop) {
    const validTokens = norm.filter((t) => t.length > 0);
    if (validTokens.length >= 16) {
      const uniqueCount = new Set(validTokens).size;
      const uniqueRatio = uniqueCount / validTokens.length;
      if (uniqueRatio < 0.22) {
        return {
          text: '',
          dropped: true,
          trimmed: false,
          reason: `low lexical diversity (${uniqueCount} unique of ${validTokens.length} words)`,
        };
      }
    }

    // Check impossible word rate (decoder runaway flood relative to chunk duration).
    if (chunkDurationSec >= 1 && rawWords.length >= 20) {
      const wps = rawWords.length / chunkDurationSec;
      if (wps > maxWordsPerSecond) {
        return {
          text: '',
          dropped: true,
          trimmed: false,
          reason: `runaway word rate (${wps.toFixed(1)} words/s)`,
        };
      }
    }
  }

  return { text, dropped: false, trimmed: false };
}

/**
 * Trims word-timestamp array to match a repeat-guarded trimmed text prefix.
 */
export function trimWordsToText(
  words: WordTimestamp[] | undefined,
  keptText: string,
): WordTimestamp[] | undefined {
  if (!words || words.length === 0) return undefined;
  const targetCount = keptText.trim() ? keptText.trim().split(/\s+/).length : 0;
  if (targetCount === 0) return undefined;
  if (words.length <= targetCount) return words;
  return words.slice(0, targetCount);
}
