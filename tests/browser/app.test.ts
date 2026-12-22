import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectBackend, launch, serve, steps, watch } from '../support/browser';
import { createBackend, type Backend } from '../support/supabase';

const PW = 'my long phrase 1';
let browser: Browser;
let context: BrowserContext;
let page: Page;
let be: Backend;
let site: Awaited<ReturnType<typeof serve>>;
let problems: string[];
beforeAll(async () => {
  browser = await launch();
  site = await serve(process.env.OLD_VERSION ? { '/': 'dist', '/app/': 'tests/legacy/web' } : { '/': 'dist' });
});
afterAll(async () => {
  await browser.close();
  site.close();
});
beforeEach(async () => {
  context = await browser.newContext({ acceptDownloads: true });
  be = await createBackend();
  await connectBackend(context, be);
  context.setDefaultTimeout(10_000);
  page = await context.newPage();
  problems = watch(page);
  await page.goto(site.url + '/app/');
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

describe('nothing you save gets lost', () => {
  it('when two tabs are open', async () => {
    const one = steps(page);
    await one.createVault(PW);
    const second = await context.newPage();
    await second.goto(site.url + '/app/');
    const two = steps(second);
    await two.unlock(PW);
    await one.add('From tab one');
    await two.add('From tab two');
    await one.add('Third');
    await page.click('#bLock');
    await one.unlock(PW);
    expect(await one.names()).toEqual(['From tab one', 'From tab two', 'Third']);
  });

  it('when you add an account while a sync is still saving', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.createAccount('me@example.com', PW);
    let saving!: () => void;
    let release!: () => void;
    const started = new Promise<void>((r) => (saving = r));
    const gate = new Promise<void>((r) => (release = r));
    be.hooks.before = async (path) => {
      if (!path.endsWith('save_vault')) return;
      saving();
      await gate; // a slow connection
    };
    await me.add('First');
    await started;
    await me.add('Added meanwhile');
    release();
    be.hooks.before = undefined;
    await page.waitForTimeout(500);
    await page.click('#bLock');
    await me.unlock(PW);
    expect(await me.names()).toEqual(['Added meanwhile', 'First']);
  });

  it('when the server has an outage: you stay signed in, and it syncs afterwards', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.createAccount('me@example.com', PW);
    await page.evaluate(() => {
      const a = JSON.parse(localStorage.getItem('vv.account.v1')!);
      localStorage.setItem('vv.account.v1', JSON.stringify({ ...a, exp: 0 }));
    });
    be.hooks.before = () => new Response('{}', { status: 503, headers: { 'Access-Control-Allow-Origin': '*' } });
    problems.length = 0;
    await me.add('During outage');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('vv.syncstate.v1') ?? '{}').ok === false);
    expect(await page.evaluate(() => localStorage.getItem('vv.account.v1'))).not.toBeNull();
    problems.length = 0; // Chrome logs the 503s
    be.hooks.before = undefined;
    await page.click('#bSettings');
    await page.click('#bSyncNow');
    await page.waitForFunction(() => document.querySelector('#aSync')!.textContent!.startsWith('Synced just now'));
  });
});

describe('everyday use', () => {
  it('edits, deletes, searches, warns about a taken voice key, and escapes what you type', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.add('<img src=x onerror=alert(1)>', 'x&<b>y</b>');
    expect(await me.names()).toEqual(['<img src=x onerror=alert(1)>']);
    expect(await page.locator('#list img').count()).toBe(0);
    await me.add('Gmail');
    await page.click('#bAdd');
    await page.fill('#eService', 'Other');
    await page.fill('#eKey', 'Gmail');
    await page.fill('#ePw', 'x');
    await page.click('#fEntry button.pri');
    expect(await page.locator('#eErr').textContent()).toContain('already the voice key for Gmail');
    await page.click('#eCancel');
    await page.fill('#search', 'gma');
    expect(await me.names()).toEqual(['Gmail']);
    await page.click('#list [data-act=edit]');
    await page.fill('#ePw', 'changed!');
    await page.click('#fEntry button.pri');
    await page.locator('#dEntry').waitFor({ state: 'hidden' });
    expect(await me.ask('gmail')).toBe('changed!');
    await page.click('#answer [data-act=edit]');
    await page.click('#eDel');
    await page.click('#eDel');
    await page.locator('#dEntry').waitFor({ state: 'hidden' });
    await page.fill('#search', '');
    expect(await me.names()).toEqual(['<img src=x onerror=alert(1)>']);
  });

  it('locks out after three wrong passwords', async () => {
    await steps(page).createVault(PW);
    await page.click('#bLock');
    for (let i = 0; i < 3; i++) {
      await page.fill('#uPw', 'wrong');
      await page.click('#uBtn');
      await page.waitForFunction(
        () => /^Wrong/.test(document.querySelector('#uErr')!.textContent!) && !document.querySelector<HTMLButtonElement>('#uBtn')!.disabled,
      );
    }
    await page.fill('#uPw', PW);
    await page.click('#uBtn');
    expect(await page.locator('#uErr').textContent()).toMatch(/Too many attempts/);
  });

  it('changes the master password; the backup made before still merges with the old one', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.add('Bank');
    await page.click('#bSettings');
    await page.click('text=Backup & restore');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('#bExport')]);
    const backup = await file.path();
    await page.click('summary:has-text("Change master password")');
    await page.fill('#cOld', PW);
    await page.fill('#cNew', 'another phrase 22');
    await page.fill('#cNew2', 'another phrase 22');
    await page.click('#fChange button');
    await page.waitForFunction(() => /password changed/.test(document.querySelector('#toast')!.textContent!), null, { timeout: 20_000 });
    await page.setInputFiles('#iFile', backup);
    await page.fill('#iPw', PW);
    await page.click('#bImport');
    await page.waitForFunction(() => /Merged: 0 added/.test(document.querySelector('#toast')!.textContent!), null, { timeout: 20_000 });
    await page.click('#bSetClose');
    await page.click('#bLock');
    await me.unlock('another phrase 22');
    expect(await me.names()).toEqual(['Bank']);
  });

  it('signs out cleanly and signs back in; delete account asks for the word and the password', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.add('Bank');
    await me.createAccount('me@example.com', PW);
    await page.click('#bSettings');
    await page.click('#bSignOut');
    await page.click('#bSignOut');
    await page.locator('#scrSetup').waitFor();
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /vault|account|owner|recovery/.test(k)))).toEqual([]);
    await page.click('#siSummary');
    await page.fill('#siEmail', 'me@example.com');
    await page.fill('#siPw', PW);
    await page.click('#siBtn');
    await page.locator('#scrApp').waitFor({ timeout: 20_000 });
    expect(await me.names()).toEqual(['Bank']);
    await page.click('#bSettings');
    await page.click('#bDelAcct');
    await page.fill('#delConfirm', 'delete');
    await page.fill('#delPw', 'wrong');
    await page.click('#bDelGo');
    await page.waitForFunction(() => /wrong/.test(document.querySelector('#delErr')!.textContent!));
    await page.fill('#delPw', PW);
    await page.click('#bDelGo');
    await page.locator('#bCancelDel').waitFor({ timeout: 20_000 });
    expect((await be.one<{ d: Date }>('select delete_after as d from public.profiles'))!.d).toBeTruthy();
    await page.click('#bCancelDel');
    await page.locator('#bDelAcct').waitFor();
    expect((await be.one<{ d: Date | null }>('select delete_after as d from public.profiles'))!.d).toBeNull();
  });
});
