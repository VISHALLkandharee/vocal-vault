// Vocal Vault accounts over Supabase. The server only ever receives (1) an auth hash derived from the master
// password and (2) the encrypted vault. It never sees the master password or any password inside.
import { API, API_KEY, SITE } from './config';
import { hex, utf8 } from './encoding';
import type { AccountStatus, ServerRecovery, Session, VaultBlob, Wrapped } from './types';

const AUTH_ITER = 600_000;

export class SyncError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly status?: number,
  ) {
    super(message || code);
    this.name = 'SyncError';
  }
}
/** The error code of anything thrown here, or undefined. */
export const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

export const normEmail = (e: string) => String(e || '').trim().toLowerCase(); // prettier-ignore

/** What the server sees instead of the master password. */
export async function authHash(masterPw: string, email: string): Promise<string> {
  const base = await crypto.subtle.importKey('raw', utf8.encode(masterPw), 'PBKDF2', false, ['deriveBits']);
  const salt = utf8.encode('vocal-vault-auth|' + normEmail(email));
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: AUTH_ITER, hash: 'SHA-256' }, base, 256)));
}

/* ---------- HTTP ---------- */
interface ErrorBody {
  message?: string;
  msg?: string;
  error?: string;
  error_code?: string;
  error_description?: string;
}

function errorCode(d: ErrorBody | null, status: number): string {
  if (!d) return 'server';
  if (d.error_code === 'user_not_found') return 'account_gone';
  if (d.message === 'conflict' || d.message === 'plan_required' || d.message === 'subscription_active') return d.message;
  if (d.error_code === 'invalid_credentials' || d.error === 'invalid_grant') return 'bad_login';
  if (d.error_code === 'user_already_exists') return 'exists';
  if (d.error_code === 'email_not_confirmed') return 'unconfirmed';
  if (d.error_code === 'over_request_rate_limit' || status === 429) return 'rate_limited';
  if (d.error === 'recovery_failed' || d.error === 'email_code_failed') return d.error;
  if (status === 401) return 'expired';
  return typeof d.error === 'string' && /^[a-z_]+$/.test(d.error) ? d.error : 'server';
}

async function req<T>(path: string, { method = 'GET', body, token }: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API + path, {
      method,
      headers: { apikey: API_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new SyncError('offline', 'No internet connection');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: handled as null */
  }
  if (!res.ok) {
    const d = data as ErrorBody | null;
    throw new SyncError(errorCode(d, res.status), d?.message || d?.msg || d?.error_description || d?.error || 'HTTP ' + res.status, res.status);
  }
  return data as T;
}
const post = <T>(path: string, body: unknown, token?: string) => req<T>(path, { method: 'POST', body, token });
const rpc = <T>(name: string, sess: Session, body: unknown = {}) => post<T>('/rest/v1/rpc/' + name, body, sess.access);

/* ---------- sign-in ---------- */
interface TokenBody {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { identities?: unknown[] };
}
const toSession = (email: string, d: TokenBody): Session => ({
  email: normEmail(email),
  access: d.access_token!,
  refresh: d.refresh_token!,
  exp: Date.now() + (d.expires_in || 3600) * 1000,
});

export async function signUp(email: string, hash: string): Promise<Session> {
  const d = await post<TokenBody | null>('/auth/v1/signup', { email: normEmail(email), password: hash });
  if (d?.access_token) return toSession(email, d);
  if (Array.isArray(d?.user?.identities) && !d.user.identities.length) throw new SyncError('exists', 'An account with this email already exists');
  throw new SyncError('unconfirmed', 'Check your email to confirm your account, then sign in');
}

export const signIn = async (email: string, hash: string): Promise<Session> =>
  toSession(email, await post('/auth/v1/token?grant_type=password', { email: normEmail(email), password: hash }));

/** The same session, or a renewed one when it's about to run out. */
export async function fresh(sess: Session): Promise<Session> {
  if (sess.exp - Date.now() > 90_000) return sess;
  try {
    return toSession(sess.email, await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: sess.refresh }));
  } catch (e) {
    // Only a clear "no" from the server ends the session. An outage or a rate limit must not sign anyone out.
    const status = e instanceof SyncError ? e.status : undefined;
    if (status === undefined || status >= 500 || status === 429 || status === 408) throw e;
    throw new SyncError('signed_out', 'Your sync session ended. Sign in again.');
  }
}

