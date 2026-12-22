import { beforeEach, describe, expect, it } from 'vitest';
import {
  changeAccountPassword, cloud, connect, createRecoveryFor, b64, deriveKey, errMsg, foldIn, merge, newSalt, openWithPassword, parseRecoveryCode,
  recoveryKeys, rewrapRecovery, same, syncOnce, unwrapVaultKey, openWithKey, exportKey, type Connected, type OpenVault, type SyncContext,
} from '@core'; // prettier-ignore
import { entry, sample } from '../support/data';
import { createBackend, type Backend } from '../support/supabase';

const PW = 'correct horse battery';
const EMAIL = 'me@example.com';
let be: Backend;
beforeEach(async () => {
  be = await createBackend();
});
const local = async (data = sample(), pw = PW): Promise<OpenVault> => {
  const salt = newSalt();
  return { key: await deriveKey(pw, salt, 1000), salt, iter: 1000, data };
};
const signUp = async (data = sample()) => connect({ email: EMAIL, masterPw: PW, create: true, local: await local(data) });
const signIn = (over = {}) => connect({ email: EMAIL, masterPw: PW, create: false, local: null, ...over });
function device(c: Connected): SyncContext {
  const ctx: SyncContext = { ...c, saveLocal: async (_b, d) => void (ctx.data = d), saveSession: (s) => (ctx.session = s) };
  return ctx;
}
const names = (d: { entries: { service: string }[] }) => d.entries.map((e) => e.service).sort();

describe('merge', () => {
  it('keeps the newest edit of each account, whichever side it’s on', () => {
    const a = { entries: [entry({ service: 'X', password: 'new', updated: 20 }), entry({ service: 'Y', password: 'old', updated: 10 })] };
    const b = { entries: [entry({ service: 'X', password: 'old', updated: 10 }), entry({ service: 'Y', password: 'new', updated: 20 })] };
    for (const m of [merge(a, b), merge(b, a)]) expect(m.entries.map((e) => e.password)).toEqual(['new', 'new']);
  });
  it('carries deletions over, but an edit made after the deletion wins', () => {
    const now = Date.now();
    const has = { entries: [entry({ service: 'X', updated: now - 100 })] };
    expect(merge(has, { entries: [], deleted: { x: now } }).entries).toHaveLength(0);
    expect(merge({ entries: [entry({ service: 'X', updated: now + 5 })] }, { entries: [], deleted: { x: now } }).entries).toHaveLength(1);
  });
  it('keeps this window’s own entry objects when folding, unless the other copy is newer', () => {
    const mine = { entries: [entry({ service: 'X', updated: 10 }), entry({ service: 'Y', updated: 10 })] };
    const out = foldIn(mine, { entries: [entry({ service: 'X', updated: 10 }), entry({ service: 'Y', updated: 20 }), entry({ service: 'Z' })] });
    expect(out.entries.find((e) => e.id === 'x')).toBe(mine.entries[0]);
    expect(out.entries.find((e) => e.id === 'y')).not.toBe(mine.entries[1]);
    expect(names(out)).toEqual(['X', 'Y', 'Z']);
  });
});

describe('accounts and sync', () => {
  it('brings a vault to a second device, then edits both ways', async () => {
    const a = device(await signUp());
    const b = device(await signIn());
    expect(names(b.data)).toEqual(names(sample()));
    a.data.entries.push(entry({ service: 'From A', updated: Date.now() }));
    b.data.entries.push(entry({ service: 'From B', updated: Date.now() }));
    b.data = { ...b.data, entries: b.data.entries.filter((e) => e.id !== 'netflix'), deleted: { netflix: Date.now() } };
    await syncOnce(a);
    await syncOnce(b);
    await syncOnce(a);
    expect(same(a.data, b.data)).toBe(true);
    expect(names(a.data)).toEqual(['From A', 'From B', 'Gmail', 'Gmail Personal', 'Instagram', 'Meezan Bank']);
  });
  it('merges again when another device saves in the middle of a round', async () => {
    const a = device(await signUp());
    const b = device(await signIn());
    a.data.entries.push(entry({ service: 'From A', updated: Date.now() }));
    b.data.entries.push(entry({ service: 'From B', updated: Date.now() }));
    let raced = false;
    be.hooks.before = async (path) => {
      if (raced || !path.endsWith('save_vault')) return;
      raced = true;
      await syncOnce(b);
    };
    await syncOnce(a);
    expect(names((await openWithPassword((await cloud.getVault(a.session))!.blob, PW)).data)).toEqual(expect.arrayContaining(['From A', 'From B']));
  });
  it('sends the server neither the master password nor anything readable', async () => {
    const seen: string[] = [];
    be.hooks.before = (path, body) => void seen.push(path + JSON.stringify(body));
    const c = await signUp();
    await syncOnce(device(c));
    const all = seen.join('\n');
    for (const secret of [PW, await exportKey(c.key), 'Instagram', 'pw-']) expect(all).not.toContain(secret);
  });
  it('never merges one person’s vault into another account', async () => {
    const mine = await signUp();
    await connect({ email: 'other@example.com', masterPw: PW, create: true, local: await local({ entries: [] }) });
    await expect(signIn({ email: 'other@example.com', local: mine, owner: cloud.uidOf(mine.session) })).rejects.toMatchObject({ code: 'other_account' });
  });
  it('explains a taken email', async () => {
    await signUp();
    await expect(connect({ email: EMAIL, masterPw: 'another password 9', create: true, local: await local() })).rejects.toMatchObject({
      code: 'exists_other_pw',
    });
  });
  it('tells “trial ended” from “account deleted”', async () => {
    const c = device(await signUp());
    c.data.entries.push(entry({ service: 'New', updated: Date.now() }));
    await be.db.query("update public.profiles set trial_ends_at = now() - interval '1 day'");
    expect(await syncOnce(c)).toMatchObject({ planRequired: true });
    await be.db.query('delete from auth.users');
    await expect(syncOnce(c)).rejects.toMatchObject({ code: 'account_gone' });
  });
});

