// Wording and formatting shared by the web app and the extension.
import { codeOf } from './cloud';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes text for use inside HTML. */
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]!);

/** A stable colour number (0-9) for an account's avatar. */
export function colorIndex(s: string): number {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 10;
}
export const initial = (service: string) => (service || '?').trim().charAt(0).toUpperCase();

export function ago(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString();
}

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
export const today = () => new Date().toISOString().slice(0, 10);
export const splitList = (s: string) => [...new Set(s.split(',').map((x) => x.trim()).filter(Boolean))]; // prettier-ignore

const ERRORS: Record<string, string> = {
  bad_login: 'Wrong email or master password.',
  offline: 'No internet connection.',
  server: 'Our server had a problem. Try again in a minute.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  password: 'That master password doesn’t open this account’s vault.',
  exists: 'An account with this email already exists — use Sign in.',
  exists_other_pw: 'This email already has an account with a different master password. Sign in with that account instead, or use another email.',
  other_account: 'This device’s vault belongs to a different account. Sign in with that account, or erase this vault first (Settings → Erase vault).',
  account_gone: 'That account no longer exists.',
  expired: 'Your session ended. Sign out and sign in again.',
  signed_out: 'Your sign-in ended. Sign in again to sync.',
  subscription_active: 'Cancel your subscription first (Manage subscription), then delete your account.',
  billing_permission: 'Couldn’t end your subscription, so nothing was deleted. Try again later or email vk@vishallkumar.com.',
  paddle_error: 'Couldn’t reach billing. Nothing was changed. Try again in a minute.',
  billing_not_configured: 'Billing isn’t available right now. Try again later.',
  no_subscription: 'No subscription found yet. It can take a minute after paying.',
};

/** Plain wording for any error from the vault or the account server. */
export function errMsg(e: unknown): string {
  const message = (e as { message?: string; msg?: string } | null)?.message ?? (e as { msg?: string } | null)?.msg;
  return ERRORS[codeOf(e) ?? ''] || ERRORS[(e as { error?: string } | null)?.error ?? ''] || ERRORS[message ?? ''] || message || 'Something went wrong.';
}
