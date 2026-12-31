/**
 * Highlights search query occurrences inside a container element using the
 * CSS Custom Highlight API (zero DOM mutation, zero innerHTML).
 * Returns the matched Ranges so callers can scroll/jump to the active match.
 */

interface HighlightRegistryLike {
  clear(): void;
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function getHighlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === 'undefined') return null;
  const registry = (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights;
  return registry && typeof registry.set === 'function' ? registry : null;
}

function getHighlightCtor(): (new (...ranges: Range[]) => { priority: number }) | null {
  const Ctor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => { priority: number } }).Highlight;
  return typeof Ctor === 'function' ? Ctor : null;
}

export function supportsCssHighlights(): boolean {
  return getHighlightRegistry() !== null && getHighlightCtor() !== null;
}

export function collectMatchRanges(container: HTMLElement, query: string): Range[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  let node = walker.nextNode();

  while (node) {
    const text = node.textContent;
    if (text) {
      const lower = text.toLowerCase();
      let pos = lower.indexOf(trimmed);
      while (pos !== -1) {
        const range = new Range();
        range.setStart(node, pos);
        range.setEnd(node, pos + trimmed.length);
        ranges.push(range);
        pos = lower.indexOf(trimmed, pos + trimmed.length);
      }
    }
    node = walker.nextNode();
  }

  return ranges;
}

export function applyCssHighlights(ranges: Range[], activeIndex: number): void {
  const registry = getHighlightRegistry();
  const HighlightCtor = getHighlightCtor();
  if (!registry || !HighlightCtor) return;

  registry.delete('search-results');
  registry.delete('search-active');

  if (ranges.length === 0) return;

  const allHighlight = new HighlightCtor(...ranges);
  allHighlight.priority = 0;
  registry.set('search-results', allHighlight);

  const safeIdx = Math.max(0, Math.min(ranges.length - 1, activeIndex));
  const activeHighlight = new HighlightCtor(ranges[safeIdx]);
  activeHighlight.priority = 1;
  registry.set('search-active', activeHighlight);
}

export function clearCssHighlights(): void {
  const registry = getHighlightRegistry();
  if (!registry) return;
  registry.delete('search-results');
  registry.delete('search-active');
}

export function scrollRangeIntoView(range: Range | undefined): void {
  if (!range) return;
  const el =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
