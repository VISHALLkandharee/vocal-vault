// Builds everything: `node scripts/build.mjs [web|extension]`.
//   dist/            the website, with the app under dist/app/. This is what Vercel serves.
//   dist-extension/  the unpacked Chrome extension.
import { createHash } from 'node:crypto';
import { cp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'vite';
import { generate } from './gen-elements.mjs';

const root = path.resolve(import.meta.dirname, '..');
const at = (...p) => path.join(root, ...p);
const alias = { '@core': at('core/index.ts') };
const listFiles = async (dir) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)).replaceAll('\\', '/'))
    .sort();

/** One self-contained script with a fixed name: service workers, content scripts and extension pages need that. */
const script = (entry, outDir, name, { minify = false, define = {} } = {}) =>
  build({
    root: path.dirname(entry),
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    resolve: { alias },
    define,
    build: {
      target: 'chrome116',
      outDir,
      emptyOutDir: false,
      minify,
      lib: { entry, formats: ['iife'], name: 'VocalVault', fileName: () => name },
    },
  });

async function buildWeb() {
  await rm(at('dist'), { recursive: true, force: true });
  await cp(at('site'), at('dist'), { recursive: true });
  await build({
    root: at('app'),
    configFile: false,
    base: '/app/',
    logLevel: 'warn',
    resolve: { alias },
    build: { target: ['chrome111', 'edge111', 'firefox114', 'safari16.4'], outDir: at('dist/app'), emptyOutDir: true, modulePreload: false },
  });
  // The service worker's version is a hash of every file it caches, so a release never needs a manual version bump.
  const files = await listFiles(at('dist/app'));
  const hash = createHash('sha256').update(await readFile(at('app/src/sw.ts')));
  for (const f of files) hash.update(f).update(await readFile(at('dist/app', f)));
  const define = {
    __FILES__: JSON.stringify(['./', ...files.map((f) => './' + f)]),
    __VERSION__: JSON.stringify(hash.digest('hex').slice(0, 12)),
  };
  await script(at('app/src/sw.ts'), at('dist/app'), 'sw.js', { define, minify: true });
}

async function buildExtension() {
  const out = at('dist-extension');
  await rm(out, { recursive: true, force: true });
  await cp(at('extension/public'), out, { recursive: true });
  // Not minified, so the Chrome Web Store reviewers can read it.
  await script(at('extension/src/popup/main.ts'), out, 'popup.js');
  for (const name of ['background', 'capture', 'save', 'offscreen']) await script(at(`extension/src/${name}.ts`), out, name + '.js');
}

const only = process.argv[2];
process.env.NODE_ENV = 'production';
generate();
if (only !== 'extension') await buildWeb();
if (only !== 'web') await buildExtension();
