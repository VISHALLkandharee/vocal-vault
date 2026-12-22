// Proves that this code and the version that was live on Dec 20, 2026 read each other's data, in both directions.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  b64, baseDomain, cleanSite, cloud, connect, core, createRecoveryFor, deriveKey, exportKey, intent, ITER, merge, newSalt, norm, openWithKey,
  openWithPassword, parseRecoveryCode, rank, recoveryKeys, rewrapRecovery, score, seal, strength, syncOnce, unwrapVaultKey,
  type ServerRecovery, type VaultBlob, type VaultData,
} from '@core'; // prettier-ignore
import { entry, sample } from '../support/data';
import { load, old, oldAppMatching, oldRecovery } from '../support/legacy';
import { createBackend } from '../support/supabase';

const PW = 'My old master pässword 1';
const EMAIL = 'Someone@Example.com';

describe('data saved by the live version', () => {
  // Made once by the live code and committed, so this keeps failing loudly if today's code ever stops reading it.
  const FILE = new URL('../fixtures/live-vault.json', import.meta.url);
  interface Fixture {
    password: string;
    email: string;
    authHash: string;
    blob: VaultBlob;
    data: VaultData;
    code: string;
    rec: ServerRecovery;
  }
  let f: Fixture;
  beforeAll(async () => {
    if (!existsSync(FILE)) {
      const salt = newSalt();
      const key = await old.VV.deriveKey(PW, salt, 600_000);
      const data = sample();
      const { code, rec } = await oldRecovery.makeRec(key, b64(salt));
      const made: Fixture = { password: PW, email: EMAIL, authHash: await old.VVSync.authHash(PW, EMAIL), blob: await old.VV.seal(key, salt, 600_000, data), data, code, rec }; // prettier-ignore
      writeFileSync(FILE, JSON.stringify(made, null, 2) + '\n');
    }
    f = JSON.parse(readFileSync(FILE, 'utf8'));
  });
  it('opens with the master password', async () => expect((await openWithPassword(f.blob, f.password)).data).toEqual(f.data));
  it('opens with the recovery code', async () => {
    const keys = await recoveryKeys(parseRecoveryCode(f.code)!);
    expect(keys.ver).toBe(f.rec.ver);
    expect(await openWithKey(f.blob, await unwrapVaultKey(keys.wrapRaw, f.rec.wk))).toEqual(f.data);
  });
  it('signs in with the same hash', async () => expect(await cloud.authHash(f.password, f.email)).toBe(f.authHash));
  it('keeps the format: same fields, 600,000 rounds', async () => {
    const salt = newSalt();
    const blob = await seal(await deriveKey(PW, salt, ITER), salt, ITER, f.data);
    expect(Object.keys(blob)).toEqual(Object.keys(f.blob));
    expect({ ...blob, salt: 0, iv: 0, ct: 0 }).toEqual({ ...f.blob, salt: 0, iv: 0, ct: 0 });
  });
});

describe('data saved by this version, read by the live one', () => {
  it('opens in a tab or extension that hasn’t updated yet', async () => {
    const salt = newSalt();
    const key = await deriveKey(PW, salt, ITER);
    const blob = await seal(key, salt, ITER, sample());
    expect((await old.VV.openWithPassword(blob, PW)).data.entries).toEqual(sample().entries);
    const { code, rec } = await createRecoveryFor(key, b64(salt));
    const rk = await oldRecovery.recKeys(oldRecovery.codeBytes(code)!);
    expect(rk.ver).toBe(rec.ver);
    const raw = await oldRecovery.unwrapBytes(await oldRecovery.aesFrom(rk.wRaw), rec.wk);
    expect(b64(raw)).toBe(await exportKey(key));
  });
});

