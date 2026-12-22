import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { API } from '@core';
import type { Backend } from './supabase';

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
  rewrites: { source: string; destination: string }[];
  redirects: { source: string; destination: string }[];
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.xml': 'application/xml',
  '.txt': 'text/plain', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
}; // prettier-ignore

/** Serves files the way Vercel does with this repo's vercel.json. `mounts` maps an address prefix to a folder and can be changed while running. */
export async function serve(mounts: Record<string, string>) {
  const server = createServer((req, res) => {
    let p = new URL(req.url!, 'http://x').pathname;
    const redirect = vercel.redirects.find((r) => r.source === p);
    if (redirect) return void res.writeHead(308, { Location: redirect.destination }).end();
    for (const h of vercel.headers)
      if (new RegExp('^' + h.source + '$').test(p)) for (const { key, value } of h.headers) if (key !== 'Strict-Transport-Security') res.setHeader(key, value);
    p = vercel.rewrites.find((r) => r.source === p)?.destination ?? p;
    if (p.endsWith('/')) p += 'index.html';
    const prefix = Object.keys(mounts).sort((a, b) => b.length - a.length).find((m) => p.startsWith(m)); // prettier-ignore
    let file = prefix ? path.join(mounts[prefix]!, p.slice(prefix.length)) : '';
    let status = 200;
    if (!file || !existsSync(file) || !statSync(file).isFile()) [file, status] = ['dist/404.html', 404];
    res.writeHead(status, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, mounts, close: () => server.close() };
}

/** Nothing but localhost is reachable: a request that escapes the test backend (say, while a page closes) must never get to the real server. */
export const launch = () =>
  chromium.launch({
    proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost' },
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: process.env.CHROMIUM_PATH ? ['--no-sandbox', '--headless=shell'] : [],
  });

/** Sends the page's Supabase calls to the test backend. */
export async function connectBackend(context: BrowserContext, be: Backend) {
  await context.route(API + '/**', async (route) => {
    const r = route.request();
    const res = await be.handle(new Request(r.url(), { method: r.method(), headers: await r.allHeaders(), body: r.postData() ?? undefined }));
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
}

/** Collects anything that should never happen on a page: script errors, blocked content, failed files. */
export function watch(page: Page, problems: string[] = []) {
  page.on('pageerror', (e) => problems.push('error: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push('console: ' + m.text());
  });
  return problems;
}

/** Steps a person takes in the web app. They work on the old version too: the page's ids didn't change. */
export const steps = (page: Page) => ({
  async createVault(password: string): Promise<string> {
    await page.fill('#sPw', password);
    await page.fill('#sPw2', password);
    await page.click('#sBtn');
    return this.saveCode();
  },
  async saveCode(): Promise<string> {
    await page.waitForFunction(() => document.querySelector('#kitCode')!.textContent!.length > 30, null, { timeout: 20_000 });
    const code = await page.locator('#kitCode').textContent();
    await page.check('#kitOk');
    await page.click('#kitDone');
    return code!;
  },
  async add(service: string, password = 'Pw-' + service + '-9!x') {
    await page.click('#bAdd');
    await page.fill('#eService', service);
    await page.fill('#eKey', service.toLowerCase());
    await page.fill('#ePw', password);
    await page.click('#fEntry button.pri');
    await page.locator('#dEntry').waitFor({ state: 'hidden' });
  },
  async unlock(password: string) {
    await page.fill('#uPw', password);
    await page.click('#uBtn');
    await page.locator('#scrApp').waitFor({ timeout: 20_000 });
  },
  async createAccount(email: string, password: string) {
    await page.click('#bSettings');
    await page.fill('#aEmail', email);
    await page.fill('#acctPw', password);
    await page.click('#bCreate');
    await page.locator('#acctIn').waitFor({ timeout: 20_000 });
    await page.click('#bSyncNow');
    await page.waitForFunction(() => document.querySelector('#aSync')!.textContent!.startsWith('Synced'));
    await page.click('#bSetClose');
  },
  /** emailCode: for an account vault, reads the code the server emailed (the old version asks for none). */
  async recover(code: string, password: string, emailCode?: () => string | undefined) {
    await page.click('#uForgot summary');
    await page.click('#uRecover');
    await page.fill('#rCode', code);
    await page.fill('#rPw', password);
    await page.fill('#rPw2', password);
    await page.click('#rBtn');
    if (emailCode) {
      await page.locator('#rEmailCode').waitFor({ timeout: 20_000 });
      await page.fill('#rEmailCode', emailCode()!);
      await page.click('#rBtn');
    }
    return this.saveCode();
  },
  /** Types a voice key and reads the password that comes up. */
  async ask(name: string) {
    await page.fill('#cmd', name);
    await page.press('#cmd', 'Enter');
    await page.click('#answer [data-act=reveal]');
    return page.locator('#aPw').textContent();
  },
  names: () => page.locator('#list .item').evaluateAll((items) => items.map((i) => i.querySelector('.t')!.firstChild!.textContent!).sort()),
});
