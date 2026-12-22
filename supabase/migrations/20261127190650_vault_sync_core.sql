-- Vocal Vault: zero-knowledge sync. The server only ever stores the encrypted blob.

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'trial' check (plan in ('trial', 'free', 'pro')),
  trial_ends_at timestamptz not null default (now() + interval '14 days'),
  pro_until timestamptz,
  created_at timestamptz not null default now()
);

create table public.vaults (
  user_id uuid primary key references auth.users(id) on delete cascade,
  blob jsonb not null,
  version bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint blob_is_vault check (blob->>'app' = 'vocal-vault' and blob ? 'ct' and blob ? 'iv' and blob ? 'salt'),
  constraint blob_size check (pg_column_size(blob) < 5000000)
);

alter table public.profiles enable row level security;
alter table public.vaults enable row level security;

-- read your own rows only; all writes go through the functions below
create policy "read own profile" on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "read own vault" on public.vaults for select to authenticated using ((select auth.uid()) = user_id);

revoke all on public.profiles, public.vaults from anon;
revoke insert, update, delete on public.profiles, public.vaults from authenticated;
grant select on public.profiles, public.vaults to authenticated;

-- every new account gets a profile with a 14-day trial
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- can this user write to the cloud right now?
create or replace function public.has_sync(uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (p.plan = 'pro' and coalesce(p.pro_until, 'infinity'::timestamptz) > now())
        or (p.plan = 'trial' and p.trial_ends_at > now())
    from public.profiles p where p.id = uid
  ), false)
$$;

-- save with optimistic locking: p_expected = version the client merged against (0 = first upload)
create or replace function public.save_vault(p_blob jsonb, p_expected bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  v bigint;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.has_sync(uid) then raise exception 'plan_required' using errcode = 'VV402'; end if;
  if p_expected = 0 then
    insert into public.vaults (user_id, blob) values (uid, p_blob)
      on conflict (user_id) do nothing returning version into v;
  else
    update public.vaults set blob = p_blob, version = version + 1, updated_at = now()
      where user_id = uid and version = p_expected returning version into v;
  end if;
  if v is null then raise exception 'conflict' using errcode = 'VV409'; end if;
  return v;
end $$;

-- account status for the app
create or replace function public.account_status()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'plan', p.plan, 'trial_ends_at', p.trial_ends_at, 'pro_until', p.pro_until,
    'sync', public.has_sync(p.id),
    'vault_version', (select v.version from public.vaults v where v.user_id = p.id),
    'vault_updated_at', (select v.updated_at from public.vaults v where v.user_id = p.id)
  ) from public.profiles p where p.id = auth.uid()
$$;

-- users can delete their account and cloud copy themselves
create or replace function public.delete_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.has_sync(uuid) from public, anon, authenticated;
revoke execute on function public.save_vault(jsonb, bigint) from public, anon;
revoke execute on function public.account_status() from public, anon;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.save_vault(jsonb, bigint) to authenticated;
grant execute on function public.account_status() to authenticated;
grant execute on function public.delete_account() to authenticated;
