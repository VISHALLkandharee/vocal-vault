-- Recovery codes. The server stores only:
--   wk: the vault key wrapped with a key derived from the recovery code (unreadable without the code)
--   wr: that recovery key wrapped with the vault key (so a password change can rewrap without a new code)
--   verifier: SHA-256 of a separate value derived from the code (proves possession; reveals nothing)
-- The server can never decrypt a vault.
create table if not exists public.recovery (
  user_id uuid primary key references auth.users(id) on delete cascade,
  salt text not null check (length(salt) between 16 and 64),
  wk jsonb not null,
  wr jsonb not null,
  verifier text not null check (verifier ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);
alter table public.recovery enable row level security;
revoke all on public.recovery from anon, authenticated;

create or replace function public.vv_valid_wrap(j jsonb) returns boolean language sql immutable set search_path to '' as $$
  select jsonb_typeof(j) = 'object' and jsonb_typeof(j->'iv') = 'string' and jsonb_typeof(j->'ct') = 'string'
     and length(j->>'iv') between 8 and 64 and length(j->>'ct') between 16 and 256
$$;

create or replace function public.set_recovery(p_salt text, p_wk jsonb, p_wr jsonb, p_verifier text)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not (public.vv_valid_wrap(p_wk) and public.vv_valid_wrap(p_wr)) then raise exception 'bad_recovery' using errcode = '22023'; end if;
  insert into public.recovery (user_id, salt, wk, wr, verifier, updated_at)
  values (auth.uid(), p_salt, p_wk, p_wr, p_verifier, now())
  on conflict (user_id) do update set salt = excluded.salt, wk = excluded.wk, wr = excluded.wr, verifier = excluded.verifier, updated_at = now();
end $$;

create or replace function public.get_recovery()
 returns json language sql stable security definer set search_path to '' as $$
  select json_build_object('salt', r.salt, 'wk', r.wk, 'wr', r.wr, 'ver', r.verifier, 'at', r.updated_at)
    from public.recovery r where r.user_id = auth.uid()
$$;

-- Used only by the recover edge function (service role).
create or replace function public.recovery_lookup(p_email text, p_verifier text)
 returns json language sql stable security definer set search_path to '' as $$
  select json_build_object('user_id', u.id, 'salt', r.salt, 'wk', r.wk,
           'blob', v.blob, 'version', v.version)
    from auth.users u
    join public.recovery r on r.user_id = u.id
    left join public.vaults v on v.user_id = u.id
   where lower(u.email) = lower(p_email) and r.verifier = p_verifier
   limit 1
$$;

-- One transaction: new vault (re-encrypted on the device), new sign-in password hash, new recovery code, all old sessions ended.
create or replace function public.recovery_finish(p_user uuid, p_verifier_old text, p_auth_hash text, p_blob jsonb, p_expected bigint,
                                                  p_salt text, p_wk jsonb, p_wr jsonb, p_verifier text)
 returns bigint language plpgsql security definer set search_path to '' as $$
declare v bigint;
begin
  if not exists (select 1 from public.recovery where user_id = p_user and verifier = p_verifier_old) then
    raise exception 'recovery_failed' using errcode = 'VV401';
  end if;
  if p_auth_hash !~ '^[0-9a-f]{64}$' then raise exception 'bad_request' using errcode = '22023'; end if;
  if not (public.vv_valid_wrap(p_wk) and public.vv_valid_wrap(p_wr)) or p_verifier !~ '^[0-9a-f]{64}$' then
    raise exception 'bad_recovery' using errcode = '22023';
  end if;
  if p_expected >= 1 then
    update public.vaults set blob = p_blob, version = version + 1, updated_at = now()
     where user_id = p_user and version = p_expected returning version into v;
    if v is null then raise exception 'conflict' using errcode = 'VV409'; end if;
  end if;
  update auth.users set encrypted_password = extensions.crypt(p_auth_hash, extensions.gen_salt('bf', 10)), updated_at = now()
   where id = p_user;
  update public.recovery set salt = p_salt, wk = p_wk, wr = p_wr, verifier = p_verifier, updated_at = now() where user_id = p_user;
  delete from auth.refresh_tokens where user_id = p_user::text;
  delete from auth.sessions where user_id = p_user;
  return coalesce(v, 0);
end $$;

revoke execute on function public.vv_valid_wrap(jsonb) from public, anon, authenticated;
revoke execute on function public.set_recovery(text, jsonb, jsonb, text) from public, anon;
grant execute on function public.set_recovery(text, jsonb, jsonb, text) to authenticated;
revoke execute on function public.get_recovery() from public, anon;
grant execute on function public.get_recovery() to authenticated;
revoke execute on function public.recovery_lookup(text, text) from public, anon, authenticated;
revoke execute on function public.recovery_finish(uuid, text, text, jsonb, bigint, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.recovery_lookup(text, text) to service_role;
grant execute on function public.recovery_finish(uuid, text, text, jsonb, bigint, text, jsonb, jsonb, text) to service_role;
