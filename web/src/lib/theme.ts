/**
 * The theme (NFR6.3): follows the device unless the person picks one, which is the only thing the
 * web app keeps in the browser (`ce.theme`).
 */
import { useEffect, useState } from 'react';
import { useMedia } from './media.ts';

export type ThemeChoice = 'system' | 'light' | 'dark';
export const THEME_KEY = 'ce.theme';

const stored = (): ThemeChoice => {
  const v = window.localStorage.getItem(THEME_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
};

export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(stored);
  const deviceDark = useMedia('(prefers-color-scheme: dark)');
  const dark = choice === 'dark' || (choice === 'system' && deviceDark);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);
  const choose = (next: ThemeChoice) => {
    if (next === 'system') window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, next);
    setChoice(next);
  };
  return { choice, choose, dark };
}
