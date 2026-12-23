# Known issues

## A recovery code can't be used for a very large vault

The `recover` function accepts 2 MB, while a vault may be 5 MB. A 2 MB vault holds thousands of logins, so nobody is close to it.

## The extension's backup file leaves out the recovery code

A backup made in the extension opens with the master password only. Backups made in the web app include it.

## Recovery needs the email template to show the code

Recovering an account emails a one-time code through Supabase Auth's **Magic link** template. That template must contain `{{ .Token }}`, or the person gets a link they can't use here. Set in Supabase → Authentication → Emails → Templates.

Publish the website before deploying the `recover` function: the new app works with both versions of the function, the old app only with the old one. To go back to the older website, put the older function back first.

Someone who can't read the email address on their account can't recover it, even with their recovery code.

## Not covered by the tests

The tests use stand-ins for Chrome's extension API, speech recognition, Supabase's hosting and Paddle. Before a big release, try by hand: load the extension in Chrome, use the microphone, sign in, and open the checkout. Safari and Firefox are not tested.

## The plan's end date needs the server first

"Pro, ends Jan 19" comes from `profiles.plan_ends_at`. Apply the migration `plan_ends_at`, then deploy the `paddle-webhook` function, then publish the website. Each step works with the older version of the others; until all three are done the app just says "Pro". A plan cancelled before that shows its date after Paddle's next event for it.
