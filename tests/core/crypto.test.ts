import { describe, expect, it } from 'vitest';
import { b64, deriveKey, exportKey, generate, importKey, lockoutMs, masterTooWeak, newSalt, openWithKey, openWithPassword, seal, strength, unb64 } from '@core';
import { sample } from '../support/data';

const make = async (pw = 'correct horse battery') => {
  const salt = newSalt();
  const key = await deriveKey(pw, salt, 1000);
  return { key, salt, blob: await seal(key, salt, 1000, sample()) };
};
describe('vault encryption', () => {
  it('opens with the right password and gives back exactly what was saved', async () => {
    const { blob } = await make();
    const data = sample();
    expect((await openWithPassword(blob, 'correct horse battery')).data.entries).toEqual(data.entries);
  });
  it('shows nothing readable in the encrypted copy', async () => {
    const text = JSON.stringify((await make()).blob);
    for (const secret of ['Instagram', 'insta', 'pw-', 'example.com']) expect(text).not.toContain(secret);
  });
  it('rejects a wrong password, a changed file and things that aren’t vaults', async () => {
    const { blob } = await make();
    await expect(openWithPassword(blob, 'Correct horse battery')).rejects.toThrow('password');
    const bytes = unb64(blob.ct);
    bytes[10]! ^= 1;
    await expect(openWithPassword({ ...blob, ct: b64(bytes) }, 'correct horse battery')).rejects.toThrow('password');
    for (const junk of [null, {}, { ...blob, app: 'other' }, { ...blob, ct: '' }]) await expect(openWithPassword(junk, 'x')).rejects.toThrow('format');
  });
  it('never uses the same IV twice', async () => {
    const { key, salt } = await make();
    const ivs = await Promise.all(Array.from({ length: 50 }, async () => (await seal(key, salt, 1000, sample())).iv));
    expect(new Set(ivs).size).toBe(50);
  });
  it('reopens with the exported key', async () => {
    const { key, blob } = await make();
    expect((await openWithKey(blob, await importKey(await exportKey(key)))).entries).toHaveLength(5);
  });
});

describe('passwords', () => {
  it('generates strong ones with every kind of character and no look-alikes', () => {
    for (let i = 0; i < 200; i++) {
      const p = generate(20);
      expect(p).toHaveLength(20);
      for (const kind of [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/]) expect(p).toMatch(kind);
      expect(p).not.toMatch(/[lIO01]/);
      expect(strength(p).s).toBe(4);
    }
  });
  it('refuses weak master passwords', () => {
    for (const bad of ['short1!', 'password1234', 'aaaaaaaaaa', '1234567890']) expect(masterTooWeak(bad), bad).toBe(true);
    expect(masterTooWeak('my cat eats 3 fish')).toBe(false);
  });
  it('slows down guessing', () => {
    expect([1, 2, 3, 4, 5, 20].map(lockoutMs)).toEqual([0, 0, 5000, 10_000, 20_000, 300_000]);
  });
});
