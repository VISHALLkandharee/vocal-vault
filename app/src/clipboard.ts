import { toast } from './dom';

let timer: ReturnType<typeof setTimeout> | undefined;

/** Copies a secret and clears the clipboard after 30 seconds. */
export async function copy(value: string, label = 'Copied'): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    toast('Copy blocked by the browser — tap Copy');
    return false;
  }
  clearTimeout(timer);
  timer = setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), 30_000);
  toast(label + ' — clears in 30s');
  return true;
}
