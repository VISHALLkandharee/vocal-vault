// Keeps one encrypted vault in step across devices.
import { authHash, codeOf, fresh, getVault, saveVault, signIn, signOut, signUp, status, SyncError, uidOf } from './cloud';
import { openWithKey, openWithPassword, seal } from './crypto';
import type { Bytes, Entry, OpenVault, Session, VaultBlob, VaultData } from './types';

/** Newest edit wins per entry; deletions are remembered as tombstones for 180 days. */
export function merge(a: VaultData, b: VaultData): VaultData {
  const deleted: Record<string, number> = { ...(b.deleted || {}) };
  for (const [id, t] of Object.entries(a.deleted || {})) deleted[id] = Math.max(t, deleted[id] || 0);
  const map = new Map<string, Entry>();
  for (const e of [...(b.entries || []), ...(a.entries || [])]) {
    const cur = map.get(e.id);
    if (!cur || (e.updated || 0) > (cur.updated || 0)) map.set(e.id, e);
    else if ((e.used || 0) > (cur.used || 0)) cur.used = e.used;
  }
  const entries = [...map.values()].filter((e) => !(deleted[e.id] && deleted[e.id]! >= (e.updated || 0)));
  const cutoff = Date.now() - 180 * 864e5;
  for (const id of Object.keys(deleted)) if (deleted[id]! < cutoff) delete deleted[id];
  const created = Math.min(a.created || Infinity, b.created || Infinity);
  return { ...b, ...a, entries, deleted, created: created === Infinity ? Date.now() : created };
}

const fingerprint = (d: VaultData) => JSON.stringify([(d.entries || []).map((e) => [e.id, e.updated || 0]).sort(), Object.keys(d.deleted || {}).sort()]);
export const same = (a: VaultData, b: VaultData) => fingerprint(a) === fingerprint(b);

/**
 * Folds another copy of this vault (what's on disk, or what just synced) into the one in memory, so saving never drops
 * a login added elsewhere. Keeps this window's own entry objects, because open forms point at them.
 */
export function foldIn(mine: VaultData, other: VaultData): VaultData {
  const own = new Map(mine.entries.map((e) => [e.id, e]));
  const out = merge(mine, other);
  out.entries = out.entries.map((e) => {
    const o = own.get(e.id);
    if (!o || (o.updated || 0) < (e.updated || 0)) return e;
    if (e.used) o.used = Math.max(o.used || 0, e.used);
    return o;
  });
  return out;
}

/** Merges a backup into the open vault. Logins that were deleted since come back: that's what restoring is for. */
export function addBackup(vault: VaultData, backup: VaultData): { added: number; updated: number } {
  let added = 0;
  let updated = 0;
  for (const e of backup.entries) {
    const mine = vault.entries.find((x) => x.id === e.id);
    if (!mine) {
      // Newer than any deletion of it, here or on another device. Otherwise the next save would delete it again.
      const back = Math.max(Date.now(), (vault.deleted?.[e.id] ?? 0) + 1);
      vault.entries.push({ ...e, updated: back });
      added++;
    } else if ((e.updated || 0) > (mine.updated || 0)) {
      Object.assign(mine, e);
      updated++;
    }
  }
  return { added, updated };
}

export interface SyncContext {
  session: Session;
  key: CryptoKey;
  salt: Bytes;
  iter: number;
  data: VaultData;
  saveLocal(blob: VaultBlob, data: VaultData): Promise<void>;
  saveSession(s: Session): unknown;
}
export interface SyncResult {
  changed?: boolean;
  pushed?: boolean;
  version?: number;
  /** The master password was changed on another device: `remoteBlob` needs the new one. */
  pwChanged?: boolean;
  remoteBlob?: VaultBlob;
  planRequired?: boolean;
}

// plan_required also comes back when the account was deleted (no profile row); tell the two apart.
async function goneCheck(sess: Session) {
  let s;
  try {
    s = await status(sess);
  } catch {
    return;
  }
  if (s === null) throw new SyncError('account_gone', 'This account no longer exists.');
}

