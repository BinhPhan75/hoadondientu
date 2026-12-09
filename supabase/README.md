# Dedicated account project

1. Create a new Supabase project, disable public signups in Authentication settings.
2. Run account_schema.sql in SQL Editor once on the new project.
3. Create the first admin in Authentication > Users with confirmed email admin@hoadondientu.vn and a strong unique password. Then run:
```sql
insert into public.account_profiles(id,username,email,full_name,role,status)
select id,'admin',email,'Quản trị viên','admin','active' from auth.users where email='admin@hoadondientu.vn';
```
4. Deploy Edge Function account-admin from supabase/functions/account-admin/index.ts (Supabase CLI: supabase functions deploy account-admin --project-ref YOUR_PROJECT_REF). Keep JWT verification enabled. Never expose service role key in frontend.
5. Configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in deployment. Redeploy only after validation. Username login maps to username@hoadondientu.vn; the optional profile email is contact information, not an alternate login.
6. Old sample accounts are not migrated. Recreate real accounts with new passwords; rotate any previously exposed passwords.

Renewal is manual: admin confirms funds received and records VND amount and duration. The database extends from the later of current expiration and now, records an audit row, and preserves manual lock status. No automatic payment integration.

Acceptance checks before merging: create admin, create 1-day user, login, refresh, expire via SQL in test project, verify rejection and existing session UI revalidation, renew with positive amount, check audit, verify locked account remains locked, verify non-admin cannot create/update/renew, verify invoice functions and PMKT integration.

Known limitation: frontend account gate is not a server-side authorization barrier for existing invoice proxy endpoints. Before commercial enforcement, add verified access token checks and active account checks to all applicable server routes, preserving separately authenticated PMKT integrations. Remember-me behavior also requires end-to-end verification.
