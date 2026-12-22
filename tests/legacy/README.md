# The version before the rebuild

These files are exactly what was live on Dec 20, 2026 (web: commit 64ef755, extension: 0.5.2). The tests run them next to
the current code to prove that vaults, accounts and recovery codes made by the old version keep working.

`recover.ts` is the server's recover function from before it asked for a code from the account's email.

Don't edit them, and don't delete them while people may still have data or an open tab from that version.
