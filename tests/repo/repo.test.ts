import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { elementTypes, PAGES } from '../../scripts/gen-elements.mjs';

const read = (f: string) => readFileSync(f, 'utf8');
const SKIP = new Set(['node_modules', '.git', 'dist', 'dist-extension', 'release', '.vercel', '.temp']);
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (SKIP.has(d.name) ? [] : d.isDirectory() ? walk(`${dir}${d.name}/`) : [`${dir}${d.name}`.slice(2)]));
const tracked = walk('./');

it.each(PAGES)('%s: the element list is up to date, and every button and field is used by the code', (page, types) => {
  const html = read(page);
  expect(read(types)).toBe(elementTypes(html));
  const dir = page.startsWith('app') ? 'app/src/' : page.includes('popup') ? 'extension/src/popup/' : 'extension/src/save.ts';
  const code = tracked.filter((f) => f.startsWith(dir) && f !== types).map(read).join('\n'); // prettier-ignore
  const ids = [...html.matchAll(/<(?:button|input|select|textarea|form)\b[^>]*?\sid="([^"]+)"/g)].map((m) => m[1]!);
  expect(ids.filter((id) => !code.includes(`'${id}'`))).toEqual([]);
});

it('migrations that already ran on the live database are unchanged', () => {
  // MD5 of each file, equal to what the live database recorded. Add new migrations as new files; never edit these.
  const applied: Record<string, string> = JSON.parse(read('tests/fixtures/applied-migrations.json'));
  for (const [file, md5] of Object.entries(applied))
    expect(
      createHash('md5')
        .update(readFileSync('supabase/migrations/' + file))
        .digest('hex'),
      file,
    ).toBe(md5);
});

it('every edge function has its sign-in rule in config.toml', () => {
  const config = read('supabase/config.toml');
  for (const f of readdirSync('supabase/functions')) expect(config).toMatch(new RegExp(`\\[functions\\.${f}\\]\\nverify_jwt = (true|false)`));
});

it('contains no secrets (this repository is public)', () => {
  const secret =
    /sb_secret_|pdl_(live|sdbx)_|pdl_ntfset_\w{20}|eyJhbGciOi[\w-]{20}|-----BEGIN [A-Z ]*PRIVATE KEY|\bre_[A-Za-z0-9]{8}_\w{10}|ghp_\w{20}|sbp_\w{20}/;
  const text = tracked.filter((f) => !/\.png$/.test(f) && f !== 'tests/repo/repo.test.ts');
  expect(text.filter((f) => secret.test(read(f)))).toEqual([]);
});

it('the extension’s manifest points only at files the build makes', () => {
  const manifest = JSON.parse(read('extension/public/manifest.json'));
  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  const made = new Set([
    ...readdirSync('extension/public', { recursive: true }).map(String),
    'popup.js',
    'background.js',
    'capture.js',
    'save.js',
    'offscreen.js',
  ]);
  const wanted = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...manifest.web_accessible_resources[0].resources,
  ];
  expect(wanted.filter((f: string) => !made.has(f))).toEqual([]);
});

it('billing uses one environment throughout: test token with sandbox, live token with production', () => {
  const b = read('site/billing.js');
  const env = b.match(/env: '(\w+)'/)![1];
  const token = b.match(/clientToken: '(test|live)_/)![1];
  expect([env, token]).toEqual(env === 'production' ? ['production', 'live'] : ['sandbox', 'test']);
  expect(b.match(/pri_[a-z0-9]{26}/g)).toHaveLength(2);
});
