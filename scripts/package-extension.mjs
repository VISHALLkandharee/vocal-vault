// Zips dist-extension/ as release/vocal-vault-extension-<version>.zip, ready for the Chrome Web Store (manifest.json at the top level).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'dist-extension/manifest.json'), 'utf8'));
const zip = path.join(root, `release/vocal-vault-extension-${version}.zip`);
mkdirSync(path.dirname(zip), { recursive: true });
rmSync(zip, { force: true });
execFileSync('zip', ['-r', '-q', '-X', zip, '.'], { cwd: path.join(root, 'dist-extension'), stdio: 'inherit' });
console.log(path.relative(root, zip));
