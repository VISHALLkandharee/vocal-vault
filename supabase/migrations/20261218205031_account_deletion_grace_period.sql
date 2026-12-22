-- Delete account now schedules deletion 7 days out; a cron job purges due accounts.
alter table public.profiles add column if not exists delete_after timestamptz;
create index if not exists profiles_delete_after_idx on public.profiles (delete_after) where delete_after is not null;

create or replace function public.account_status()
 returns json language sql stable security definer set search_path to ''
as $function$
  select json_build_object(
    'plan', p.plan, 'trial_ends_at', p.trial_ends_at, 'pro_until', p.pro_until,
    'sync', public.has_sync(p.id),
    'subscription_status', p.subscription_status,
    'has_subscription', p.paddle_subscription_id is not null,
    'delete_after', p.delete_after,
    'vault_version', (select v.version from public.vaults v where v.user_id = p.id),
    'vault_updated_at', (select v.updated_at from public.vaults v where v.user_id = p.id)
  ) from public.profiles p where p.id = auth.uid()
$function$;

-- Immediate self-delete is no longer offered to clients; deletion goes through the grace period.
revoke execute on function public.delete_account() from authenticated, anon, public;

create or replace function public.purge_deleted_accounts()
 returns integer language plpgsql security definer set search_path to ''
as $function$
declare n integer;
begin
  -- profiles and vaults rows go with the user (ON DELETE CASCADE)
  delete from auth.users u using public.profiles p
   where p.id = u.id and p.delete_after is not null and p.delete_after <= now();
  get diagnostics n = row_count;
  return n;
end $function$;
revoke execute on function public.purge_deleted_accounts() from authenticated, anon, public;

create extension if not exists pg_cron;
select cron.schedule('vv-purge-deleted-accounts', '17 * * * *', $$select public.purge_deleted_accounts()$$);
