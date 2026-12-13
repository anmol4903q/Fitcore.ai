# Fitcore.ai Supabase setup

## Connect the app

1. Create or open the Supabase project that will hold the app’s users and fitness records.
2. In its SQL Editor, run the complete [schema.sql](schema.sql) file as the project administrator. Use the same file for a fresh database or one that used the earlier Fitcore UUID schema. It creates the app tables, account ownership policies, and Auth trigger in a single transaction. It can be run again.
3. The browser and Flask read [public-config.json](public-config.json). It contains the Supabase project URL, its **publishable** key and the Render API URL. For your own deployment, change those three public settings. Flask also accepts the environment overrides `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Use a key from the same project when overriding the URL. Keep database passwords, service-role keys and Groq keys in server-side secret storage.
4. In Authentication, enable the Email provider. If you enable **Confirm email**, registration waits for the confirmation link. Configure email delivery for the addresses you plan to use.
5. In Authentication → URL Configuration, set **Site URL** to `https://anmol4903q.github.io/Fitcore.ai/app.html`. Add all three redirect URLs below. For another deployment or local development, use its public base URL or localhost origin and port.

```text
https://anmol4903q.github.io/Fitcore.ai/app.html?page=auth.html
https://anmol4903q.github.io/Fitcore.ai/app.html?page=auth.html&setup=1
https://anmol4903q.github.io/Fitcore.ai/app.html?page=auth.html&recovery=1
```

To enable **Continue with Google**, register a web OAuth client with Google, add the Supabase project’s OAuth callback as an authorized redirect URI, and enter the Google client ID and secret under Supabase Authentication → Providers → Google. The usual Google callback is `https://<project-ref>.supabase.co/auth/v1/callback`. Use the callback shown by your Supabase project. [Google OAuth setup](https://supabase.com/docs/guides/auth/social-login/auth-google) · [Redirect configuration](https://supabase.com/docs/guides/auth/redirect-urls)

## Existing accounts and records

The identity for every private table is the Auth user’s UUID. The SQL creates a matching `public.users` row for each Auth user and for future signups. The authenticated API syncs display metadata after sign-in. Existing rows and their child records retain their IDs. Email can repeat in the public metadata table because Supabase Auth verifies account identity. [Supabase user management](https://supabase.com/docs/guides/auth/managing-user-data)

On a database upgraded from the earlier Fitcore setup, this query counts public user rows with no matching Auth account.

```sql
SELECT count(*) AS unmatched_legacy_users
FROM public.users AS p
LEFT JOIN auth.users AS a ON a.id = p.id
WHERE a.id IS NULL;
```

Unmatched rows remain private and are preserved for manual review. The foreign key applies to new identities immediately. When all historical rows have been resolved with evidence of ownership, rerun the schema to validate the foreign key across the whole table. The migration makes no email-based identity matches. Custom databases that used text or guest IDs require a separate, reviewed migration.

## Verify setup

Register two test accounts, A and B. If confirmations are enabled, follow A’s email link and finish profile setup. Save a profile change and an entry as A. Sign out and sign in as B in the same browser. B should see B’s own records. Sign back in as A and check the saved change. Then request a password reset, use the link to set a new password, and verify that you can sign in with it. These checks cover both the provider configuration and the app’s ownership rules. [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
