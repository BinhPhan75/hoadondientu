-- Run in a NEW dedicated Supabase project. Do not run over legacy public.users.
create table public.account_profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 username text not null unique check (username ~ '^[a-z0-9_.-]+$'),
 email text not null,
 full_name text not null,
 role text not null check (role in ('admin','accountant','user')),
 status text not null default 'active' check (status in ('active','locked')),
 created_at timestamptz not null default now(),
 expires_at timestamptz,
 check (role = 'admin' or expires_at is not null)
);
alter table public.account_profiles enable row level security;
revoke all on public.account_profiles from anon, authenticated;
grant select on public.account_profiles to authenticated;
create function public.is_account_admin() returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.account_profiles where id=auth.uid() and role='admin' and status='active' and (expires_at is null or expires_at>now()));
$$;
revoke all on function public.is_account_admin() from public;
grant execute on function public.is_account_admin() to authenticated;
create policy account_read on public.account_profiles for select to authenticated using (id=auth.uid() or public.is_account_admin());
create table public.account_renewals (
 id bigint generated always as identity primary key,
 user_id uuid not null references public.account_profiles(id),
 admin_id uuid not null references public.account_profiles(id),
 paid_amount numeric(15,0) not null check(paid_amount>0),
 days integer not null check(days between 1 and 3660),
 old_expiry timestamptz,
 new_expiry timestamptz not null,
 created_at timestamptz not null default now()
);
alter table public.account_renewals enable row level security;
revoke all on public.account_renewals from anon,authenticated;
grant select on public.account_renewals to authenticated;
create policy renewal_read on public.account_renewals for select to authenticated using (user_id=auth.uid() or public.is_account_admin());
create function public.renew_account(target uuid, duration_days integer, amount numeric) returns timestamptz language plpgsql security definer set search_path='' as $$
declare old_date timestamptz; new_date timestamptz;
begin
 if not public.is_account_admin() then raise exception 'Forbidden'; end if;
 if duration_days is null or duration_days not between 1 and 3660 or amount is null or amount<=0 or amount<>trunc(amount) then raise exception 'Invalid renewal'; end if;
 select expires_at into old_date from public.account_profiles where id=target and role<>'admin' for update;
 if not found then raise exception 'Account not found'; end if;
 new_date := greatest(coalesce(old_date,now()),now()) + make_interval(days=>duration_days);
 update public.account_profiles set expires_at=new_date where id=target;
 insert into public.account_renewals(user_id,admin_id,paid_amount,days,old_expiry,new_expiry) values(target,auth.uid(),amount,duration_days,old_date,new_date);
 return new_date;
end; $$;
revoke all on function public.renew_account(uuid,integer,numeric) from public;
grant execute on function public.renew_account(uuid,integer,numeric) to authenticated;
