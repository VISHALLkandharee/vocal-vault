-- Billing via Paddle (merchant of record). Only the server (service role) can change a plan.
alter table public.profiles
  add column paddle_customer_id text,
  add column paddle_subscription_id text,
  add column subscription_status text,
  add column paddle_event_at timestamptz;
create index profiles_paddle_sub_idx on public.profiles (paddle_subscription_id);
create index profiles_paddle_cust_idx on public.profiles (paddle_customer_id);

-- Called by the paddle-webhook edge function. Ignores events older than the last one applied.
create or replace function public.apply_subscription(
  p_user uuid, p_customer text, p_subscription text, p_status text, p_period_end timestamptz, p_occurred timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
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
      else now() end
  where p.id = uid and (p.paddle_event_at is null or p.paddle_event_at <= p_occurred);
  return found;
end $$;
revoke execute on function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_subscription(uuid, text, text, text, timestamptz, timestamptz) to service_role;

-- account status now also says whether a paid subscription exists (for "Manage subscription")
create or replace function public.account_status()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'plan', p.plan, 'trial_ends_at', p.trial_ends_at, 'pro_until', p.pro_until,
    'sync', public.has_sync(p.id),
    'subscription_status', p.subscription_status,
    'has_subscription', p.paddle_subscription_id is not null,
    'vault_version', (select v.version from public.vaults v where v.user_id = p.id),
    'vault_updated_at', (select v.updated_at from public.vaults v where v.user_id = p.id)
  ) from public.profiles p where p.id = auth.uid()
$$;
revoke execute on function public.account_status() from public, anon;
grant execute on function public.account_status() to authenticated;
