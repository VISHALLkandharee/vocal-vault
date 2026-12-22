// The microphone (with a stand-in for speech recognition), and things going wrong.
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deriveKey, ITER, newSalt, seal } from '@core';
import { connectBackend, launch, serve, steps, watch } from '../support/browser';
import { entry } from '../support/data';
import { createBackend, type Backend } from '../support/supabase';

const PW = 'my long phrase 1';
let browser: Browser;
let context: BrowserContext;
let page: Page;
let me: ReturnType<typeof steps>;
let be: Backend;
let site: Awaited<ReturnType<typeof serve>>;
let problems: string[];
beforeAll(async () => {
  browser = await launch();
  site = await serve({ '/': 'dist' });
});
afterAll(async () => {
  await browser.close();
  site.close();
});

/** `mic.hear('insta')` speaks, `mic.fail('not-allowed')` breaks; `mic.on` says whether the app is listening. */
function fakeMicrophone() {
  const mic = { on: false, starts: 0, current: null as any, hear: (..._alts: string[]) => {}, fail: (_error: string) => {} };
  class Recognition {
    onstart?: () => void;
    onend?: () => void;
    onresult?: (e: object) => void;
    onerror?: (e: object) => void;
    start() {
      mic.current = this;
      mic.on = true;
      mic.starts++;
      setTimeout(() => this.onstart?.());
    }
    stop() {
      if (!mic.on) return;
      mic.on = false;
      setTimeout(() => this.onend?.());
    }
    abort() {
      this.stop();
    }
  }
  mic.hear = (...alts) => {
    mic.current.onresult({
      results: [
        Object.assign(
          alts.map((transcript) => ({ transcript })),
          { isFinal: true },
        ),
      ],
    });
    mic.current.stop();
  };
  mic.fail = (error) => {
    mic.current.onerror({ error });
    mic.current.stop();
  };
  Object.assign(window, { mic, SpeechRecognition: Recognition, webkitSpeechRecognition: Recognition });
}
const listening = () => page.waitForFunction(() => (window as any).mic.on && document.querySelector('#orb')!.classList.contains('on'));
const status = () => page.textContent('#status');
const say = async (...alts: string[]) => {
  await listening();
  await page.evaluate((a) => (window as any).mic.hear(...a), alts);
};

beforeEach(async () => {
  context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  context.setDefaultTimeout(10_000);
  be = await createBackend();
  await connectBackend(context, be);
  page = await context.newPage();
  problems = watch(page);
  me = steps(page);
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});
const start = async () => {
  await page.goto(site.url + '/app/');
  await me.createVault(PW);
};

describe('talking', () => {
  beforeEach(async () => {
    await context.addInitScript(fakeMicrophone);
    await start();
    await page.click('#bSettings');
    await page.uncheck('#pSpeak'); // no waiting for spoken replies
    await page.click('#bSetClose');
    for (const s of ['Gmail Work', 'Gmail Home', 'Instagram', 'New York Times']) await me.add(s, 'Pw-' + s);
  });

  it('finds the account, copies its password, and clears the clipboard', async () => {
    await page.clock.install();
    await page.click('#orb');
    await say('open instagram');
    await expect.poll(status).toBe('Found Instagram');
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(clipboard).toBe('Pw-Instagram');
    await page.clock.runFor(31_000);
    await expect.poll(clipboard).toBe('');
  });

  it('asks which one, listens again, and takes the answer or a different request', async () => {
    await page.click('#orb');
    await say('gmail');
    await say('the home one', 'home');
    await expect.poll(status).toBe('Found Gmail Home');
    await page.click('#orb');
    await say('gmail');
    await expect.poll(status).toBe('Which one did you mean?');
    await say('instagram');
    await expect.poll(status).toBe('Found Instagram');
    await page.click('#orb');
    await say('new york times');
    await expect.poll(status).toBe('Found New York Times');
    expect(await page.locator('#dEntry').isVisible()).toBe(false);
  });

  it('asks at most twice when it hears nothing, then stops', async () => {
    await page.click('#orb');
    for (let i = 1; i <= 3; i++) {
      await page.waitForFunction((n) => (window as any).mic.on && (window as any).mic.starts === n, i);
      await page.evaluate(() => (window as any).mic.fail('no-speech'));
    }
    await page.waitForTimeout(700);
    expect(await page.evaluate('mic.starts')).toBe(3);
    expect(await page.evaluate('mic.on')).toBe(false);
  });

  it('explains a blocked or missing microphone, and does what "add" and "lock" say', async () => {
    for (const [error, message] of [
      ['not-allowed', /Microphone blocked.*Allow/],
      ['audio-capture', /No microphone found/],
      ['network', /needs a connection/],
    ] as const) {
      await page.click('#orb');
      await listening();
      await page.evaluate((e) => (window as any).mic.fail(e), error);
      await expect.poll(status).toMatch(message);
    }
    await page.click('#orb');
    await say('add netflix');
    await page.locator('#dEntry').waitFor();
    expect(await page.inputValue('#eService')).toBe('Netflix');
    await page.click('#eCancel');
    await page.click('#orb');
    await say('lock');
    await page.locator('#scrUnlock').waitFor();
    expect(await page.content()).not.toContain('Pw-');
  });
});

