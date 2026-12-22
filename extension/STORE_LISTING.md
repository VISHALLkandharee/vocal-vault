# Chrome Web Store listing — copy and paste

**Name:** Vocal Vault — Voice Password Manager

**Summary (max 132 characters):**
Say a key name, you're logged in. Voice password manager with end-to-end encrypted sync across your devices.

**Category:** Productivity (or Tools)

**Description:**
Logging in shouldn't mean typing. Press Alt+Shift+V on any login page, say "insta", and Vocal Vault fills your username and password.

HOW IT WORKS
• Save each account with a short voice key: "insta", "work mail", "bank".
• On a login page, press Alt+Shift+V and say the key. Done.
• Works with two-step logins (email first, then password).
• It talks back: if it didn't catch you, or two accounts sound alike, it asks and listens again.
• Prefer typing? Type the key instead.

BUILT TO BE SAFE
• End-to-end encrypted: everything is locked on your device with AES-256 and your master password before it syncs. We can't see your passwords.
• Optional account syncs your vault across your devices and the Vocal Vault web app. 14-day free Pro trial.
• Phishing protection: autofill only works on the website you saved. Look-alike sites get a warning, not your password.
• No access to your browsing: the extension touches a page only when you press the shortcut.
• Optional: offers to save logins as you sign in (off until you turn it on).
• Auto-lock, and copied passwords are cleared from the clipboard after 30 seconds.
• Encrypted backups you control.

Speaks English, Urdu, Hindi, Arabic, Spanish, French and German.

## Permission justifications (Privacy practices tab)

- **storage:** Stores the user's encrypted vault and settings locally. The unlocked key is kept in session (memory-only) storage so the user isn't asked for the master password on every login.
- **activeTab:** Fills the login form on the current tab, only after the user presses the extension shortcut or clicks Fill.
- **scripting:** Inserts the user's chosen username and password into the login form on the active tab, only when the user asks.
- **alarms:** Auto-locks the vault after inactivity and clears copied passwords after 30 seconds.
- **Optional host permission (`https://*/*`):** Off by default. Requested only if the user turns on "Offer to save new logins". It lets the extension notice when the user submits a login form, so it can offer to save that login into their encrypted vault. Captured details stay inside the extension and are discarded after 3 minutes if not saved.
- **offscreen:** Clears the clipboard after 30 seconds. The background service worker has no page that can access the clipboard.
- **tts:** Speaks short answers out loud, such as "Did you mean Gmail Work or Gmail Personal?". It never speaks a password.
- **Remote code:** None. All code is in the package. The extension only connects to its own sync server (Supabase) to upload and download the user's already-encrypted vault.

**Data usage disclosures:** Check "Personally identifiable information" (the email address, only if the user creates an account) and "Authentication information" (end-to-end encrypted before upload; the developer can't decrypt it). Certify that the data is not sold, not used for unrelated purposes, and not used for creditworthiness.

**Single purpose:** Store the user's passwords encrypted on their device and fill them into login forms by voice or keyboard command.
