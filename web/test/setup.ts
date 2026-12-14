import { afterEach, expect, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import axe from 'axe-core';
import { appStatus } from '../src/lib/session.ts';

afterEach(() => {
  cleanup();
  appStatus.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/**
 * U19 (NFR7.2): every screen state is checked with axe-core. Colour contrast needs a real layout
 * engine, which jsdom has not, so it is left to the manual check (accessibility-check.md).
 */
export async function expectNoAxeViolations(container: Element) {
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  const found = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`);
  expect(found).toEqual([]);
}

/**
 * U19: the theme and narrow-screen hooks read `matchMedia`, which jsdom does not provide. Tests
 * that care call `stubMatchMedia`; every other test gets a wide, light-themed device.
 */
const defaultMatchMedia = (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  }) as MediaQueryList;
window.matchMedia = defaultMatchMedia;

/**
 * U19: the Tiptap editor (ProseMirror) measures the page to scroll to the cursor; jsdom has no
 * layout, so these answer "nothing on screen".
 */
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();
document.elementFromPoint = () => null;

export function stubMatchMedia(answer: boolean | ((query: string) => boolean) = false) {
  const matches = typeof answer === 'function' ? answer : () => answer;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return matches(query);
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
      addListener: (l: () => void) => listeners.add(l),
      removeListener: (l: () => void) => listeners.delete(l),
      dispatchEvent: () => true,
    })),
  );
  return { change: () => listeners.forEach((l) => l()) };
}
