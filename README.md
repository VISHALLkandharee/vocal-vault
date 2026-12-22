# Vocal Vault

A password manager you control by voice: the website, the web app, the Chrome extension and the server code, in one place.

| Folder       | What it is                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `core/`      | The shared code: encryption, voice matching, phishing checks, sync. The app and the extension both use it |
| `app/`       | The web app, served at `/app/`                                                                            |
| `extension/` | The Chrome extension                                                                                      |
| `site/`      | The home page, pricing and legal pages, served as they are                                                |
| `supabase/`  | The database migrations and the server functions                                                          |
| `tests/`     | The tests. `tests/legacy/` is a frozen copy of the version before this repo was rebuilt; never edit it    |
| `scripts/`   | The build                                                                                                 |

## Commands

You need Node 22 or newer. Run `npm ci` once.

| Command                   | What it does                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm run dev`             | Runs the app at http://localhost:5173/app/. It talks to the live server, so use a test account |
| `npm run check`           | Formatting, types and all tests except the browser ones                                        |
| `npm run test:browser`    | Builds everything and tests it in a real browser (`npx playwright install chromium` once)      |
| `npm run build`           | Builds the website into `dist/` and the extension into `dist-extension/`                       |
| `npm run build:extension` | Builds the extension and zips it into `release/`                                               |
| `npm run format`          | Fixes the formatting                                                                           |

## How a change goes live

1. Make the change on a branch and open a pull request. GitHub runs every test, and Vercel makes a private preview.
2. Merge it when the checks are green. Vercel runs `npm run check` again, builds and publishes. If anything fails, the current site stays up.
3. To undo a release, open the previous deployment in Vercel and choose **Instant Rollback**.

**Extension:** raise `version` in `extension/public/manifest.json`. After the merge, GitHub publishes `vocal-vault-extension-<version>.zip` under Releases.

**Server:** nothing in `supabase/` deploys by itself, on purpose, because a mistake there reaches every user at once. After review, run `npx supabase db push` for new migrations and `npx supabase functions deploy <name>` for a function.

## Rules that keep existing vaults safe

- Never change the vault format, the key derivation or the storage key names without a test showing that old data still opens. `tests/compat/` and `tests/browser/upgrade.test.ts` check this against the frozen old version.
- `/app/sw.js` must keep its address. Installed apps look for updates there.
- Never edit a migration that has run. Add a new file.
- This repository is public. Secrets live in Supabase and Vercel settings, never here. The Supabase key in `core/config.ts` is the public one.

See also [known issues](docs/known-issues.md).
