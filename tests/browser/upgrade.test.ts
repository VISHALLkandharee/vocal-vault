// What happens to people who already use Vocal Vault when this version goes live at the same address.
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { connectBackend, launch, serve, steps, watch } from '../support/browser';
import { createBackend, type Backend } from '../support/supabase';

const PW = 'my old phrase 1';
let browser: Browser;
let context: BrowserContext;
let page: Page;
let be: Backend;
let site: Awaited<ReturnType<typeof serve>>;
let problems: string[];
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser.close());
beforeEach(async () => {
  site = await serve({ '/': 'dist', '/app/': 'tests/legacy/web' });
  context = await browser.newContext();
  be = await createBackend();
  await connectBackend(context, be);
  context.setDefaultTimeout(10_000);
  page = await context.newPage();
  problems = watch(page);
  await page.goto(site.url + '/app/');
});
afterEach(async () => {
  await context.close();
  site.close();
  expect(problems).toEqual([]);
});

const caches = () => page.evaluate(() => globalThis.caches.keys());
const worker = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state);
const goLive = () => (site.mounts['/app/'] = 'dist/app');
const isNew = () => page.locator('script[type=module]').count();

it('an account made on the old version: stays unlocked, updates itself, works offline, syncs, and the old recovery code still works', async () => {
  const me = steps(page);
  const code = await me.createVault(PW);
  await me.add('Instagram');
  await me.add('Gmail');
  await me.createAccount('me@example.com', PW);
  await expect.poll(worker, { timeout: 15_000 }).toBe('activated');
  expect(await caches()).toEqual(['vv-v1.7.0']);

  goLive();
  await page.reload();
  await page.locator('#scrApp').waitFor();
  expect(await isNew()).toBe(1);
  expect(await me.names()).toEqual(['Gmail', 'Instagram']);
  expect(await me.ask('instagram')).toBe('Pw-Instagram-9!x');

  // the old service worker is replaced, and its cache removed, without anyone doing anything
  await expect.poll(caches, { timeout: 15_000 }).toEqual([expect.stringMatching(/^vv-[0-9a-f]{12}$/)]);
  await expect.poll(worker).toBe('activated');
  await context.setOffline(true);
  await page.reload();
  await page.locator('#scrApp').waitFor();
  expect(await isNew()).toBe(1);
  await me.add('Added offline');
  await context.setOffline(false);
  await page.click('#bSettings');
  await page.click('#bSyncNow');
  await page.waitForFunction(() => document.querySelector('#aSync')!.textContent!.startsWith('Synced just now'));
  await page.click('#bSetClose');

  await page.click('#bLock');
  await me.unlock(PW);
  expect(await me.names()).toEqual(['Added offline', 'Gmail', 'Instagram']);

  await page.click('#bLock');
  const newCode = await me.recover(code, 'my new phrase 22', () => be.mail.get('me@example.com'));
  expect(newCode).not.toBe(code);
  expect(await me.names()).toEqual(['Added offline', 'Gmail', 'Instagram']);

  // a different device, still on the old version, signs in with the new password
  site.mounts['/app/'] = 'tests/legacy/web';
  const other = await browser.newContext();
  await connectBackend(other, be);
  const p2 = await other.newPage();
  await p2.goto(site.url + '/app/');
  await p2.click('#siSummary');
  await p2.fill('#siEmail', 'me@example.com');
  await p2.fill('#siPw', 'my new phrase 22');
  await p2.click('#siBtn');
  await p2.locator('#scrApp').waitFor({ timeout: 20_000 });
  expect(await steps(p2).names()).toEqual(['Added offline', 'Gmail', 'Instagram']);
  await other.close();
});

// The website and the server are released separately, so each has to cope with the other's previous version.
it('recovery works while the server still has the old recover function: no email code is asked for', async () => {
  be.hooks.oldRecover = true;
  goLive();
  await page.reload();
  const me = steps(page);
  const code = await me.createVault(PW);
  await me.add('Bank');
  await me.createAccount('me@example.com', PW);
  await page.click('#bLock');
  await me.recover(code, 'my new phrase 22');
  expect(be.mail.size).toBe(0);
  expect(await me.names()).toEqual(['Bank']);
  await page.click('#bLock');
  await me.unlock('my new phrase 22');
});

it('the old app with the new recover function can’t recover, but nothing changes or gets lost', async () => {
  const me = steps(page);
  const code = await me.createVault(PW);
  await me.add('Bank');
  await me.createAccount('me@example.com', PW);
  await page.click('#bLock');
  await page.click('#uForgot summary');
  await page.click('#uRecover');
  await page.fill('#rCode', code);
  await page.fill('#rPw', 'my new phrase 22');
  await page.fill('#rPw2', 'my new phrase 22');
  await page.click('#rBtn');
  await expect.poll(() => page.textContent('#rErr'), { timeout: 20_000 }).not.toBe('');
  goLive(); // reloading brings the new app, and then the same code works
  await page.reload();
  await me.unlock(PW);
  await page.click('#bLock');
  await me.recover(code, 'my new phrase 22', () => be.mail.get('me@example.com'));
  expect(await me.names()).toEqual(['Bank']);
});

it('a wrong email code is refused, and a new one can be sent', async () => {
  goLive();
  await page.reload();
  const me = steps(page);
  const code = await me.createVault(PW);
  await me.createAccount('me@example.com', PW);
  await page.click('#bLock');
  await page.click('#uForgot summary');
  await page.click('#uRecover');
  await page.fill('#rCode', code);
  await page.fill('#rPw', 'my new phrase 22');
  await page.fill('#rPw2', 'my new phrase 22');
  await page.click('#rBtn');
  await page.locator('#rEmailCode').waitFor({ timeout: 20_000 });
  await page.fill('#rEmailCode', '000000');
  await page.click('#rBtn');
  await expect.poll(() => page.textContent('#rErr'), { timeout: 15_000 }).toMatch(/wrong or has expired/);
  be.mail.clear();
  await page.click('#rResend');
  await expect.poll(() => be.mail.get('me@example.com')).toBeTruthy();
  await expect.poll(() => page.textContent('#rResend')).toBe('Send a new code');
  await page.fill('#rEmailCode', be.mail.get('me@example.com')!);
  await page.click('#rBtn');
  await me.saveCode();
  await page.locator('#scrApp').waitFor();
});

it('a vault without an account: opens with its password, and its recovery code still works', async () => {
  const me = steps(page);
  const code = await me.createVault(PW);
  await me.add('Bank');
  await page.click('#bLock');
  goLive();
  await page.reload();
  await me.unlock(PW);
  expect(await isNew()).toBe(1);
  expect(await me.ask('bank')).toBe('Pw-Bank-9!x');
  await page.click('#bLock');
  await me.recover(code, 'my new phrase 22');
  expect(await me.names()).toEqual(['Bank']);
});

it('going back to the old version works too', async () => {
  goLive();
  await page.reload();
  const me = steps(page);
  await me.createVault(PW);
  await me.add('Made on new');
  site.mounts['/app/'] = 'tests/legacy/web';
  await page.click('#bLock');
  await page.reload();
  await me.unlock(PW);
  expect(await isNew()).toBe(0);
  expect(await me.ask('made on new')).toBe('Pw-Made on new-9!x');
});
