# Known issues

## A recovery code can't be used for a very large vault

The `recover` function accepts 2 MB, while a vault may be 5 MB. A 2 MB vault holds thousands of logins, so nobody is close to it.

## The extension's backup file leaves out the recovery code

A backup made in the extension opens with the master password only. Backups made in the web app include it.

## Recovery needs the email template to show the code

Recovering an account emails a one-time code through Supabase Auth's **Magic link** template. That template must contain `{{ .Token }}`, or the person gets a link they can't use here. Set in Supabase → Authentication → Emails → Templates.

## Not covered by the tests

The tests use stand-ins for Chrome's extension API, speech recognition, Supabase's hosting and Paddle. Before a big release, try by hand: load the extension in Chrome, use the microphone, sign in, and open the checkout. Safari and Firefox are not tested.
