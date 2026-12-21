# Google sign-in for the Fitcore preview

Use the dedicated preview project `xoybetwxobzfqiwqmgcz` and the Render service `fitcore-preview`. The preview serves its own public configuration from `preview.py`. Keep the live service and its provider settings separate.

## Configure Google

1. In the [Google Auth Platform](https://console.cloud.google.com/auth/clients), create a Web application client for Fitcore Preview. If the app is in testing, add the Google accounts that will try the preview as test users.
2. Use `https://fitcore-preview.onrender.com` as the web origin and `https://xoybetwxobzfqiwqmgcz.supabase.co/auth/v1/callback` as the authorized redirect URI.
3. In [Supabase preview providers](https://supabase.com/dashboard/project/xoybetwxobzfqiwqmgcz/auth/providers), enable Google with the client ID and secret. Leave nonce checks enabled. Disable Email, Phone and anonymous sign-in. Allow new users to sign up through Google.
4. In [URL Configuration](https://supabase.com/dashboard/project/xoybetwxobzfqiwqmgcz/auth/url-configuration), set the Site URL to `https://fitcore-preview.onrender.com/app.html` and add that exact URL to the redirect allowlist. Reload Fitcore. The Google button checks provider availability without a redeploy.
5. Keep Google credentials in Supabase. Never put the client secret in the repository or browser configuration.

[Google setup guide](https://supabase.com/docs/guides/auth/social-login/auth-google) · [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow)

## Production sign-in

Use the production Supabase project referenced by `public-config.json`. Keep only Google enabled under **Authentication → Sign In / Providers**. Allow Google signup. For GitHub Pages, use the exact return URL `https://anmol4903q.github.io/Fitcore.ai/app.html` in the Supabase redirect allowlist. Google must redirect to the production project's own `/auth/v1/callback` URL. Check the deployed sign-in screen and a complete return to FitCore with a separate Google test account.

## Account data

For an empty project run [schema.sql](schema.sql) in the SQL editor. It creates the 12 app tables, row policies and the account creation trigger. The preview has already been migrated. Review existing accounts before migrating other environments. Password-only members lose access until a verified Google identity is available. Preserve UUIDs and never transfer records based on a matching email alone.

Supabase Auth manages the Google identity, including the email Google returns. Fitcore uses the verified UUID to store fitness records. The app tables need no password or duplicate email column. Both Flask and row policies require a Google identity and an OAuth session. A prior email account can keep its ID if Supabase links a verified Google identity. Password, recovery and email code sessions remain blocked even for a linked account. Supabase signs and verifies the session. The browser keeps a temporary PKCE verifier, return route and accepted policy version in the initiating tab. It shares the Supabase session and a light or dark preference across tabs.

## Account removal

The end of [schema.sql](schema.sql) defines the authenticated `fitcore_delete_account` operation. Keep `fitcore_private` outside exposed schemas. Its restricted helper checks the typed confirmation, Google provider, OAuth method, active session and expected user. It deletes only the caller’s Auth row. The database cascades that deletion to sessions and account records. Keep every account-owned table linked by a cascading foreign key. Review any new storage buckets separately.

Run [tests/delete-account.sql](tests/delete-account.sql) as one transaction in an isolated test database after applying the schema. It creates disposable users, simulates the authenticated role and checks rejection paths, deletion across all app tables and preservation of a second user. It rolls back at the end.

Run [tests/clear-chat.sql](tests/clear-chat.sql) and [tests/google-access.sql](tests/google-access.sql) separately in the isolated test database. Each test rolls back its own fixtures. They cover deletion of earlier chat copies, Google access and ownership, rest days and food and water retries.

## Verify

Open the preview in two tabs. Sign in with a Google test account and complete setup. Confirm the dashboard survives a refresh, sign-out reaches both tabs, and a second Google account sees its own records. Check the cancelled Google consent flow returns to a usable sign-in screen. Use synthetic fitness data during testing.
