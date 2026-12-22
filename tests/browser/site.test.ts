import type { Browser } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { launch, serve, watch } from '../support/browser';

let browser: Browser;
let site: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  browser = await launch();
  site = await serve({ '/': 'dist' });
});
afterAll(async () => {
  await browser.close();
  site.close();
});

const PAGES = [
  '/',
  '/terms',
  '/terms.html',
  '/privacy',
  '/privacy.html',
  '/refund',
  '/refund.html',
  '/upgrade',
  '/upgrade.html',
  '/app/',
  '/app',
  '/app/index.html',
];
it.each(PAGES)('%s opens without errors', async (path) => {
  const page = await browser.newPage();
  const problems = watch(page);
  expect((await page.goto(site.url + path))!.status()).toBe(200);
  expect(await page.title()).toContain('Vocal Vault');
  expect(problems).toEqual([]);
  await page.close();
});
it('every link on every page leads somewhere', async () => {
  const page = await browser.newPage();
  const links = new Set<string>();
  for (const p of PAGES) {
    await page.goto(site.url + p);
    for (const l of await page.locator('a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) if (l.startsWith(site.url)) links.add(l);
  }
  expect(links.size).toBeGreaterThan(5);
  for (const l of links) expect((await fetch(l)).status, l).toBe(200);
  await page.close();
});
it('an unknown address shows the 404 page', async () => expect((await fetch(site.url + '/nope')).status).toBe(404));

it.each(['yearly', 'monthly'] as const)('checkout opens with the %s price and the right account', async (plan) => {
  const page = await browser.newPage();
  await page.route('https://cdn.paddle.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: 'window.Paddle={Environment:{set:(e)=>window.env=e},Initialize:(o)=>window.init=o,Checkout:{open:(o)=>window.opened=o}}',
    }),
  );
  const uid = '11111111-2222-3333-4444-555555555555';
  await page.goto(`${site.url}/upgrade.html#uid=${uid}&email=a%40b.com&plan=${plan}`);
  await page.click('#bGo');
  await page.waitForFunction('window.opened');
  const billing = (await page.evaluate('window.VV_BILLING')) as { prices: Record<string, string>; clientToken: string };
  expect(await page.evaluate('window.opened')).toMatchObject({
    items: [{ priceId: billing.prices[plan], quantity: 1 }],
    customer: { email: 'a@b.com' },
    customData: { user_id: uid },
  });
  await page.close();
});
