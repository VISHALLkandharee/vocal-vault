// The whole backend in memory: this repo's database and edge functions, with sign-in and Paddle played by small fakes.
import { readFileSync } from 'node:fs';
import { API } from '@core';
import { createDatabase } from './database';
import { callFunction, useDatabase } from './supabase-js';

type Handler = (req: Request) => Response | Promise<Response>;
const SECRETS: Record<string, string> = {
  SUPABASE_URL: API,
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  SUPABASE_ANON_KEY: 'anon',
  PADDLE_API_KEY: 'pdl_test',
  PADDLE_ENV: 'sandbox',
  PADDLE_WEBHOOK_SECRET: 'whsec_test',
};
const config = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
const needsJwt = (name: string) => config.split(`[functions.${name}]`)[1]!.match(/verify_jwt = (true|false)/)![1] === 'true';

/** Plus "legacy": the recover function as it was before recovery asked for a code from the account's email. */
const FUNCTIONS = import.meta.glob(['../../supabase/functions/*/index.ts', '../legacy/recover.ts']);

const handlers = new Map<string, Handler>();
async function loadFunctions() {
  if (handlers.size) return;
  let served: Handler | undefined;
  Object.assign(globalThis, { Deno: { env: { get: (k: string) => SECRETS[k] }, serve: (h: Handler) => void (served = h) } });
  for (const [file, load] of Object.entries(FUNCTIONS)) {
    served = undefined;
    await load();
    if (served) handlers.set(file.split('/').at(-2)!, served); // paddle-webhook only serves when run by Deno
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

export async function createBackend() {
  const db = await createDatabase();
  useDatabase(db);
  await loadFunctions();
  /** Set to make requests fail or wait: called first for every request. */
  const hooks: { before?: (path: string, body: any) => Promise<Response | void> | Response | void; oldRecover?: boolean } = {};
  /** The last one-time code emailed to each address, as Supabase Auth would send it. */
  const mail = new Map<string, string>();
  const paddle = { subscriptions: new Map<string, { status: string; scheduled_change: { action: string } | null }>(), calls: [] as string[] };

  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
  const checkPassword = (email: string, password: string) =>
    one<{ id: string }>('select id from auth.users where email = $1 and encrypted_password = extensions.crypt($2, encrypted_password)', [email, password]);
  async function session(sub: string) {
    const s = await one<{ id: string }>('insert into auth.sessions (user_id) values ($1) returning id', [sub]);
    const refresh = crypto.randomUUID();
    await db.query('insert into auth.refresh_tokens values ($1, $2)', [refresh, sub]);
    return json({ access_token: `${b64url({ alg: 'none' })}.${b64url({ sub, session_id: s!.id })}.x`, refresh_token: refresh, expires_in: 3600 });
  }

  async function auth(path: string, req: Request, body: any): Promise<Response> {
    if (path === '/auth/v1/signup') {
      if (await one('select 1 from auth.users where email = $1', [body.email]))
        return json({ error_code: 'user_already_exists', msg: 'User already registered' }, 422);
      const u = await one<{ id: string }>(
        "insert into auth.users (email, encrypted_password) values ($1, extensions.crypt($2, extensions.gen_salt('bf', 4))) returning id",
        [body.email, body.password],
      );
      return session(u!.id);
    }
    if (path === '/auth/v1/token?grant_type=password') {
      const u = await checkPassword(body.email, body.password);
      return u ? session(u.id) : json({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400);
    }
    if (path === '/auth/v1/otp') {
      const u = await one<{ id: string }>('select id from auth.users where email = $1', [body.email]);
      if (!u) return json({ error_code: 'otp_disabled', msg: 'Signups not allowed for otp' }, 422);
      mail.set(body.email, String(Math.floor(100000 + Math.random() * 900000)));
      return json({});
    }
    if (path === '/auth/v1/verify') {
      const u = await one<{ id: string }>('select id from auth.users where email = $1', [body.email]);
      if (!u || body.type !== 'email' || mail.get(body.email) !== body.token)
        return json({ error_code: 'otp_expired', msg: 'Token has expired or is invalid' }, 403);
      mail.delete(body.email);
      const s = await (await session(u.id)).json();
      return json({ ...s, user: { id: u.id } });
    }
    if (path === '/auth/v1/token?grant_type=refresh_token') {
      const t = await one<{ user_id: string }>('delete from auth.refresh_tokens where token = $1 returning user_id', [body.refresh_token]);
      return t ? session(t.user_id) : json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400);
    }
    const c = claims(req);
    if (path === '/auth/v1/user') {
      await db.query("update auth.users set encrypted_password = extensions.crypt($1, extensions.gen_salt('bf', 4)) where id = $2", [body.password, c.sub]);
      return json({});
    }
    if (path === '/auth/v1/logout') {
      await db.query('delete from auth.sessions where user_id = $1', [c.sub]);
      return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return json({ msg: 'not found' }, 404);
  }
  const claims = (req: Request) => {
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    return token ? JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) : {};
  };

  /** Runs a query with the caller's own rights, so row-level security and grants apply. */
  const asCaller = <T>(req: Request, fn: (tx: Pick<typeof db, 'query'>) => Promise<T>) =>
    db.transaction(async (tx) => {
      const { sub } = claims(req);
      await tx.query("select set_config('request.uid', $1, true)", [sub ?? '']);
      await tx.exec(`set local role ${sub ? 'authenticated' : 'anon'}`);
      return fn(tx as unknown as typeof db);
    });

  async function supabase(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname + url.search;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } }); // prettier-ignore
    const text = await req.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    const early = await hooks.before?.(path, body);
    if (early) return early;
    if (path.startsWith('/auth/')) return auth(path, req, body);
    if (path.startsWith('/functions/v1/')) {
      const name = path.split('/')[3]!;
      if (needsJwt(name) && !claims(req).sub) return json({ msg: 'Missing authorization header' }, 401);
      return handlers.get(name === 'recover' && hooks.oldRecover ? 'legacy' : name)!(req);
    }
    try {
      if (path.startsWith('/rest/v1/vaults'))
        return json(await asCaller(req, async (tx) => (await tx.query('select blob, version::int, updated_at from public.vaults')).rows));
      return json(await asCaller(req, (tx) => callFunction(path.split('/rpc/')[1]!, body, tx)));
    } catch (e) {
      const err = e as { message: string; code?: string };
      return json({ code: err.code, message: err.message }, err.code === '42501' || err.code === '28000' ? 403 : 400);
    }
  }

  async function paddleApi(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);
    paddle.calls.push(`${req.method} ${pathname}`);
    if (pathname.endsWith('/portal-sessions')) return json({ data: { urls: { general: { overview: 'https://portal.example/session' } } } });
    const sub = paddle.subscriptions.get(pathname.split('/')[2]!);
    if (!sub) return json({ error: { code: 'not_found' } }, 404);
    if (pathname.endsWith('/cancel')) {
      const { effective_from } = await req.json();
      if (effective_from === 'immediately') sub.status = 'canceled';
      else sub.scheduled_change = { action: 'cancel' };
    }
    if (req.method === 'PATCH') Object.assign(sub, await req.json());
    return json({ data: sub });
  }

  const handle = (req: Request) => (new URL(req.url).host === 'sandbox-api.paddle.com' ? paddleApi(req) : supabase(req));
  /** Sends every request made by the code under test here. */
  const install = () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init))) as typeof fetch;
  };
  install();
  return { db, one, handle, hooks, paddle, mail, install, function: (name: string) => handlers.get(name)! };
}
export type Backend = Awaited<ReturnType<typeof createBackend>>;
