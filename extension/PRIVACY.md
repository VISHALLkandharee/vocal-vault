# Vocal Vault Privacy Policy

_Last updated: 28 November 2026_

Vocal Vault is a password manager you control by voice. It is built so that we **cannot** see your passwords.

## What we collect

- **Without an account:** nothing. Your vault stays on your device.
- **With an account (sync):** your **email address**, your **encrypted vault**, and a **login hash**. The login hash is derived from your master password on your device and can't be turned back into it. We have no analytics and no tracking.

## What we can't see

Your saved accounts (service name, voice key, website, username, password, notes) are encrypted with AES-256-GCM **on your device**, using a key that comes from your master password. Only the encrypted result is uploaded. We never receive your master password or the key, so we can't read your vault, and neither can anyone who breaks into our servers.

## Where data is stored

- On your device: the encrypted vault, in your browser's extension storage.
- With an account: the encrypted vault and your email are stored with our database provider, Supabase (region: Mumbai, India), and are sent over HTTPS.
- While the vault is unlocked, the encryption key is held in memory only and is erased when you lock it, when it auto-locks, or when you close the browser.

## Voice

When you press the microphone, your browser's built-in speech recognition (Google's service in Chrome) turns what you say into text. Vocal Vault receives only that text and uses it to find a matching key name. Vocal Vault does not record or store audio. Say only key names, never passwords.

## Web pages

Vocal Vault reads and fills a page only when you press its shortcut or button, and only on the tab you're looking at. It does not read your browsing history or page content.

## Your control

- **Delete your account and cloud copy:** Settings → Account & sync → Delete account. This takes effect immediately.
- **Delete local data:** Settings → Erase vault, or remove the extension.
- **Take your data:** Settings → Backup (an encrypted file only you can open).

## Contact

vk@vishallkumar.com
