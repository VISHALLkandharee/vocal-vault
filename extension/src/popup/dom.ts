import type { ElementIds } from '../popup-elements';

export const $ = <K extends keyof ElementIds>(id: K): ElementIds[K] => document.getElementById(id) as unknown as ElementIds[K];
export const text = (id: keyof ElementIds, value: string) => ($(id).textContent = value);

/** Opened as a full tab (setup, microphone, import) instead of the small popup. */
export const isTab = new URLSearchParams(location.search).has('tab');
export const openTab = (hash: string) => {
  chrome.tabs.create({ url: 'popup.html?tab=1#' + hash });
  window.close();
};
export const clearHash = () => history.replaceState(null, '', location.pathname + location.search);

const VIEWS = ['vSetup', 'vUnlock', 'vMic', 'vMain', 'vConfirm', 'vEdit', 'vSettings'] as const;
export type View = (typeof VIEWS)[number];
export const currentView = () => VIEWS.find((v) => !$(v).hidden);
export function view(id: View) {
  for (const v of VIEWS) $(v).hidden = v !== id;
  if (id !== 'vMain' && id !== 'vEdit') {
    const first = document.querySelector<HTMLInputElement>(`#${id} input:not([type=checkbox]):not([type=file])`);
    if (first) focusSoon(first);
  }
  scrollTo(0, 0);
}

/** The small listening pill, instead of the full popup. */
export const setMini = (on: boolean) => document.body.classList.toggle('mini', on);
export const isMini = () => document.body.classList.contains('mini');

export function setStatus(status: string, heard?: string) {
  text('status', status);
  text('mStatus', status);
  if (heard !== undefined) setHeard(heard);
}
export function setHeard(heard: string) {
  text('heard', heard);
  text('mHeard', heard);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string, ms = 2400) {
  text('toast', message);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), ms);
}

export function onSubmit(id: 'fKept' | 'fSetup' | 'fSetupIn' | 'fUnlock' | 'fCmd' | 'fEntry' | 'fChange', fn: () => unknown) {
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

/** Focuses a field once it's on screen, unless the person has already moved to another one. */
export function focusSoon(el: HTMLElement) {
  const before = document.activeElement;
  setTimeout(() => {
    if (document.activeElement === before || document.activeElement === document.body) el.focus();
  }, 50);
}
