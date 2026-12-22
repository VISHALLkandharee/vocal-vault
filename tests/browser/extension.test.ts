import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { changeAccountPassword, cloud, deriveKey, ITER, newSalt, openWithPassword, seal, type Session } from '@core';
import { connectBackend, launch, serve, watch } from '../support/browser';
import { installExtension, type Extension } from '../support/extension';
import { createBackend, type Backend } from '../support/supabase';

const PW = 'my long phrase 1';
let browser: Browser;
let context: BrowserContext;
let be: Backend;
let ext: Extension;
let site: Awaited<ReturnType<typeof serve>>;
let problems: string[];
beforeAll(async () => {
  browser = await launch();
  site = await serve({ '/': 'dist', '/ext/': 'dist-extension', '/old-ext/': 'tests/legacy/extension' });
});
afterAll(async () => {
  await browser.close();
  site.close();
});
beforeEach(async () => {
  problems = [];
  context = await browser.newContext({ bypassCSP: true });
  context.setDefaultTimeout(10_000);
  be = await createBackend();
  await connectBackend(context, be);
  ext = await installExtension(context, site.url);
  await ext.startBackground();
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

async function popup(dir = 'ext', query = '') {
  const page = await context.newPage();
  if (dir === 'ext') watch(page, problems);
  await page.goto(`${site.url}/${dir}/popup.html${query}`);
  return page;
}
async function setUp(page: Page) {
  await page.waitForFunction(() => document.activeElement?.id === 'sPw');
  await page.fill('#sPw', PW);
  await page.fill('#sPw2', PW);
  await page.click('#sBtn');
  await page.locator('#vMain').waitFor();
}
async function add(page: Page, service: string, website = '') {
  if (await page.locator('#bShowAll').isVisible()) await page.click('#bShowAll');
  await page.click('#bAdd');
  await page.fill('#eService', service);
  await page.fill('#eKey', service);
  await page.fill('#eSites', website);
  await page.fill('#eUser', 'me@example.com');
  await page.fill('#ePw', 'Pw-' + service);
  await page.click('#fEntry button.pri >> nth=-1');
  await page.locator('#vMain').waitFor();
}
const saved = async (pw = PW) => (await openWithPassword(ext.areas.local!.vault, pw)).data.entries;
const names = async (pw = PW) => (await saved(pw)).map((e) => e.service).sort();
const loginPage = async (url: string) => {
  const page = await context.newPage();
  await page.goto(site.url + '/404.html');
  await page.setContent('<form><input id=u name=email><input id=p type=password></form>');
  ext.visit(page, url);
  return page;
};

it('opens a vault made by extension 0.5.2, and syncs it', async () => {
  const old = await popup('old-ext');
  await setUp(old);
  await add(old, 'Instagram', 'instagram.com');
  await old.click('#bSettings');
  await old.waitForFunction(() => document.activeElement?.id === 'aEmail'); // the old popup moves the focus a moment later, even while you type
  await old.fill('#aEmail', 'me@example.com');
  await old.fill('#acctPw', PW);
  await old.click('#bCreate');
  await old.locator('#acctIn').waitFor();
  await old.close();

  const page = await popup(); // still unlocked: the update doesn't ask for the password again
  await page.locator('#vMain').waitFor();
  await page.click('#bLock');
  await page.fill('#uPw', PW);
  await page.click('#uBtn');
  await page.locator('#vMain').waitFor();
  await add(page, 'Added on new');
  await expect
    .poll(async () => {
      const remote = await cloud.getVault(ext.areas.local!.account as Session);
      return (await openWithPassword(remote!.blob, PW)).data.entries.map((e) => e.service).sort();
    })
    .toEqual(['Added on new', 'Instagram']);
});

it('fills the right site at once, and asks before a new or a look-alike one', async () => {
  const setup = await popup();
  await setUp(setup);
  await add(setup, 'Instagram', 'instagram.com');
  await add(setup, 'Netflix');
  await setup.close();
  const typeKey = async (page: Page, key: string) => {
    await page.waitForFunction(() => /microphone/.test(document.querySelector('#status')!.textContent!)); // no microphone here: the full popup opens
    await page.fill('#cmd', key);
    await page.press('#cmd', 'Enter');
  };

  let login = await loginPage('https://www.instagram.com/login');
  await typeKey(await popup(), 'instagram');
  await expect.poll(() => login.inputValue('#p')).toBe('Pw-Instagram');
  expect(await login.inputValue('#u')).toBe('me@example.com');

  login = await loginPage('https://lnstagram.com/login');
  const fake = await popup();
  await typeKey(fake, 'instagram');
  await fake.locator('#vConfirm').waitFor();
  expect(await fake.textContent('#cTitle')).toBe('This might be a fake site');
  await fake.click('#cNo');
  expect(await login.inputValue('#p')).toBe('');

  login = await loginPage('https://netflix.com/login');
  const first = await popup();
  await typeKey(first, 'netflix');
  await first.click('#cYes');
  await expect.poll(() => login.inputValue('#p')).toBe('Pw-Netflix');
  await expect.poll(async () => (await saved()).find((e) => e.service === 'Netflix')!.sites).toEqual(['netflix.com']);
});

it('saves a login from a page, even while the popup is open, and never its own master password', async () => {
  const page = await popup();
  await setUp(page);
  expect(await ext.fromSite({ type: 'cap-submit', username: 'a', password: 'b' }, 'https://vocalvault.vishallkumar.com/app/')).toEqual({ ok: false });
  await ext.fromSite({ type: 'cap-submit', username: 'me', password: 'typed' }, 'https://login.shop.com/');
  expect(await ext.fromSite({ type: 'cap-check' }, 'https://shop.com/home')).toEqual({ show: true });
  expect(await ext.fromSite({ type: 'cap-check' }, 'https://other.com/')).toEqual({ show: false });
  expect(await ext.fromSite({ type: 'cap-info' }, 'https://shop.com/')).toMatchObject({ ok: true, locked: false, mode: 'save', suggestedKey: 'shop' });
  expect(await ext.fromSite({ type: 'cap-save', voiceKey: 'shop' }, 'https://shop.com/')).toMatchObject({ ok: true, keyName: 'shop' });
  await add(page, 'Bank');
  expect(await names()).toEqual(['Bank', 'Shop']);
});

it('the capture script notices a login, and the card saves it', async () => {
  await setUp(await popup());
  const login = await loginPage('https://shop.com/login');
  await login.addScriptTag({ url: site.url + '/ext/capture.js' });
  await login.fill('#u', 'me');
  await login.fill('#p', 'typed');
  await login.press('#p', 'Enter');
  await expect.poll(() => (ext.areas.session!.caps as any)?.[1]?.password).toBe('typed');
  const card = await popup('ext');
  await card.goto(site.url + '/ext/save.html');
  await expect.poll(() => card.textContent('#title')).toBe('Save login for shop.com?');
  await card.click('#bSave');
  await expect.poll(() => names()).toEqual(['Shop']);
});

it('locks when idle, and keeps the key out of permanent storage', async () => {
  await setUp(await popup());
  const sess = ext.areas.session!.sess as { k: string; last: number };
  expect(JSON.stringify(ext.areas.local)).not.toContain(sess.k);
  sess.last -= 16 * 60_000;
  await ext.alarm('vv-lock');
  expect(ext.areas.session!.sess).toBeUndefined();
  const page = await popup();
  await page.locator('#vUnlock').waitFor();
});

it('changes the master password for the account', async () => {
  const page = await popup();
  await setUp(page);
  await add(page, 'Bank');
  await page.click('#bSettings');
  await page.fill('#aEmail', 'me@example.com');
  await page.fill('#acctPw', PW);
  await page.click('#bCreate');
  await page.locator('#acctIn').waitFor();
  await page.click('summary:has-text("Change master password")');
  await page.fill('#cOld', PW);
  await page.fill('#cNew', 'another phrase 22');
  await page.fill('#cNew2', 'another phrase 22');
  await page.click('#fChange button');
  await expect.poll(() => page.textContent('#toast'), { timeout: 15_000 }).toMatch(/changed on all devices/);
  expect(await names('another phrase 22')).toEqual(['Bank']);
  const session = await cloud.signIn('me@example.com', await cloud.authHash('another phrase 22', 'me@example.com'));
  expect((await openWithPassword((await cloud.getVault(session))!.blob, 'another phrase 22')).data.entries).toHaveLength(1);
});

const cloudNames = async (pw = PW) => {
  const session = await cloud.signIn('me@example.com', await cloud.authHash(pw, 'me@example.com'));
  return (await openWithPassword((await cloud.getVault(session))!.blob, pw)).data.entries.map((e) => e.service).sort();
};
const link = async (page: Page) => {
  await page.click('#bSettings');
  await page.fill('#aEmail', 'me@example.com');
  await page.fill('#acctPw', PW);
  await page.click('#bCreate');
  await page.locator('#acctIn').waitFor({ timeout: 20_000 });
};

it('a deleted login comes back from a backup', async () => {
  await setUp(await popup());
  const page = await popup('ext', '?tab=1'); // restoring needs a full tab
  await page.locator('#vMain').waitFor();
  await add(page, 'Bank');
  const backup = JSON.stringify(ext.areas.local!.vault);
  await page.click('.item:has-text("Bank") [data-act=edit]');
  await page.click('#eDel');
  await page.click('#eDel');
  await expect.poll(() => names()).toEqual([]);
  await page.click('#bSettings');
  await page.click('summary:has-text("Backup")');
  await page.setInputFiles('#iFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
  await page.fill('#iPw', PW);
  await page.click('#bImport');
  await expect.poll(() => page.textContent('#toast'), { timeout: 15_000 }).toMatch(/1 added/);
  expect(await names()).toEqual(['Bank']);
});

it('keeps a login that hadn’t synced when the master password changed on another device', async () => {
  const NEW = 'another phrase 22';
  const page = await popup();
  await setUp(page);
  await link(page);
  await page.click('#bSetBack');
  await expect.poll(() => (ext.areas.local!.syncState as any)?.ok).toBe(true);
  be.hooks.before = (path) => (path.includes('vault') ? new Response('{}', { status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }) : undefined);
  await add(page, 'Not synced yet');
  await expect.poll(() => (ext.areas.local!.syncState as any)?.ok).toBe(false);
  be.hooks.before = undefined;
  problems.length = 0; // Chrome logs the 503s
  const session = await cloud.signIn('me@example.com', await cloud.authHash(PW, 'me@example.com'));
  const salt = newSalt();
  const current = await openWithPassword((await cloud.getVault(session))!.blob, PW);
  await changeAccountPassword(session, current, { key: await deriveKey(NEW, salt, ITER), salt, iter: ITER, password: NEW }, cloud.setPassword);
  await page.close();
  await ext.alarm('vv-sync');
  await expect.poll(() => ext.areas.local!.notice).toBe('pwchanged');
  const again = await popup();
  await again.fill('#uPw', NEW);
  await again.click('#uBtn');
  await again.locator('#vMain').waitFor();
  await expect.poll(() => names(NEW)).toEqual(['Not synced yet']);
  await expect.poll(() => cloudNames(NEW), { timeout: 15_000 }).toEqual(['Not synced yet']);
});

it('the same, when Chrome was closed in between: it asks for the previous password', async () => {
  await setUp(await popup());
  await add(await popup(), 'Not synced yet');
  // as the background worker leaves it after such a change
  const salt = newSalt();
  ext.areas.local!.kept = [ext.areas.local!.vault];
  ext.areas.local!.vault = await seal(await deriveKey('another phrase 22', salt, ITER), salt, ITER, { entries: [] });
  delete ext.areas.session!.sess;
  const page = await popup();
  await page.fill('#uPw', 'another phrase 22');
  await page.click('#uBtn');
  await page.locator('#fKept').waitFor();
  await page.fill('#keptPw', 'not that one 1');
  await page.click('#bKeptAdd');
  await expect.poll(() => page.textContent('#keptErr')).toMatch(/isn’t the master password/);
  await page.fill('#keptPw', PW);
  await page.click('#bKeptAdd');
  await page.locator('#fKept').waitFor({ state: 'hidden' });
  expect(await names('another phrase 22')).toEqual(['Not synced yet']);
  expect(ext.areas.local!.kept).toEqual([]);
});

it('linking an account includes a login saved from a page while the popup was open', async () => {
  const page = await popup();
  await setUp(page);
  await ext.fromSite({ type: 'cap-submit', username: 'me', password: 'typed' }, 'https://shop.com/');
  expect(await ext.fromSite({ type: 'cap-save', voiceKey: 'shop' }, 'https://shop.com/')).toMatchObject({ ok: true });
  await link(page);
  expect(await names()).toEqual(['Shop']);
  await expect.poll(() => cloudNames(), { timeout: 15_000 }).toEqual(['Shop']);
});

it.each(['popup', 'background'])('keeps both logins when the popup and the background save at the same instant (%s first)', async (first) => {
  const page = await popup();
  await setUp(page);
  await ext.fromSite({ type: 'cap-submit', username: 'me', password: 'typed' }, 'https://shop.com/');
  await page.click('#bAdd');
  await page.fill('#eService', 'Bank');
  await page.fill('#eKey', 'bank');
  await page.fill('#ePw', 'x');
  const fromPopup = () => page.click('#fEntry button.pri >> nth=-1');
  const fromBackground = () => ext.fromSite({ type: 'cap-save', voiceKey: 'shop' }, 'https://shop.com/');
  // the first save has read the vault and is about to store it when the second one starts
  let reached!: () => void;
  const storing = new Promise<void>((r) => (reached = r));
  ext.hooks.beforeSet = async (v) => {
    if (!v.vault) return;
    ext.hooks.beforeSet = undefined;
    reached();
    await new Promise((r) => setTimeout(r, 1500));
  };
  const one = first === 'popup' ? fromPopup() : fromBackground();
  await storing;
  await (first === 'popup' ? fromBackground() : fromPopup());
  await one;
  await page.locator('#vMain').waitFor();
  await page.waitForTimeout(1800);
  expect(await names()).toEqual(['Bank', 'Shop']);
});
