import { KEYS, readJson, writeJson } from './storage';

export interface Prefs {
  lang: string;
  /** Minutes until auto-lock. */
  lock: number;
  speak: boolean;
  /** Read passwords aloud. */
  read: boolean;
  /** Copy as soon as a login is found. */
  auto: boolean;
}

export const prefs: Prefs = {
  lang: /^(en|ur|hi|ar|es|fr|de)/.test(navigator.language || '') ? navigator.language : 'en-US',
  lock: 15,
  speak: true,
  read: false,
  auto: true,
  ...readJson<Partial<Prefs>>(KEYS.prefs),
};

export function savePrefs() {
  try {
    writeJson(KEYS.prefs, prefs);
  } catch {
    /* settings still apply until the page closes */
  }
}
