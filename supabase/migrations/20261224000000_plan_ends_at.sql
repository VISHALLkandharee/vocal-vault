-- When a cancelled plan ends, so the app can say "Pro, ends Jan 19" instead of only "Pro".
-- Paddle announces a planned cancellation in the subscription's events; null means the plan renews.
alter table public.profiles add column if not exists plan_ends_at timestamptz;

-- Same function as before plus p_ends_at. It has a default, so the webhook deployed before this change keeps working.
drop function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz);
create function public.apply_subscription(p_user uuid, p_customer text, p_subscription text, p_status text, p_period_end timestamp with time zone, p_occurred timestamp with time zone, p_ends_at timestamp with time zone default null)
 returns boolean language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := p_user;
  live boolean := p_status in ('active', 'trialing', 'past_due');
  current_sub text;
begin
  if uid is null then
    select id into uid from public.profiles
     where (p_subscription is not null and paddle_subscription_id = p_subscription)
        or (p_customer is not null and paddle_customer_id = p_customer)
     limit 1;
  end if;
  if uid is null then return false; end if;
  select paddle_subscription_id into current_sub from public.profiles where id = uid;
  if not found then return false; end if;
  if not live and p_subscription is not null and current_sub is not null and p_subscription <> current_sub then
    return true; -- the end of a subscription that is no longer the current one: nothing to change
  end if;
  update public.profiles p set
    paddle_customer_id = coalesce(p_customer, p.paddle_customer_id),
    paddle_subscription_id = coalesce(p_subscription, p.paddle_subscription_id),
    subscription_status = p_status,
    paddle_event_at = p_occurred,
    plan_ends_at = case when live then p_ends_at end,
    plan = case
      when live then 'pro'
      when p.trial_ends_at > now() then 'trial'
      else 'free' end,
    -- paid-through date plus a 3-day grace period for renewals that are still processing
    pro_until = case
      when live then coalesce(p_period_end, now() + interval '31 days') + interval '3 days'
      else now() end,
    delete_after = case
      when p_status in ('active', 'trialing') and p_subscription is not null
           and p_subscription is distinct from p.paddle_subscription_id then null
      else p.delete_after end
  where p.id = uid and (p.paddle_event_at is null or p.paddle_event_at <= p_occurred);
  return found;
end $function$;
revoke execute on function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz, timestamptz) to service_role;

create or replace function public.account_status()
 returns json language sql stable security definer set search_path to ''
as $function$
  select json_build_object(
    'plan', p.plan, 'trial_ends_at', p.trial_ends_at, 'pro_until', p.pro_until,
    'sync', public.has_sync(p.id),
    'subscription_status', p.subscription_status,
    'has_subscription', p.paddle_subscription_id is not null,
    'plan_ends_at', p.plan_ends_at,
    'delete_after', p.delete_after,
    'vault_version', (select v.version from public.vaults v where v.user_id = p.id),
    'vault_updated_at', (select v.updated_at from public.vaults v where v.user_id = p.id)
  ) from public.profiles p where p.id = auth.uid()
$function$;
