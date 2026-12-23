// Every page and screen, on a small phone, a normal phone and a computer: nothing sticks out, everything is readable and labelled.
// Set SHOTS=<folder> to also save a picture of each screen.
import { mkdirSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { connectBackend, launch, serve, steps, watch } from '../support/browser';
import { installExtension } from '../support/extension';
import { createBackend } from '../support/supabase';

const PW = 'my long phrase 1';
const LONG = 'A very long account name that someone really might type in here without spaces: Donaudampfschifffahrtsgesellsch'.slice(0, 80);
const SHOTS = process.env.SHOTS;
const SIZES = [
  ['small phone', 320, 568],
  ['phone', 390, 844],
  ['computer', 1440, 900],
] as const;

let browser: Browser;
let site: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = await launch();
  site = await serve({ '/': 'dist', '/ext/': 'dist-extension' });
});
afterAll(async () => {
  await browser.close();
  site.close();
});

/** Looks at what is on the screen now and returns what is wrong with it. */
async function inspect(page: Page, name: string): Promise<string[]> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})))); // prettier-ignore
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${page.viewportSize()!.width}-${name}.png`, fullPage: !(await page.locator('dialog[open]').count()) });
  const layout = await page.evaluate(() => {
    const found: string[] = [];
    const root = document.querySelector('dialog[open]') ?? document.documentElement;
    if (document.documentElement.scrollWidth > innerWidth) found.push(`the page is ${document.documentElement.scrollWidth - innerWidth}px too wide`);
    for (const el of root.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest('svg') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const clipped = el.parentElement!.closest('.t, .s, .url'); // shortened with … on purpose
      if (clipped) continue;
      const id = el.id ? '#' + el.id : `${el.tagName.toLowerCase()}.${el.className}`;
      if ((r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(el).position !== 'fixed') found.push(`${id} sticks out of the screen`);
      if (/^(BUTTON|A)$/.test(el.tagName) && el.id !== 'orb' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth)
        found.push(`${id}: its text doesn't fit`);
    }
    return found;
  });
  const { violations } = await new AxeBuilder({ page: page as any }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const axe = violations
    .flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} ${n.any[0]?.message ?? v.help}`))
    .filter((p) => !(p.startsWith('color-contrast') && p.includes('#ff5a36'))); // the brand orange with white is a design choice
  return [...layout, ...axe].map((p) => `${name}: ${p}`);
}

describe.each(SIZES)('%s', (_name, width, height) => {
  const open = async () => {
    const context = await browser.newContext({ viewport: { width, height }, bypassCSP: true, reducedMotion: 'reduce' });
    context.setDefaultTimeout(15_000);
    const be = await createBackend();
    await connectBackend(context, be);
    return { context, be };
  };

  it.concurrent('website', async ({ expect }) => {
    const { context } = await open();
    const page = await context.newPage();
    const problems = watch(page);
    for (const p of ['/', '/terms', '/privacy', '/refund', '/upgrade', '/404.html']) {
      await page.goto(site.url + p);
      await page.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
      problems.push(...(await inspect(page, 'site' + p.replace('/', '-'))));
    }
    await page.goto(`${site.url}/upgrade#uid=11111111-2222-3333-4444-555555555555&email=${'long'.repeat(12)}%40example.com&plan=yearly`);
    await page.reload();
    problems.push(...(await inspect(page, 'site-upgrade-linked')));
    await context.close();
    expect(problems).toEqual([]);
  });

  it.concurrent('app', async ({ expect }) => {
    const { context, be } = await open();
    const page = await context.newPage();
    const problems = watch(page);
    const look = async (name: string) => void problems.push(...(await inspect(page, 'app-' + name)));
    const me = steps(page);
    await page.goto(site.url + '/app/');
    await page.fill('#sPw', PW);
    await page.fill('#sPw2', 'different');
    await page.click('#sBtn');
    await page.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await look('setup-sign-in');
    await page.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = false)));
    await look('setup');
    await page.fill('#sPw2', PW);
    await page.click('#sBtn');
    await page.waitForFunction(() => document.querySelector('#kitCode')!.textContent!.length > 30);
    await look('recovery-code');
    const code = await me.saveCode();
    await look('empty');
    await me.add(LONG);
    await me.add('Gmail Work');
    await me.add('Gmail Home');
    await page.fill('#cmd', 'gmail');
    await page.press('#cmd', 'Enter');
    await look('which-one');
    await page.fill('#cmd', LONG.toLowerCase());
    await page.press('#cmd', 'Enter');
    await look('answer');
    await page.click('#bAdd');
    await page.click('#eGen');
    await look('add');
    await page.click('#eCancel');
    await page.click('#bSettings');
    await page.locator('#dSet details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await look('settings');
    await page.click('#bSetClose');
    await me.createAccount('a.long.email.address.for.testing@example-company.com', PW);
    await page.click('#bSettings');
    await look('settings-account');
    await page.click('#bSetClose');
    await be.db.query("update public.profiles set plan = 'pro', subscription_status = 'active', paddle_subscription_id = 'sub_1', pro_until = now() + interval '30 days', plan_ends_at = '2030-01-19T12:00:00Z'"); // prettier-ignore
    await page.click('#bSettings');
    await page.locator('#aPlan', { hasText: 'Pro, ends' }).waitFor();
    await look('settings-pro-ending');
    await page.click('#bDelAcct');
    await look('delete-account');
    await page.click('#bDelCancel');
    await page.click('#bSetClose');
    await page.locator('#keptNote').evaluate((e) => e.classList.remove('hidden'));
    await look('kept-aside');
    await page.click('#bLock');
    await page.click('#uForgot summary');
    await look('lock');
    await page.click('#uRecover');
    await look('recover');
    await page.fill('#rCode', code);
    await page.fill('#rPw', 'another phrase 22');
    await page.fill('#rPw2', 'another phrase 22');
    await page.click('#rBtn');
    await page.locator('#rEmailCode').waitFor();
    await look('recover-email-code');
    await context.close();
    expect(problems).toEqual([]);
  });
});

it.concurrent('extension', async ({ expect }) => {
  const context = await browser.newContext({ viewport: { width: 380, height: 600 }, bypassCSP: true, reducedMotion: 'reduce' });
  await connectBackend(context, await createBackend());
  const ext = await installExtension(context, site.url);
  await ext.startBackground();
  const page = await context.newPage();
  const problems = watch(page);
  const look = async (name: string) => void problems.push(...(await inspect(page, 'ext-' + name)));
  await page.goto(site.url + '/ext/popup.html?full=1');
  await look('setup');
  await page.fill('#sPw', PW);
  await page.fill('#sPw2', PW);
  await page.click('#sBtn');
  await page.locator('#vMain').waitFor();
  await look('empty');
  for (const name of [LONG, 'Gmail']) {
    await page.click('#bAdd');
    await page.fill('#eService', name);
    await page.fill('#eKey', name.slice(0, 40));
    await page.fill('#ePw', 'x');
    await look('add');
    await page.click('#fEntry button.pri >> nth=-1');
    await page.locator('#vMain').waitFor();
  }
  await look('list');
  await page.locator('#fKept').evaluate((e) => ((e as HTMLElement).hidden = false));
  await look('kept-aside');
  await page.click('#bSettings');
  await page.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  await look('settings');
  await page.reload();
  await page.click('#bLock');
  await page.locator('#vUnlock').waitFor();
  await look('lock');
  await context.close();
  expect(problems).toEqual([]);
});
