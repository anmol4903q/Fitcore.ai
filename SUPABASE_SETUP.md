# Google sign-in for the Fitcore preview

Use the dedicated preview project `xoybetwxobzfqiwqmgcz` and the Render service `fitcore-preview`. The preview serves its own public configuration from `preview.py`. Keep the live service and its provider settings separate.

## Configure Google

1. In the [Google Auth Platform](https://console.cloud.google.com/auth/clients), create a Web application client for Fitcore Preview. If the app is in testing, add the Google accounts that will try the preview as test users.
2. Use `https://fitcore-preview.onrender.com` as the web origin and `https://xoybetwxobzfqiwqmgcz.supabase.co/auth/v1/callback` as the authorized redirect URI.
3. In [Supabase preview providers](https://supabase.com/dashboard/project/xoybetwxobzfqiwqmgcz/auth/providers), enable Google with the client ID and secret. Leave nonce checks enabled. Disable Email, Phone and anonymous sign-in. Allow new users to sign up through Google.
4. In [URL Configuration](https://supabase.com/dashboard/project/xoybetwxobzfqiwqmgcz/auth/url-configuration), set the Site URL to `https://fitcore-preview.onrender.com/app.html` and add that exact URL to the redirect allowlist. Reload Fitcore. The Google button checks provider availability without a redeploy.
5. Keep Google credentials in Supabase. Never put the client secret in the repository or browser configuration.

[Google setup guide](https://supabase.com/docs/guides/auth/social-login/auth-google) · [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow)

## Account data

For an empty project run [schema.sql](schema.sql) in the SQL editor. It creates the 12 app tables, row policies and the account creation trigger. The preview has already been migrated. Review existing accounts before migrating other environments. Password-only members lose access until a verified Google identity is available. Preserve UUIDs and never transfer records based on a matching email alone.

Supabase Auth manages the Google identity, including the email Google returns. Fitcore uses the verified UUID to store fitness records. The app tables need no password or duplicate email column. Both Flask and row policies require a Google provider and an OAuth session. Supabase signs and verifies the session. The browser holds a temporary PKCE verifier in the initiating tab and shares only the Supabase session across tabs.

## Verify

Open the preview in two tabs. Sign in with a Google test account and complete setup. Confirm the dashboard survives a refresh, sign-out reaches both tabs, and a second Google account sees its own records. Check the cancelled Google consent flow returns to a usable sign-in screen. Use synthetic fitness data during testing.
