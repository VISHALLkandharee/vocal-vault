import { toast } from './dom';

let timer: ReturnType<typeof setTimeout> | undefined;
let overdue = false;

/** Browsers refuse this while another window or tab is in front: then it happens as soon as you come back. */
const clear = () =>
  navigator.clipboard.writeText('').then(
    () => (overdue = false),
    () => (overdue = true),
  );
addEventListener('focus', () => {
  if (overdue) clear();
});

/** Copies a secret and clears the clipboard after 30 seconds, or when you return to this page after that. */
export async function copy(value: string, label = 'Copied'): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    toast('Copy blocked by the browser — tap Copy');
    return false;
  }
  clearTimeout(timer);
  overdue = false;
  timer = setTimeout(clear, 30_000);
  toast(label + ' — clears in 30s');
  return true;
}
