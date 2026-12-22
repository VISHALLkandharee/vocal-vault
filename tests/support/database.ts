// A real Postgres (PGlite) with this repo's own migrations applied, plus small stand-ins for what Supabase provides.
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const MIGRATIONS = new URL('../../supabase/migrations/', import.meta.url);

const SUPABASE = `
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema extensions; create schema vault; create schema cron; create schema net;
create extension pgcrypto schema extensions;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, encrypted_password text, updated_at timestamptz);
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
create table auth.refresh_tokens (token text primary key, user_id text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
create table vault.secrets (name text, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(s text, n text, d text) returns void language sql as $$ insert into vault.secrets values (n, s) $$;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns void language sql as $$ insert into cron.job values (n, s, c) $$;
create function cron.unschedule(n text) returns void language sql as $$ delete from cron.job where jobname = n $$;
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint language sql as $$ select 1::bigint $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

async function migrated() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(SUPABASE);
  for (const f of readdirSync(MIGRATIONS).sort()) {
    const sql = readFileSync(new URL(f, MIGRATIONS), 'utf8');
    await db.exec(sql.replace(/^(create|drop) extension .*pg_(cron|net).*$/gm, '')); // Supabase-only extensions: stand-ins above
  }
  return db;
}
let template: ReturnType<typeof migrated> | undefined;
/** A fresh database. Migrations run once per test file; each call gets its own copy. */
export const createDatabase = async () => (await (template ??= migrated())).clone() as Promise<PGlite>;
export type Database = Awaited<ReturnType<typeof createDatabase>>;
