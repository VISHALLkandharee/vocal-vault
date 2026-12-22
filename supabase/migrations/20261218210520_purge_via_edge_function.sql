create or replace function public.run_account_purge()
 returns bigint language sql security definer set search_path to ''
as $function$
  select net.http_post(
    url := 'https://qffxuparxtkswyylitmo.supabase.co/functions/v1/purge-accounts',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-purge-key', (select decrypted_secret from vault.decrypted_secrets where name = 'vv_purge_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$function$;
revoke execute on function public.run_account_purge() from public, anon, authenticated;

select cron.unschedule('vv-purge-deleted-accounts');
select cron.schedule('vv-purge-deleted-accounts', '17 * * * *', $$select public.run_account_purge()$$);
-- The old SQL-only purge could delete an account without ending its Paddle subscription.
drop function if exists public.purge_deleted_accounts();
