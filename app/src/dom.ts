import { esc } from '@core';
import type { ElementIds } from './elements';

export const $ = <K extends keyof ElementIds>(id: K): ElementIds[K] => document.getElementById(id) as unknown as ElementIds[K];

export const hide = (id: keyof ElementIds, hidden: boolean) => $(id).classList.toggle('hidden', hidden);
export const text = (id: keyof ElementIds, value: string) => ($(id).textContent = value);

/** Runs a submit handler without the browser's own form submit. */
export function onSubmit(id: 'fKept' | 'fUnlock' | 'fSetup' | 'fSetupIn' | 'fEntry' | 'fCmd' | 'fChange' | 'fDel' | 'fRecover', fn: () => unknown) {
  let running = false;
  $(id).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (running) return; // pressed again while the first press is still working
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  });
}

/** Shows a button as busy while `fn` runs, then restores it. */
export async function busy(b: HTMLButtonElement, label: string, fn: () => Promise<unknown>) {
  const before = b.textContent;
  b.disabled = true;
  b.textContent = label;
  try {
    await fn();
  } finally {
    b.disabled = false;
    b.textContent = before;
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string, ms = 2600) {
  const t = $('toast');
  // An open dialog covers the page, so the message has to live inside it to be seen.
  const parent = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  if (t.parentNode !== parent) parent.appendChild(t);
  t.textContent = message;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const closeDialogs = (except?: string) => {
  for (const d of document.querySelectorAll('dialog')) if (d.open && d.id !== except) d.close();
};

/** Focuses a field once it's on screen, unless the person has already moved to another one. */
export function focusSoon(el: HTMLElement) {
  const before = document.activeElement;
  setTimeout(() => {
    if (document.activeElement === before || document.activeElement === document.body) el.focus();
  }, 50);
}

export { esc };