export async function signOut(sess: Session): Promise<void> {
  try {
    await req('/auth/v1/logout', { method: 'POST', token: sess.access });
  } catch {
    /* signing out locally is what matters */
  }
}

export const setPassword = (sess: Session, hash: string) => req('/auth/v1/user', { method: 'PUT', token: sess.access, body: { password: hash } });

/** The account id inside a session token. */
export function uidOf(sess: Session): string | null {
  try {
    let p = sess.access.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    while (p.length % 4) p += '=';
    return JSON.parse(atob(p)).sub || null;
  } catch {
    return null;
  }
}

/* ---------- vault ---------- */
export interface RemoteVault {
  blob: VaultBlob;
  version: number;
  updated_at: string;
}
export const getVault = async (sess: Session): Promise<RemoteVault | null> =>
  (await req<RemoteVault[] | null>('/rest/v1/vaults?select=blob,version,updated_at', { token: sess.access }))?.[0] ?? null;
/** Saves only if nobody else saved since `expected` (0 = first upload). Otherwise throws 'conflict'. */
export const saveVault = (sess: Session, blob: VaultBlob, expected: number) => rpc<number>('save_vault', sess, { p_blob: blob, p_expected: expected });

/** null means the account no longer exists. */
export const status = (sess: Session) => rpc<AccountStatus | null>('account_status', sess);

/* ---------- account deletion: 7-day grace period; `schedule` also stops plan renewal, `cancel` undoes both ---------- */
export const scheduleDelete = (sess: Session) =>
  post<{ delete_after: string; renewal_stopped: boolean | null }>('/functions/v1/delete-account', { action: 'schedule' }, sess.access);
export const cancelDelete = (sess: Session) => post<{ renewal: boolean | null }>('/functions/v1/delete-account', { action: 'cancel' }, sess.access);

/* ---------- recovery code ---------- */
export const setRecovery = (sess: Session, r: ServerRecovery) => rpc<void>('set_recovery', sess, { p_salt: r.salt, p_wk: r.wk, p_wr: r.wr, p_verifier: r.ver });
export const getRecovery = (sess: Session) => rpc<(ServerRecovery & { at: string }) | null>('get_recovery', sess);
export const recoverBegin = (email: string, proof: string) =>
  post<{ salt: string; wk: Wrapped; blob: VaultBlob | null; version: number; email_sent?: boolean }>('/functions/v1/recover', {
    action: 'begin',
    email: normEmail(email),
    proof,
  });
/** email_token: the one-time code that recoverBegin emailed to the account. */
export const recoverFinish = (p: {
  email: string;
  proof: string;
  email_token: string;
  auth_hash: string;
  blob: VaultBlob;
  expected: number;
  rec: ServerRecovery;
}) => post<{ ok: true; version: number }>('/functions/v1/recover', { ...p, action: 'finish', email: normEmail(p.email) });

/* ---------- billing ---------- */
export const upgradeUrl = (sess: Session, plan: 'yearly' | 'monthly' = 'yearly', base = SITE) =>
  `${base}/upgrade.html#uid=${encodeURIComponent(uidOf(sess) || '')}&email=${encodeURIComponent(sess.email)}&plan=${plan}`;
export const portalUrl = async (sess: Session) => (await post<{ url: string }>('/functions/v1/billing-portal', {}, sess.access)).url;

/** "Jan 19", with the year when it isn't this one. */
const shortDay = (d: Date) =>
  d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

export function describePlan(s: AccountStatus | null) {
  if (!s) return { label: 'Unknown', active: false, upgrade: false, manage: false };
  const extra = { upgrade: !(s.plan === 'pro' && s.sync), manage: !!s.has_subscription };
  if (s.plan === 'pro' && s.sync) {
    const ends = s.plan_ends_at ? `Pro, ends ${shortDay(new Date(s.plan_ends_at))}` : 'Pro';
    return { label: s.subscription_status === 'past_due' ? 'Pro · payment problem, please update your card' : ends, active: true, ...extra };
  }
  if (s.plan === 'trial' && s.sync) {
    const days = Math.max(0, Math.ceil((Date.parse(s.trial_ends_at) - Date.now()) / 864e5));
    return { label: `Free trial · ${days} day${days === 1 ? '' : 's'} left`, active: true, ...extra };
  }
  return { label: s.has_subscription ? 'Sync paused — subscription ended' : 'Sync paused — trial ended', active: false, ...extra };
}