describe('staying signed in', () => {
  const expired = async () => ({ ...(await signUp()).session, exp: 0 });
  it('renews the session', async () => {
    const s = await expired();
    expect((await cloud.fresh(s)).exp).toBeGreaterThan(Date.now());
  });
  it.each([500, 503, 429])('stays signed in when the server answers %i', async (status) => {
    const s = await expired();
    be.hooks.before = () => new Response('{}', { status });
    const e = await cloud.fresh(s).catch((x) => x);
    expect(e.code).not.toBe('signed_out');
    expect(errMsg(e)).toMatch(/try again/i);
  });
  it('signs out when the server rejects the session', async () => {
    const s = await expired();
    await be.db.query('delete from auth.refresh_tokens');
    await expect(cloud.fresh(s)).rejects.toMatchObject({ code: 'signed_out' });
  });
});

describe('changing the master password', () => {
  const next = async (password: string) => {
    const salt = newSalt();
    return { key: await deriveKey(password, salt, 1000), salt, iter: 1000, password };
  };
  it('moves the account to the new password; other devices notice', async () => {
    const a = await signUp();
    const b = device(await signIn());
    await changeAccountPassword(a.session, a, await next('a brand new phrase 7'), cloud.setPassword);
    expect(await syncOnce(b)).toMatchObject({ pwChanged: true });
    await expect(signIn()).rejects.toMatchObject({ code: 'bad_login' });
    expect(names((await signIn({ masterPw: 'a brand new phrase 7' })).data)).toEqual(names(sample()));
  });
  it('puts the old vault back if the sign-in password can’t be changed', async () => {
    const a = await signUp();
    await expect(changeAccountPassword(a.session, a, await next('a brand new phrase 7'), () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(names((await signIn()).data)).toEqual(names(sample()));
  });
});

describe('recovery code', () => {
  it('opens the vault, also after the master password changed', async () => {
    const v = await local();
    const { code, rec } = await createRecoveryFor(v.key, b64(v.salt));
    expect(code).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
    const next = await local(v.data, 'another password 9');
    const moved = await rewrapRecovery(rec, v.key, next.key, b64(next.salt));
    const keys = await recoveryKeys(parseRecoveryCode(' ' + code.toLowerCase().replaceAll('-', ' '))!);
    expect(keys.ver).toBe(moved.ver);
    expect(await exportKey(await unwrapVaultKey(keys.wrapRaw, moved.wk))).toBe(await exportKey(next.key));
  });
  it('doesn’t open with another code', async () => {
    const v = await local();
    const { rec } = await createRecoveryFor(v.key, b64(v.salt));
    const other = await createRecoveryFor(v.key, b64(v.salt));
    const keys = await recoveryKeys(parseRecoveryCode(other.code)!);
    await expect(unwrapVaultKey(keys.wrapRaw, rec.wk)).rejects.toThrow();
  });
  it('recovers an account through the server: old password, old code and old sessions stop working', async () => {
    const c = await signUp();
    const { code, rec } = await createRecoveryFor(c.key, b64(c.salt));
    await cloud.setRecovery(c.session, rec);
    const keys = await recoveryKeys(parseRecoveryCode(code)!);
    await expect(cloud.recoverBegin(EMAIL, '0'.repeat(64))).rejects.toMatchObject({ code: 'recovery_failed' });
    await expect(cloud.recoverBegin('nobody@example.com', keys.proof)).rejects.toMatchObject({ code: 'recovery_failed' });
    expect(be.mail.has(EMAIL)).toBe(false); // a wrong code sends no email
    const r = await cloud.recoverBegin(EMAIL, keys.proof);
    expect(r.email_sent).toBe(true);
    const emailed = be.mail.get(EMAIL)!;
    const data = await openWithKey(r.blob, await unwrapVaultKey(keys.wrapRaw, r.wk));
    const n = await local(data, 'another password 9');
    const fresh = await createRecoveryFor(n.key, b64(n.salt));
    const { seal } = await import('@core');
    const done = {
      email: EMAIL,
      proof: keys.proof,
      email_token: emailed,
      auth_hash: await cloud.authHash('another password 9', EMAIL),
      blob: await seal(n.key, n.salt, 1000, data),
      rec: fresh.rec,
    };
    await expect(cloud.recoverFinish({ ...done, email_token: '000000', expected: r.version })).rejects.toMatchObject({ code: 'email_code_failed' });
    await expect(cloud.recoverFinish({ ...done, email_token: 'abc', expected: r.version })).rejects.toMatchObject({ code: 'email_code_failed' });
    await expect(signIn()).resolves.toBeTruthy(); // nothing changed yet
    await expect(cloud.recoverFinish({ ...done, expected: 99 })).rejects.toMatchObject({ code: 'conflict' });
    // the code was used up by the conflicting try, so a new one is emailed
    await cloud.recoverBegin(EMAIL, keys.proof);
    await cloud.recoverFinish({ ...done, email_token: be.mail.get(EMAIL)!, expected: r.version });
    expect(names((await signIn({ masterPw: 'another password 9' })).data)).toEqual(names(sample()));
    await expect(signIn()).rejects.toMatchObject({ code: 'bad_login' });
    await expect(cloud.recoverBegin(EMAIL, keys.proof)).rejects.toMatchObject({ code: 'recovery_failed' });
    await expect(cloud.fresh({ ...c.session, exp: 0 })).rejects.toMatchObject({ code: 'signed_out' });
  });
});
