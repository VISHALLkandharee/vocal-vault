// Vocal Vault sync: zero-knowledge accounts + encrypted vault sync over Supabase.
// The server only ever receives (1) an auth hash derived from the master password and
// (2) the AES-GCM encrypted vault. It never sees the master password or any password inside.
// Requires core.js (VV). Works in extension pages, the service worker and the web app.
'use strict';
const VVSync = (() => {
  const API = 'https://qffxuparxtkswyylitmo.supabase.co';
  const SITE = 'https://vocalvault.vishallkumar.com'; // change when the custom domain is live
  const KEY = 'sb_publishable_hqwtBVT7l6AKUwmctTGYBQ_1tMsarXp'; // public by design; access is enforced by row-level security
  const te = new TextEncoder();
  const AUTH_ITER = 600000;

  class SyncError extends Error { constructor(code, msg, status) { super(msg || code); this.code = code; this.status = status; } }

  /* ---------- auth hash (what the server sees instead of the master password) ---------- */
  async function authHash(masterPw, email) {
    const base = await crypto.subtle.importKey('raw', te.encode(masterPw), 'PBKDF2', false, ['deriveBits']);
    const salt = te.encode('vocal-vault-auth|' + normEmail(email));
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: AUTH_ITER, hash: 'SHA-256' }, base, 256);
    return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const normEmail = e => String(e || '').trim().toLowerCase();

  /* ---------- HTTP ---------- */
  async function req(path, { method = 'GET', body, token } = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: { apikey: KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch { throw new SyncError('offline', 'No internet connection'); }
    const text = await res.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { }
    if (!res.ok) {
      const m = (data && (data.message || data.msg || data.error_description || data.error)) || ('HTTP ' + res.status);
      const code = data && (data.error_code === 'user_not_found' ? 'account_gone' : data.error === 'recovery_failed' ? 'recovery_failed' : data.message === 'conflict' ? 'conflict' : data.message === 'plan_required' ? 'plan_required' : data.message === 'subscription_active' ? 'subscription_active'
        : data.error_code === 'invalid_credentials' || data.error === 'invalid_grant' ? 'bad_login'
        : data.error_code === 'user_already_exists' ? 'exists'
        : data.error_code === 'email_not_confirmed' ? 'unconfirmed'
        : data.error_code === 'over_request_rate_limit' || res.status === 429 ? 'rate_limited'
        : res.status === 401 ? 'expired'
        : typeof data.error === 'string' && /^[a-z_]+$/.test(data.error) ? data.error : 'server');
      throw new SyncError(code || 'server', m, res.status);
    }
    return data;
  }
  const toSession = (email, d) => ({ email: normEmail(email), access: d.access_token, refresh: d.refresh_token, exp: Date.now() + (d.expires_in || 3600) * 1000 });

  async function signUp(email, hash) {
    const d = await req('/auth/v1/signup', { method: 'POST', body: { email: normEmail(email), password: hash } });
    if (d && d.access_token) return toSession(email, d);
    if (d && d.user && Array.isArray(d.user.identities) && !d.user.identities.length) throw new SyncError('exists', 'An account with this email already exists');
    throw new SyncError('unconfirmed', 'Check your email to confirm your account, then sign in');
  }
  async function signIn(email, hash) { return toSession(email, await req('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: normEmail(email), password: hash } })); }
  async function fresh(sess) {
    if (sess.exp - Date.now() > 90000) return sess;
    try { return toSession(sess.email, await req('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: sess.refresh } })); }
    catch (e) { if (e.code === 'offline') throw e; throw new SyncError('signed_out', 'Your sync session ended. Sign in again.'); }
  }
  async function signOut(sess) { try { await req('/auth/v1/logout', { method: 'POST', token: sess.access }); } catch { } }
  const setPassword = (sess, hash) => req('/auth/v1/user', { method: 'PUT', token: sess.access, body: { password: hash } });
  async function getVault(sess) { const r = await req('/rest/v1/vaults?select=blob,version,updated_at', { token: sess.access }); return r && r[0] || null; }
  const saveVault = (sess, blob, expected) => req('/rest/v1/rpc/save_vault', { method: 'POST', token: sess.access, body: { p_blob: blob, p_expected: expected } });
  const status = sess => req('/rest/v1/rpc/account_status', { method: 'POST', token: sess.access, body: {} });
  // Account deletion (server side).
  // Deletion has a 7-day grace period: schedule marks the account and stops plan renewal; cancel undoes both.
  const scheduleDelete = sess => req('/functions/v1/delete-account', { method: 'POST', token: sess.access, body: { action: 'schedule' } });
  const cancelDelete = sess => req('/functions/v1/delete-account', { method: 'POST', token: sess.access, body: { action: 'cancel' } });
  const deleteAccount = scheduleDelete;
  // Recovery code: the server keeps only wrapped keys and a verifier; it can't open the vault.
  const setRecovery = (sess, r) => req('/rest/v1/rpc/set_recovery', { method: 'POST', token: sess.access, body: { p_salt: r.salt, p_wk: r.wk, p_wr: r.wr, p_verifier: r.ver } });
  const getRecovery = sess => req('/rest/v1/rpc/get_recovery', { method: 'POST', token: sess.access, body: {} });
  const recoverBegin = (email, proof) => req('/functions/v1/recover', { method: 'POST', body: { action: 'begin', email: normEmail(email), proof } });
  const recoverFinish = p => req('/functions/v1/recover', { method: 'POST', body: { action: 'finish', ...p, email: normEmail(p.email) } });

  /* ---------- merge: newest edit wins per entry; deletions are remembered as tombstones ---------- */
  function merge(a, b) {
    const deleted = { ...(b.deleted || {}) };
    for (const [id, t] of Object.entries(a.deleted || {})) deleted[id] = Math.max(t, deleted[id] || 0);
    const map = new Map();
    for (const e of [...(b.entries || []), ...(a.entries || [])]) {
      const cur = map.get(e.id);
      if (!cur || (e.updated || 0) > (cur.updated || 0)) map.set(e.id, e);
      else if (cur && (e.used || 0) > (cur.used || 0)) cur.used = e.used;
    }
    const entries = [...map.values()].filter(e => !(deleted[e.id] && deleted[e.id] >= (e.updated || 0)));
    const cutoff = Date.now() - 180 * 864e5; // forget tombstones after 6 months
    for (const id of Object.keys(deleted)) if (deleted[id] < cutoff) delete deleted[id];
    return { ...b, ...a, entries, deleted, created: Math.min(a.created || Infinity, b.created || Infinity) === Infinity ? Date.now() : Math.min(a.created || Infinity, b.created || Infinity) };
  }
  const fingerprint = d => JSON.stringify([(d.entries || []).map(e => [e.id, e.updated || 0]).sort(), Object.keys(d.deleted || {}).sort()]);
  const same = (a, b) => fingerprint(a) === fingerprint(b);

  /* ---------- one sync round ----------
     ctx: { session, key, salt, iter, data, saveLocal(blob, data), saveSession(sess) }
     returns { changed, pushed, version } or { pwChanged, remoteBlob } or { planRequired } */
  // plan_required also comes back when the account was deleted (no profile row); tell the two apart.
  async function goneCheck(sess) { let s; try { s = await status(sess); } catch { return; } if (s === null) throw new SyncError('account_gone', 'This account no longer exists.'); }

  async function syncOnce(ctx, tries = 0) {
    let sess = await fresh(ctx.session); if (sess !== ctx.session) { ctx.session = sess; await ctx.saveSession(sess); }
    const remote = await getVault(sess);
    if (!remote) {
      const blob = await VV.seal(ctx.key, ctx.salt, ctx.iter, ctx.data);
      try { const v = await saveVault(sess, blob, 0); return { pushed: true, changed: false, version: v }; }
      catch (e) { if (e.code === 'plan_required') { await goneCheck(sess); return { planRequired: true }; } if (e.code === 'conflict' && tries < 3) return syncOnce(ctx, tries + 1); throw e; }
    }
    let rdata; try { rdata = await VV.openWithKey(remote.blob, ctx.key); } catch { return { pwChanged: true, remoteBlob: remote.blob }; }
    const merged = merge(ctx.data, rdata);
    const changed = !same(merged, ctx.data);
    if (same(merged, rdata)) { if (changed) await ctx.saveLocal(remote.blob, merged); return { changed, pushed: false, version: remote.version }; }
    const blob = await VV.seal(ctx.key, ctx.salt, ctx.iter, merged);
    try {
      const v = await saveVault(sess, blob, remote.version);
      await ctx.saveLocal(blob, merged);
      return { changed, pushed: true, version: v };
    } catch (e) {
      if (e.code === 'plan_required') { await goneCheck(sess); if (changed) await ctx.saveLocal(await VV.seal(ctx.key, ctx.salt, ctx.iter, merged), merged); return { planRequired: true, changed }; }
      if (e.code === 'conflict' && tries < 3) { ctx.data = merged; return syncOnce(ctx, tries + 1); }
      throw e;
    }
  }

  /* ---------- connect a device: create account or sign in, then reconcile with what's already here ----------
     local: { key, salt, iter, data } or null (fresh device). Returns { session, key, salt, iter, data, blob, created } */
  async function connect({ email, masterPw, create, local, owner }) {
    const hash = await authHash(masterPw, email);
    let session, created = false;
    if (create) {
      try { session = await signUp(email, hash); created = true; }
      catch (e) {
        if (e.code !== 'exists') throw e;
        // The email is taken. Signing in only works if this vault's master password is that account's password too.
        try { session = await signIn(email, hash); }
        catch (e2) { if (e2.code === 'bad_login') throw new SyncError('exists_other_pw', 'This email already has an account with a different master password.'); throw e2; }
      }
    } else session = await signIn(email, hash);
    // never merge a vault that belongs to one account into another account
    if (local && owner && !created && uidOf(session) !== owner) { await signOut(session); throw new SyncError('other_account', 'This device’s vault belongs to a different account.'); }
    const remote = await getVault(session);
    if (!remote) {
      if (!local) throw new SyncError('no_vault', 'This account has no vault yet. Create one on the device where your passwords are.');
      const blob = await VV.seal(local.key, local.salt, local.iter, local.data);
      try { await saveVault(session, blob, 0); } catch (e) { if (e.code !== 'plan_required') throw e; }
      return { session, ...local, blob, created };
    }
    // adopt the account's encryption (its salt) so every device shares one key; merge anything this device has
    const r = await VV.openWithPassword(remote.blob, masterPw);
    const data = local ? merge(local.data, r.data) : r.data;
    const blob = same(data, r.data) ? remote.blob : await VV.seal(r.key, r.salt, r.iter, data);
    if (blob !== remote.blob) { try { await saveVault(session, blob, remote.version); } catch (e) { if (!['plan_required', 'conflict'].includes(e.code)) throw e; } }
    return { session, key: r.key, salt: r.salt, iter: r.iter, data, blob, created };
  }

  /* ---------- billing ---------- */
  function uidOf(sess) {
    try { let p = sess.access.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); while (p.length % 4) p += '='; return JSON.parse(atob(p)).sub || null; } catch { return null; }
  }
  const upgradeUrl = (sess, plan = 'yearly', base = SITE) => `${base}/upgrade.html#uid=${encodeURIComponent(uidOf(sess) || '')}&email=${encodeURIComponent(sess.email)}&plan=${plan}`;
  async function portalUrl(sess) { const r = await req('/functions/v1/billing-portal', { method: 'POST', token: sess.access, body: {} }); return r.url; }

  function describePlan(s) {
    if (!s) return { label: 'Unknown', active: false, upgrade: false, manage: false };
    const extra = { upgrade: !(s.plan === 'pro' && s.sync), manage: !!s.has_subscription };
    const days = t => Math.max(0, Math.ceil((new Date(t) - Date.now()) / 864e5));
    if (s.plan === 'pro' && s.sync) return { label: s.subscription_status === 'past_due' ? 'Pro · payment problem, please update your card' : 'Pro', active: true, ...extra };
    if (s.plan === 'trial' && s.sync) return { label: `Free trial · ${days(s.trial_ends_at)} day${days(s.trial_ends_at) === 1 ? '' : 's'} left`, active: true, ...extra };
    return { label: s.has_subscription ? 'Sync paused — subscription ended' : 'Sync paused — trial ended', active: false, ...extra };
  }

  return { API, SITE, uidOf, upgradeUrl, portalUrl, SyncError, authHash, signOut, setPassword, status, deleteAccount, scheduleDelete, cancelDelete, setRecovery, getRecovery, recoverBegin, recoverFinish, getVault, saveVault, merge, same, syncOnce, connect, describePlan, fresh };
})();
if (typeof module !== 'undefined') module.exports = VVSync;