/** One round: download, merge, upload if anything here is newer. */
export async function syncOnce(ctx: SyncContext, tries = 0): Promise<SyncResult> {
  const sess = await fresh(ctx.session);
  if (sess !== ctx.session) {
    ctx.session = sess;
    await ctx.saveSession(sess);
  }
  const sealed = (d: VaultData) => seal(ctx.key, ctx.salt, ctx.iter, d);
  const remote = await getVault(sess);
  if (!remote) {
    try {
      return { pushed: true, changed: false, version: await saveVault(sess, await sealed(ctx.data), 0) };
    } catch (e) {
      if (codeOf(e) === 'plan_required') {
        await goneCheck(sess);
        return { planRequired: true };
      }
      if (codeOf(e) === 'conflict' && tries < 3) return syncOnce(ctx, tries + 1);
      throw e;
    }
  }
  let theirs: VaultData;
  try {
    theirs = await openWithKey(remote.blob, ctx.key);
  } catch {
    return { pwChanged: true, remoteBlob: remote.blob };
  }
  const merged = merge(ctx.data, theirs);
  const changed = !same(merged, ctx.data);
  if (same(merged, theirs)) {
    if (changed) await ctx.saveLocal(remote.blob, merged);
    return { changed, pushed: false, version: remote.version };
  }
  const blob = await sealed(merged);
  try {
    const version = await saveVault(sess, blob, remote.version);
    await ctx.saveLocal(blob, merged);
    return { changed, pushed: true, version };
  } catch (e) {
    if (codeOf(e) === 'plan_required') {
      await goneCheck(sess);
      if (changed) await ctx.saveLocal(await sealed(merged), merged);
      return { planRequired: true, changed };
    }
    if (codeOf(e) === 'conflict' && tries < 3) {
      ctx.data = merged;
      return syncOnce(ctx, tries + 1);
    }
    throw e;
  }
}

/* ---------- link a device to an account ---------- */
export interface ConnectOptions {
  email: string;
  masterPw: string;
  create: boolean;
  /** What this device already has, or null on a fresh device. */
  local: OpenVault | null;
  /** The account id this device's vault belongs to, if it was linked before. */
  owner?: string | null;
}
export interface Connected extends OpenVault {
  session: Session;
  blob: VaultBlob;
  created: boolean;
}

/** Creates an account or signs in, then reconciles the account's vault with what's on this device. */
export async function connect({ email, masterPw, create, local, owner }: ConnectOptions): Promise<Connected> {
  const hash = await authHash(masterPw, email);
  let session: Session;
  let created = false;
  if (create) {
    try {
      session = await signUp(email, hash);
      created = true;
    } catch (e) {
      if (codeOf(e) !== 'exists') throw e;
      // The email is taken. Signing in only works if this vault's master password is that account's password too.
      try {
        session = await signIn(email, hash);
      } catch (e2) {
        if (codeOf(e2) === 'bad_login') throw new SyncError('exists_other_pw', 'This email already has an account with a different master password.');
        throw e2;
      }
    }
  } else session = await signIn(email, hash);
  // never merge a vault that belongs to one account into another account
  if (local && owner && !created && uidOf(session) !== owner) {
    await signOut(session);
    throw new SyncError('other_account', 'This device’s vault belongs to a different account.');
  }
  const remote = await getVault(session);
  if (!remote) {
    if (!local) throw new SyncError('no_vault', 'This account has no vault yet. Create one on the device where your passwords are.');
    const blob = await seal(local.key, local.salt, local.iter, local.data);
    try {
      await saveVault(session, blob, 0);
    } catch (e) {
      if (codeOf(e) !== 'plan_required') throw e;
    }
    return { session, ...local, blob, created };
  }
  // adopt the account's encryption (its salt) so every device shares one key; merge anything this device has
  const r = await openWithPassword(remote.blob, masterPw);
  const data = local ? merge(local.data, r.data) : r.data;
  const blob = same(data, r.data) ? remote.blob : await seal(r.key, r.salt, r.iter, data);
  if (blob !== remote.blob) {
    try {
      await saveVault(session, blob, remote.version);
    } catch (e) {
      if (!['plan_required', 'conflict'].includes(codeOf(e) ?? '')) throw e;
    }
  }
  return { ...r, session, data, blob, created };
}

/**
 * Changes the master password on the account: cloud vault first, then the sign-in password.
 * If the second step fails, the cloud vault is put back. Returns the merged vault.
 */
export async function changeAccountPassword(
  sess: Session,
  current: OpenVault,
  next: { key: CryptoKey; salt: Bytes; iter: number; password: string },
  setPassword: (sess: Session, hash: string) => Promise<unknown>,
): Promise<VaultData> {
  const remote = await getVault(sess);
  let data = current.data;
  let expected = 0;
  if (remote) {
    data = merge(current.data, await openWithKey(remote.blob, current.key));
    expected = remote.version;
  }
  const version = await saveVault(sess, await seal(next.key, next.salt, next.iter, data), expected);
  try {
    await setPassword(sess, await authHash(next.password, sess.email));
  } catch (e) {
    if (remote) await saveVault(sess, remote.blob, version).catch(() => {});
    throw e;
  }
  return data;
}
