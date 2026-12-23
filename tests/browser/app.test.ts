import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { changeAccountPassword, cloud, deriveKey, ITER, newSalt, openWithPassword, seal } from '@core';
import { connectBackend, launch, serve, steps, watch } from '../support/browser';
import { entry } from '../support/data';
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

describe('nothing you save gets lost, part 2: backups, password changes and linking', () => {
  const lockAndUnlock = async (pw = PW) => {
    await page.click('#bLock');
    await steps(page).unlock(pw);
  };
  /** What is in the account, read the way a new device would. */
  const cloudNames = async (pw = PW) => {
    const session = await cloud.signIn('me@example.com', await cloud.authHash(pw, 'me@example.com'));
    return (await openWithPassword((await cloud.getVault(session))!.blob, pw)).data.entries.map((e) => e.service).sort();
  };
  const syncNow = async () => {
    await page.click('#bSettings');
    await page.click('#bSyncNow');
    await page.waitForFunction(() => document.querySelector('#aSync')!.textContent!.startsWith('Synced just now'));
    await page.click('#bSetClose');
  };

  it.each([false, true])('a deleted login comes back from a backup (with an account: %s)', async (account) => {
    const me = steps(page);
    await me.createVault(PW);
    await me.add('Bank');
    await me.add('Mail');
    if (account) await me.createAccount('me@example.com', PW);
    await page.click('#bSettings');
    await page.click('text=Backup & restore');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('#bExport')]);
    const backup = await file.path();
    await page.click('#bSetClose');
    await page.click('#list .item:has-text("Bank") [data-act=edit]');
    await page.click('#eDel');
    await page.click('#eDel');
    await page.locator('#dEntry').waitFor({ state: 'hidden' });
    expect(await me.names()).toEqual(['Mail']);
    if (account) await syncNow();
    await page.click('#bSettings');
    await page.setInputFiles('#iFile', backup);
    await page.fill('#iPw', PW);
    await page.click('#bImport');
    await page.waitForFunction(() => /Merged: 1 added/.test(document.querySelector('#toast')!.textContent!), null, { timeout: 20_000 });
    await page.click('#bSetClose');
    if (account) await syncNow();
    await lockAndUnlock();
    expect(await me.names()).toEqual(['Bank', 'Mail']);
    if (account) expect(await cloudNames()).toEqual(['Bank', 'Mail']);
  });

  /** This device adds a login offline; meanwhile the master password is changed on another device. */
  async function passwordChangedElsewhere() {
    const me = steps(page);
    await me.createVault(PW);
    await me.add('Old');
    await me.createAccount('me@example.com', PW);
    be.hooks.before = (path) => (path.includes('vault') ? new Response('{}', { status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }) : undefined);
    await me.add('Not synced yet');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('vv.syncstate.v1') ?? '{}').ok === false);
    be.hooks.before = undefined;
    problems.length = 0; // Chrome logs the 503s
    const session = await cloud.signIn('me@example.com', await cloud.authHash(PW, 'me@example.com'));
    const salt = newSalt();
    const current = await openWithPassword((await cloud.getVault(session))!.blob, PW);
    await changeAccountPassword(session, current, { key: await deriveKey(NEW, salt, ITER), salt, iter: ITER, password: NEW }, cloud.setPassword);
    await page.click('#bSettings');
    await page.click('#bSyncNow');
    await page.waitForFunction(() => /changed on another device/.test(document.querySelector('#uErr')!.textContent!), null, { timeout: 20_000 });
    return me;
  }
  const NEW = 'another phrase 22';

  it('a login that hadn’t synced when the master password changed on another device', async () => {
    const me = await passwordChangedElsewhere();
    await me.unlock(NEW);
    await expect.poll(() => me.names()).toEqual(['Not synced yet', 'Old']);
    await expect.poll(() => cloudNames(NEW), { timeout: 15_000 }).toEqual(['Not synced yet', 'Old']);
  });

  it('the same, when the tab was closed in between: it asks for the previous password', async () => {
    const me = await passwordChangedElsewhere();
    await page.reload();
    await me.unlock(NEW);
    expect(await me.names()).toEqual(['Old']);
    await page.locator('#keptNote').waitFor();
    await page.fill('#keptPw', 'not that one 1');
    await page.click('#bKeptAdd');
    await expect.poll(() => page.textContent('#keptErr')).toMatch(/isn’t the master password/);
    await page.fill('#keptPw', PW);
    await page.click('#bKeptAdd');
    await expect.poll(() => me.names()).toEqual(['Not synced yet', 'Old']);
    await page.locator('#keptNote').waitFor({ state: 'hidden' });
    await expect.poll(() => cloudNames(NEW), { timeout: 15_000 }).toEqual(['Not synced yet', 'Old']);
    expect(await page.evaluate(() => localStorage.getItem('vv.kept.v1'))).toBeNull();
  });

  it('a login another tab saved before this tab links an account', async () => {
    const one = steps(page);
    await one.createVault(PW);
    const second = await context.newPage();
    await second.goto(site.url + '/app/');
    await steps(second).unlock(PW);
    await steps(second).add('From tab two');
    await second.close();
    await one.createAccount('me@example.com', PW);
    await lockAndUnlock();
    expect(await one.names()).toEqual(['From tab two']);
    expect(await cloudNames()).toEqual(['From tab two']);
  });

  it('a login another tab saves while this tab is signing in to an account', async () => {
    const theirs = newSalt();
    const s = await cloud.signUp('me@example.com', await cloud.authHash(PW, 'me@example.com'));
    await cloud.saveVault(s, await seal(await deriveKey(PW, theirs, ITER), theirs, ITER, { entries: [entry({ service: 'In the account' })] }), 0);
    const one = steps(page);
    await one.createVault(PW);
    const second = await context.newPage();
    await second.goto(site.url + '/app/');
    const two = steps(second);
    await two.unlock(PW);
    let asked!: () => void;
    let release!: () => void;
    const started = new Promise<void>((r) => (asked = r));
    const gate = new Promise<void>((r) => (release = r));
    be.hooks.before = async (path) => {
      if (!path.includes('/vaults')) return;
      be.hooks.before = undefined;
      asked();
      await gate;
    };
    await page.click('#bSettings');
    await page.fill('#aEmail', 'me@example.com');
    await page.fill('#acctPw', PW);
    await page.click('#bSignIn');
    await started;
    await two.add('Meanwhile');
    await second.close();
    release();
    await one.saveCode(); // that account had no recovery code yet
    await expect.poll(() => one.names()).toEqual(['In the account', 'Meanwhile']);
    await expect.poll(() => cloudNames(), { timeout: 15_000 }).toEqual(['In the account', 'Meanwhile']);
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

  it('changes the master password once when the button is pressed twice', async () => {
    const me = steps(page);
    const NEW = 'another phrase 22';
    await me.createVault(PW);
    await me.add('Bank');
    await me.createAccount('twice@example.com', PW);
    await page.click('#bSettings');
    await page.click('summary:has-text("Change master password")');
    await page.fill('#cOld', PW);
    await page.fill('#cNew', NEW);
    await page.fill('#cNew2', NEW);
    let saves = 0;
    be.hooks.before = async (path) => {
      if (path.includes('save_vault')) saves++;
      await new Promise((r) => setTimeout(r, 300)); // a real network
      return undefined;
    };
    await page.evaluate(() => {
      const b = document.querySelector<HTMLButtonElement>('#fChange button')!;
      b.click();
      b.click();
    });
    await page.waitForFunction(() => /password changed/.test(document.querySelector('#toast')!.textContent!), null, { timeout: 20_000 });
    expect(saves).toBe(1);
    const session = await cloud.signIn('twice@example.com', await cloud.authHash(NEW, 'twice@example.com'));
    expect((await openWithPassword((await cloud.getVault(session))!.blob, NEW)).data.entries).toHaveLength(1);
    await page.click('#bSetClose');
    await page.click('#bLock');
    await me.unlock(NEW);
    expect(await me.names()).toEqual(['Bank']);
  });

  it('says when a cancelled Pro plan ends, and updates when you come back from Manage subscription', async () => {
    const me = steps(page);
    await me.createVault(PW);
    await me.createAccount('me@example.com', PW);
    const plan = (endsAt: string | null) =>
      be.db.query("update public.profiles set plan = 'pro', subscription_status = 'active', paddle_subscription_id = 'sub_1', pro_until = now() + interval '30 days', plan_ends_at = $1", [endsAt]); // prettier-ignore
    await plan(null);
    await page.click('#bSettings');
    await page.locator('#aPlan', { hasText: /^Pro$/ }).waitFor();
    await plan('2030-01-19T12:00:00Z');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('#aPlan', { hasText: 'Pro, ends Jan 19, 2030' }).waitFor();
    expect(await page.isVisible('#bManage')).toBe(true);
    expect(await page.isVisible('#bUpgrade')).toBe(false);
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
