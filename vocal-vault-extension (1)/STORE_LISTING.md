# Chrome Web Store listing — copy and paste

**Name:** Vocal Vault — Voice Password Manager

**Summary (max 132 characters):**
Say a key name, you're logged in. Voice-powered password manager, encrypted on your device. No account, no tracking.

**Category:** Productivity (or Tools)

**Description:**
Logging in shouldn't mean typing. Press Alt+Shift+V on any login page, say "insta", and Vocal Vault fills your username and password.

HOW IT WORKS
• Save each account with a short voice key: "insta", "work mail", "bank".
• On a login page, press Alt+Shift+V and say the key. Done.
• Works with two-step logins (email first, then password).
• Prefer typing? Type the key instead.

BUILT TO BE SAFE
• Encrypted on your device with AES-256 and your master password. We can't see your passwords; we have no servers.
• Phishing protection: autofill only works on the website you saved. Look-alike sites get a warning, not your password.
• No access to your browsing: the extension touches a page only when you press the shortcut.
• Auto-lock, and copied passwords are cleared from the clipboard after 30 seconds.
• Encrypted backups you control.

Speaks English, Urdu, Hindi, Arabic, Spanish, French and German.

## Permission justifications (Privacy practices tab)

- **storage:** Stores the user's encrypted vault and settings locally. The unlocked key is kept in session (memory-only) storage so the user isn't asked for the master password on every login.
- **activeTab:** Fills the login form on the current tab, only after the user presses the extension shortcut or clicks Fill.
- **scripting:** Inserts the user's chosen username and password into the login form on the active tab, only when the user asks.
- **alarms:** Auto-locks the vault after inactivity and clears copied passwords after 30 seconds.
- **offscreen:** Clears the clipboard after 30 seconds. The background service worker has no page that can access the clipboard.
- **Remote code:** None. All code is in the package.

**Data usage disclosures:** Check "Authentication information" (stored locally and encrypted, never transmitted). Certify that the data is not sold, not used for unrelated purposes, and not used for creditworthiness.

**Single purpose:** Store the user's passwords encrypted on their device and fill them into login forms by voice or keyboard command.
