-- Tiny read-only function hit by a scheduled GitHub Action so the free-tier project isn't paused for inactivity.
create or replace function public.ping() returns text language sql stable security invoker set search_path = '' as $$ select 'ok'::text $$;
revoke execute on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
