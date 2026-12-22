// Messages between the extension's parts. The names and shapes stay the same as in 0.5: a page that was open
// during an update still runs the old capture script.
import type { SyncResult } from '@core';

export type SyncReply = SyncResult & { off?: true; locked?: true; error?: string; msg?: string };
export interface CaptureInfo {
  ok: boolean;
  locked?: boolean;
  mode?: 'save' | 'update';
  base?: string;
  username?: string;
  service?: string;
  suggestedKey?: string;
}
export interface CaptureSaved {
  ok: boolean;
  locked?: boolean;
  error?: string;
  keyName?: string;
  updated?: boolean;
}
interface Replies {
  speak: { ok: true };
  'clip-copied': { ok: true };
  sync: SyncReply;
  'cap-submit': { ok: boolean };
  'cap-check': { show: boolean };
  'cap-info': CaptureInfo;
  'cap-save': CaptureSaved;
  'cap-dismiss': { ok: boolean };
  'cap-fit': { ok: boolean };
}
export type Message =
  | { type: 'speak'; text: string; wait?: boolean }
  | { type: 'clip-copied' }
  | { type: 'sync' }
  | { type: 'cap-submit'; username: string; password: string }
  | { type: 'cap-check' }
  | { type: 'cap-info' }
  | { type: 'cap-save'; voiceKey: string }
  | { type: 'cap-dismiss'; never?: boolean }
  | { type: 'cap-fit'; h: number };

/** Sends a message to the background worker. */
export const send = <M extends Message>(m: M): Promise<Replies[M['type']] | undefined> => chrome.runtime.sendMessage(m);
