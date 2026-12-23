-- Remembers whether scheduling an account's deletion is what stopped its plan from renewing. Cancelling the deletion turns
-- renewal back on only then: someone who had already cancelled their plan themselves must not be charged again.
alter table public.profiles add column if not exists deletion_stopped_renewal boolean not null default false;
