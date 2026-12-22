create extension if not exists pg_net;

-- Shared key for the hourly purge call. Generated and kept inside the database (Vault); never leaves it.
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'vv_purge_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'vv_purge_key', 'Auth key for the purge-accounts edge function cron call');
  end if;
end $$;

create or replace function public.purge_key_ok(k text)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select coalesce(k <> '' and k = (select decrypted_secret from vault.decrypted_secrets where name = 'vv_purge_key'), false)
$function$;
revoke execute on function public.purge_key_ok(text) from public, anon, authenticated;
grant execute on function public.purge_key_ok(text) to service_role;

-- Older clients (the Chrome extension) call this RPC. It now schedules deletion in 7 days instead of deleting at once.
-- A live subscription must be handled by the app/edge function (which stops renewal), so it still refuses those.
create or replace function public.delete_account()
 returns void language plpgsql security definer set search_path to ''
as $function$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if exists (select 1 from public.profiles p where p.id = auth.uid()
             and p.paddle_subscription_id is not null and p.subscription_status in ('active', 'trialing', 'past_due', 'paused')) then
    raise exception 'subscription_active' using errcode = 'VV409';
  end if;
  update public.profiles set delete_after = coalesce(delete_after, now() + interval '7 days') where id = auth.uid();
end $function$;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;

-- A new subscription bought while deletion is scheduled means the person wants to keep the account.
create or replace function public.apply_subscription(p_user uuid, p_customer text, p_subscription text, p_status text, p_period_end timestamp with time zone, p_occurred timestamp with time zone)
 returns boolean language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := p_user;
begin
  if uid is null then
    select id into uid from public.profiles
     where (p_subscription is not null and paddle_subscription_id = p_subscription)
        or (p_customer is not null and paddle_customer_id = p_customer)
     limit 1;
  end if;
  if uid is null then return false; end if;
  update public.profiles p set
    paddle_customer_id = coalesce(p_customer, p.paddle_customer_id),
    paddle_subscription_id = coalesce(p_subscription, p.paddle_subscription_id),
    subscription_status = p_status,
    paddle_event_at = p_occurred,
    plan = case
      when p_status in ('active', 'trialing', 'past_due') then 'pro'
      when p.trial_ends_at > now() then 'trial'
      else 'free' end,
    -- paid-through date plus a 3-day grace period for renewals that are still processing
    pro_until = case
      when p_status in ('active', 'trialing', 'past_due') then coalesce(p_period_end, now() + interval '31 days') + interval '3 days'
      else now() end,
    delete_after = case
      when p_status in ('active', 'trialing') and p_subscription is not null
           and p_subscription is distinct from p.paddle_subscription_id then null
      else p.delete_after end
  where p.id = uid and (p.paddle_event_at is null or p.paddle_event_at <= p_occurred);
  return found;
end $function$;
revoke execute on function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
