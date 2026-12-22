# Known issues

## An old subscription ending can switch off Pro

If someone cancels, buys Pro again, and the first subscription then ends, the database function `apply_subscription` marks them as free although the second one is paid. It should ignore the end of a subscription that is not the current one. The fix is a new migration. `tests/server/backend.test.ts` shows the problem as an expected failure; make it a normal test once it is fixed.

## A recovery code can't be used for a very large vault

The `recover` function accepts 2 MB, while a vault may be 5 MB. A 2 MB vault holds thousands of logins, so nobody is close to it.

## The extension's backup file leaves out the recovery code

A backup made in the extension opens with the master password only. Backups made in the web app include it.

## Not covered by the tests

The tests use stand-ins for Chrome's extension API, speech recognition, Supabase's hosting and Paddle. Before a big release, try by hand: load the extension in Chrome, use the microphone, sign in, and open the checkout. Safari and Firefox are not tested.
