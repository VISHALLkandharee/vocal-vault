import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { cloud, openWithPassword, type Session } from '@core';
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
