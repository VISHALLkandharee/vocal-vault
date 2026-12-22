// Spoken replies.
import { prefs } from './prefs';

const SYMBOLS: Record<string, string> = {
  '!': 'exclamation mark', '@': 'at sign', '#': 'hash', $: 'dollar', '%': 'percent', '^': 'caret', '&': 'ampersand', '*': 'star',
  '(': 'open bracket', ')': 'close bracket', '-': 'dash', _: 'underscore', '=': 'equals', '+': 'plus', '.': 'dot', ',': 'comma',
  '?': 'question mark', '/': 'slash', '\\': 'backslash', ':': 'colon', ';': 'semicolon', '~': 'tilde', '[': 'open square bracket',
  ']': 'close square bracket', '{': 'open curly bracket', '}': 'close curly bracket', '<': 'less than', '>': 'greater than',
  '|': 'pipe', '"': 'double quote', "'": 'apostrophe', '`': 'backtick', ' ': 'space',
}; // prettier-ignore

/** Spells a password out, character by character. */
export const spell = (p: string) => [...p].map((c) => (/[A-Z]/.test(c) ? 'capital ' + c : (SYMBOLS[c] ?? c))).join(', ');

const supported = 'speechSynthesis' in window;
function utter(text: string, rate: number, done?: () => void) {
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = prefs.lang;
  u.rate = rate;
  if (done) u.onend = u.onerror = done;
  speechSynthesis.speak(u);
}

/** Says something. `force` speaks slowly even when spoken replies are off (reading a password on request). */
export function say(text: string, force = false) {
  if (!supported || (!prefs.speak && !force)) return;
  try {
    utter(text, force ? 0.85 : 1.02);
  } catch {
    /* speech is optional */
  }
}

/** Says something, then continues (for example listens again) once the sentence has finished. */
export function sayThen(text: string, next?: () => void) {
  let fired = false;
  const go = () => {
    if (fired) return;
    fired = true;
    if (next) setTimeout(next, 250);
  };
  if (!supported || !prefs.speak) return go();
  try {
    utter(text, 1.02, go);
    setTimeout(go, 2000 + text.length * 85); // some browsers never report the end
  } catch {
    go();
  }
}

export const stopSpeaking = () => {
  if (supported) speechSynthesis.cancel();
};