describe('old and new devices on one account', () => {
  it('sync back and forth, survive a password change, and recover with the old code', async () => {
    const be = await createBackend();
    const extension = load('extension'); // extension 0.5.2
    const salt = newSalt();
    const key = await old.VV.deriveKey(PW, salt, ITER);
    // account, vault and recovery code made by the live version
    const a = await old.VVSync.connect({ email: EMAIL, masterPw: PW, create: true, local: { key, salt, iter: ITER, data: sample() } });
    const { code, rec } = await oldRecovery.makeRec(a.key, b64(a.salt));
    await old.VVSync.setRecovery(a.session, rec);

    const b = await connect({ email: EMAIL, masterPw: PW, create: false, local: null });
    expect(b.data.entries).toEqual(sample().entries);
    b.data.entries.push(entry({ service: 'Added on new', updated: Date.now() }));
    expect(await syncOnce({ ...b, saveLocal: async () => {}, saveSession: () => {} })).toMatchObject({ pushed: true });

    const c = await extension.VVSync.connect({ email: EMAIL, masterPw: PW, create: false, local: null });
    expect(c.data.entries.map((e) => e.service)).toContain('Added on new');
    c.data.entries = c.data.entries.filter((e) => e.id !== 'netflix');
    c.data.deleted = { ...c.data.deleted, netflix: Date.now() };
    await extension.VVSync.syncOnce({ ...c, saveLocal: async () => {}, saveSession: async () => {} });
    let latest = b.data;
    await syncOnce({ ...b, saveLocal: async (_blob, d) => void (latest = d), saveSession: () => {} });
    expect(latest.entries.map((e) => e.service)).not.toContain('Netflix');

    // the new version changes the master password and keeps the old recovery code working
    const salt2 = newSalt();
    const next = { key: await deriveKey('Second pass phrase 2', salt2, ITER), salt: salt2, iter: ITER, password: 'Second pass phrase 2' };
    const { changeAccountPassword } = await import('@core');
    await changeAccountPassword(b.session, { ...b, data: latest }, next, cloud.setPassword);
    const stored = (await cloud.getRecovery(b.session))!;
    await cloud.setRecovery(b.session, await rewrapRecovery(stored, b.key, next.key, b64(salt2)));
    expect(await extension.VVSync.syncOnce({ ...c, saveLocal: async () => {}, saveSession: async () => {} })).toMatchObject({ pwChanged: true });
    const again = await old.VVSync.connect({ email: EMAIL, masterPw: 'Second pass phrase 2', create: false, local: null });
    expect(again.data.entries).toHaveLength(5);

    const keys = await recoveryKeys(parseRecoveryCode(code)!);
    const r = await cloud.recoverBegin(EMAIL, keys.proof);
    expect((await openWithKey(r.blob, await unwrapVaultKey(keys.wrapRaw, r.wk))).entries).toHaveLength(5);
    expect(await be.one('select count(*)::int as n from public.vaults')).toEqual({ n: 1 });
  });
});

describe('same answers as the live version', () => {
  const { entries } = sample();
  const phrases = [
    'insta', 'give me my insta password', 'instagram please', 'inster', 'gram', 'my photos', 'gmail', 'gmail work', 'gmail personal', 'g mail',
    'work', 'bank', 'open the bank', 'meezan', 'maison bank', 'netflix', 'net flix', 'what is the netflix login', 'spotify', 'lock', 'lock the app',
    'close the vault', 'add netflix', 'save new account', 'create', 'the password', '', 'zero one two', 'Übër', 'پاس ورڈ', 'bank account number', 'a b c',
  ]; // prettier-ignore
  const web = oldAppMatching(entries);
  const same = (r: { e: { id: string }; s: number }[]) => r.map((x) => [x.e.id, +x.s.toFixed(9)]);
  it.each(phrases)('voice: “%s”', (p) => {
    expect(norm(p)).toBe(old.VV.norm(p));
    expect(core(p)).toEqual(old.VV.core(p));
    for (const e of entries) expect(score(p, e)).toBeCloseTo(old.VV.score(p, e), 9);
    expect(intent(p)).toEqual(old.VV.intent(p));
    expect(intent(p)).toEqual(web.intent(p));
    expect(same(rank(entries, [p, p + ' x'], 'instagram.com'))).toEqual(same(old.VV.rank(entries, [p, p + ' x'], 'instagram.com')));
    expect(same(rank(entries, [p, p + ' x']))).toEqual(same(web.findBest([p, p + ' x'])));
  });
  it('sites and strength', () => {
    for (const h of ['www.a.co.uk', 'a.b.c.com', 'x.com.pk', 'localhost', '10.0.0.1', '', '.a.com.']) expect(baseDomain(h)).toBe(old.VV.baseDomain(h));
    for (const s of ['https://a.b.com/x', 'a.com', 'nope nope', '', 'HTTP://WWW.A.COM']) expect(cleanSite(s)).toBe(old.VV.cleanSite(s));
    for (const p of ['', 'aaa', 'password123', 'Abc123!?', 'correct horse battery staple']) expect(strength(p)).toEqual(old.VV.strength(p));
  });
  it('merging, over 500 random pairs of vaults', () => {
    const pick = (n: number) => Math.floor(Math.random() * n);
    const now = Date.now();
    const vault = (): VaultData => ({
      entries: 'abcdef'.split('').filter(() => pick(2)).map((s) => entry({ service: s, password: String(pick(99)), updated: now - pick(5) * 1000, used: pick(3) })),
      deleted: Object.fromEntries('abcdef'.split('').filter(() => !pick(4)).map((s) => [s, now - pick(5) * 1000 - (pick(9) ? 0 : 200 * 864e5)])),
      ...(pick(4) ? { created: now - pick(1000) } : {}),
      updated: now - pick(1000),
    }); // prettier-ignore
    for (let i = 0; i < 500; i++) {
      const [a, b] = [vault(), vault()];
      const mine = merge(structuredClone(a), structuredClone(b));
      const theirs = old.VVSync.merge(structuredClone(a), structuredClone(b));
      if (!a.created && !b.created) mine.created = theirs.created; // the moment of merging
      expect(mine).toEqual(theirs);
    }
  });
});
