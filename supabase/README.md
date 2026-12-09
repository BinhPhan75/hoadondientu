# Authentication only

Use a dedicated Supabase Auth project. Disable public signups. Create administrator(s) in Authentication > Users. Set the following server-controlled app_metadata using SQL Editor, substituting the actual UUID from Authentication (never store account identifiers or credentials in source):
```sql
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) ||
  jsonb_build_object('role','admin','status','active','username','admin','expires_at',null)
where id = 'YOUR_AUTH_USER_UUID'::uuid;
```
Never grant admin based merely on being an Auth user or on user_metadata. No custom public tables or Edge Function are required. Existing Auth users without explicit active app_metadata are denied; migrate their metadata explicitly if needed. Old public tables are not deleted automatically.

Vercel: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (server only). New users are created through the protected backend and stored in Auth. Renewal requires manual payment confirmation and preserves lock status; only the latest renewal is stored in app_metadata (not a complete audit history). Concurrent renewals are not transactional. Username resolution currently enumerates Auth users; use email directly for larger deployments. Before commercial use add distributed login rate limits and server-side authorization to existing invoice routes. Verify login, lock, expiry, renew, non-admin denial, and PMKT integration.