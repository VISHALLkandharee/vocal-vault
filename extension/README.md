# Vocal Vault — Chrome extension (v0.5.0)

Say a key name, you're logged in. Press **Alt+Shift+V** on any login page, say "insta", and the login form fills itself.

## Install it on your computer (2 minutes)

1. Unzip `vocal-vault-extension.zip` (right-click → Extract All).
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right switch).
4. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
5. A setup tab opens: create your master password, then click **Allow microphone**.
6. Pin it: click the puzzle-piece icon in Chrome's toolbar → pin **Vocal Vault**.

Already have passwords in the web app? In the web app, open Settings → Backup → **Download encrypted backup**. Then in the extension, open Settings → Backup & restore → merge that file.

## How to use it

- **On a login page:** press `Alt+Shift+V`, say the key name ("insta", "work mail"). It fills the form and closes.
- **Two-step logins** (Google, Microsoft): the first press fills the email. Press it again on the password step.
- **First time on a site:** it asks "Use Instagram on instagram.com?" Once you confirm, it fills there instantly from then on.
- **On the wrong site:** it shows "This might be a fake site" and fills nothing unless you say so. This protects you from phishing pages.
- **It talks back:** if it didn't hear you, can't find a name, or two accounts sound alike, it asks ("Did you mean Gmail Work or Gmail Personal?") and listens again, up to twice.
- **Voice commands:** "add netflix" opens the add form; "lock" locks the vault.
- **No mic?** Type the key name in the box instead.

## Security design

| What             | How                                                                                                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encryption       | AES-256-GCM. The key is derived from your master password with PBKDF2-SHA256 (600,000 rounds)                                                                                                                                                       |
| Where data lives | `chrome.storage.local`, encrypted. With an account, the same encrypted vault syncs through Supabase; the server never sees the master password or the key                                                                                           |
| Account login    | Uses a hash derived from the master password (PBKDF2-SHA256 600k, salted with the email), not the password itself                                                                                                                                   |
| Sync conflicts   | Edits from different devices merge per account (newest edit wins); deletions sync too                                                                                                                                                               |
| While unlocked   | The key is kept in `chrome.storage.session`: in memory only, never written to disk, not readable by websites, wiped when Chrome closes                                                                                                              |
| Auto-lock        | After 15 minutes idle by default (changeable)                                                                                                                                                                                                       |
| Clipboard        | Copied passwords are overwritten after 30 seconds                                                                                                                                                                                                   |
| Site permissions | **None by default.** "Offer to save new logins" is opt-in and asks for https access only then. Without it, The extension can only touch the tab you're on, and only at the moment you press the shortcut (`activeTab`). It can't read your browsing |
| Phishing         | Autofill only runs on the domain saved for that account. It warns on http pages and on look-alike domains                                                                                                                                           |
| Wrong passwords  | After 3 wrong master-password attempts, it makes you wait, longer each time (up to 5 minutes)                                                                                                                                                       |
| Voice            | Chrome's speech service receives only what you say (the key name). Never say a password                                                                                                                                                             |

## Files

| File                  | Purpose                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `manifest.json`       | Extension config (Manifest V3), permissions, shortcut                                     |
| `core.js`             | Encryption, voice matching, phishing checks, form filling — shared logic                  |
| `popup.html/.css/.js` | The whole UI (also opens as a full tab for setup, microphone and import)                  |
| `sync.js`             | Accounts and encrypted sync (Supabase)                                                    |
| `background.js`       | Auto-lock timer, background sync every 5 minutes, clipboard clearing, first-run setup tab |
| `capture.js`          | Opt-in: notices login-form submits and asks the background whether to offer saving        |
| `save.html/.css/.js`  | The small "Save this login?" card shown on the page                                       |
| `offscreen.html/.js`  | Clears the clipboard (the background worker has no page of its own)                       |

## Publish to the Chrome Web Store

1. Pay the one-time $5 developer fee at https://chrome.google.com/webstore/devconsole
2. Click **New item** and upload the zip. `manifest.json` must be at the top level of the zip.
3. Copy the listing text and permission justifications from `STORE_LISTING.md`.
4. Host `PRIVACY.md` on your site (for example as vocal-vault-lac.vercel.app/privacy) and paste that link into the privacy field.
5. Add 1–5 screenshots at 1280×800 and a 440×280 promo tile.
6. Submit. Review usually takes a few days. Password managers can get extra scrutiny, and the permission justifications are what reviewers check.

## Known limits (v0.1)

- "Save this login?" works on https sites only, and on two-step logins that use separate pages it may not catch the username (you can add it afterwards with Edit).
- Logins inside cross-site iframes (some banks, embedded sign-ins) can't be filled. Use Copy.
