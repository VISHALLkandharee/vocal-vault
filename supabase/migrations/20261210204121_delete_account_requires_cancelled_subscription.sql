-- A paying user must cancel first, otherwise Paddle would keep billing a deleted account.
create or replace function public.delete_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if exists (select 1 from public.profiles p where p.id = auth.uid()
             and p.paddle_subscription_id is not null and p.subscription_status in ('active', 'trialing', 'past_due', 'paused')) then
    raise exception 'subscription_active' using errcode = 'VV409';
  end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