describe('when something goes wrong', () => {
  it('a browser without voice still works by typing', async () => {
    await context.addInitScript(() => Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined }));
    await start();
    expect(await status()).toBe('Type a key name below');
    await page.click('#orb');
    expect(await status()).toContain('isn’t supported');
    await me.add('Bank');
    expect(await me.ask('bank')).toBe('Pw-Bank-9!x');
  });

  it('a full disk: says so, keeps the vault as it was, and saving again adds it once', async () => {
    await start();
    await me.add('Before');
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      (window as any).free = () => (Storage.prototype.setItem = real);
      Storage.prototype.setItem = function (k: string, v: string) {
        if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
        real.call(this, k, v);
      };
    });
    await page.click('#bAdd');
    await page.fill('#eService', 'New one');
    await page.fill('#eKey', 'new one');
    await page.fill('#ePw', 'x');
    for (let i = 0; i < 2; i++) {
      await page.click('#fEntry button.pri');
      await expect.poll(() => page.textContent('#eErr')).toContain('Could not save');
      await page.evaluate(() => (document.querySelector('#eErr')!.textContent = ''));
    }
    await page.evaluate(() => (window as any).free());
    await page.click('#fEntry button.pri');
    await page.locator('#dEntry').waitFor({ state: 'hidden' });
    expect(await me.names()).toEqual(['Before', 'New one']);
  });

  it('auto-locks after the time in Settings', async () => {
    await start();
    await me.add('Bank');
    await page.clock.install();
    await page.reload();
    await page.locator('#scrApp').waitFor();
    await page.clock.runFor(14 * 60_000);
    expect(await page.locator('#scrApp').isVisible()).toBe(true);
    await page.clock.runFor(2 * 60_000);
    await page.locator('#scrUnlock').waitFor();
    expect(await page.textContent('#uErr')).toBe('Locked after inactivity.');
  });

  it('wrong files, wrong passwords and wrong codes get a clear answer', async () => {
    await page.goto(site.url + '/app/');
    await page.click('#setupRestore summary');
    const file = path.join(tmpdir(), 'vv-not-a-backup.json');
    for (const content of ['not json', '{"app":"other"}', 'null']) {
      writeFileSync(file, content);
      await page.setInputFiles('#sImport', file);
      await expect.poll(() => page.textContent('#sErr')).toBe('That file isn’t a Vocal Vault backup.');
      await page.evaluate(() => (document.querySelector('#sErr')!.textContent = ''));
    }
    await page.fill('#sPw', 'password123');
    await page.fill('#sPw2', 'password123');
    await page.click('#sBtn');
    await expect.poll(() => page.textContent('#sErr')).toMatch(/Too easy/);
    await me.createVault(PW);
    await me.createAccount('me@example.com', PW);
    await page.click('#bLock');
    await page.click('#uForgot summary');
    await page.click('#uRecover');
    for (const [code, message] of [
      ['ABCD', /code/i],
      ['0000-0000-0000-0000-0000-0000-0000-0000', /code/i],
    ] as const) {
      await page.fill('#rCode', code);
      await page.fill('#rPw', 'another phrase 22');
      await page.fill('#rPw2', 'another phrase 22');
      await page.click('#rBtn');
      await expect.poll(() => page.textContent('#rErr')).toMatch(message);
    }

    const other = await browser.newContext();
    await connectBackend(other, be);
    page = await other.newPage();
    await page.goto(site.url + '/app/');
    await page.click('#siSummary');
    for (const [email, pw] of [
      ['me@example.com', 'wrong password 1'],
      ['nobody@example.com', PW],
    ] as const) {
      await page.fill('#siEmail', email);
      await page.fill('#siPw', pw);
      await page.click('#siBtn');
      await expect.poll(() => page.textContent('#siErr'), { timeout: 15_000 }).toMatch(/wrong|don.t match|incorrect/i);
      await page.evaluate(() => (document.querySelector('#siErr')!.textContent = ''));
    }
    await page.click('#siSummary');
    me = steps(page);
    await me.createVault('a different phrase 3');
    await page.click('#bSettings');
    await page.fill('#aEmail', 'me@example.com');
    await page.fill('#acctPw', 'a different phrase 3');
    await page.click('#bCreate');
    await expect.poll(() => page.textContent('#aErr'), { timeout: 15_000 }).toMatch(/already/i);
    await other.close();
  });

  it('when the trial has ended: sync pauses, everything still works here, and upgrading knows the account', async () => {
    await start();
    await me.createAccount('me@example.com', PW);
    await be.db.query(`update public.profiles set trial_ends_at = now() - interval '1 day'`);
    await me.add('After the trial');
    await page.click('#bSettings');
    await page.click('#bSyncNow');
    await expect.poll(() => page.textContent('#aSync')).toContain('Sync paused');
    await page.locator('#bUpgrade').waitFor();
    await context.route('https://vocalvault.vishallkumar.com/**', (r) => r.fulfill({ status: 302, headers: { Location: site.url + '/upgrade.html' } }));
    await page.click('#bUpgrade');
    await page.waitForURL(site.url + '/upgrade**');
    expect(await page.textContent('#who')).toContain('me@example.com');
    await page.goto(site.url + '/app/');
    await page.locator('#scrApp').waitFor();
    expect(await me.names()).toEqual(['After the trial']);
  });

  it('stays quick with 1,000 accounts', async () => {
    const salt = newSalt();
    const entries = Array.from({ length: 1000 }, (_, i) =>
      entry({ service: `Service ${i} ${'abcdefghij'[i % 10]!.repeat(4)}`, id: 'e' + i, keyName: 'key ' + i }),
    );
    const blob = await seal(await deriveKey(PW, salt, ITER), salt, ITER, { entries, created: 1 });
    await page.goto(site.url + '/app/');
    await page.evaluate((b) => localStorage.setItem('vv.vault.v1', b), JSON.stringify(blob));
    await page.reload();
    await me.unlock(PW);
    await page.waitForFunction(() => document.querySelector<HTMLDialogElement>('#dKit')!.open); // an old vault without a code: it offers one
    await page.click('#kitLater');
    const took = async (act: () => Promise<void>) => {
      const t = Date.now();
      await act();
      return Date.now() - t;
    };
    expect(await took(() => page.fill('#search', 'service 777'))).toBeLessThan(500);
    expect(await me.names()).toHaveLength(1);
    expect(await took(() => me.add('One more'))).toBeLessThan(2000);
    expect(await took(async () => void (await me.ask('one more')))).toBeLessThan(1000);
  });
});
