drop extension if exists pg_net;
create extension pg_net schema extensions;
comment on table public.recovery is 'Recovery-code data: wrapped keys and a verifier only. No client access except via set_recovery/get_recovery; RLS on with no policies on purpose.';