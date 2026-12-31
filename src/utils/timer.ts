/**
 * Human-readable timer helpers (no jargon, clear everyday phrasing).
 */

export function formatElapsedClock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatDoneTime(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) {
    return `${total} s`;
  }
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return secs > 0 ? `${hrs} h ${mins} min ${secs} s` : `${hrs} h ${mins} min`;
  }
  return secs > 0 ? `${mins} min ${secs} s` : `${mins} min`;
}

export function formatEtaRemaining(elapsedSec: number, doneCount: number, totalCount: number): string | null {
  if (totalCount <= 0 || doneCount < 3 || doneCount >= totalCount) return null;
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return null;
  const remainingSec = (elapsedSec / doneCount) * (totalCount - doneCount);
  if (!Number.isFinite(remainingSec) || remainingSec < 0) return null;
  if (remainingSec < 12) return 'almost done';
  if (remainingSec < 60) {
    const rounded = Math.max(10, Math.round(remainingSec / 10) * 10);
    return `about ${rounded} s left`;
  }
  const mins = Math.round(remainingSec / 60);
  if (mins < 60) return `about ${mins} min left`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `about ${hrs} h ${remMins} min left` : `about ${hrs} h left`;
}
