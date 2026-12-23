import { beforeEach, describe, expect, it } from 'vitest';
import { cloud, connect, newSalt, deriveKey, type Session } from '@core';
import { createBackend, type Backend } from '../support/supabase';

const webhook = Object.values(import.meta.glob('../../supabase/functions/paddle-webhook/index.ts'))[0]!;
let be: Backend;
let sess: Session;
const uid = () => cloud.uidOf(sess)!;
const profile = () => be.one<Record<string, unknown>>('select * from public.profiles where id = $1', [uid()]);
beforeEach(async () => {
  be = await createBackend();
  const salt = newSalt();
  const local = { key: await deriveKey('a master password 1', salt, 1000), salt, iter: 1000, data: { entries: [] } };
  sess = (await connect({ email: 'a@example.com', masterPw: 'a master password 1', create: true, local })).session;
});

describe('database', () => {
  it('gives a new account a 14-day trial with sync', async () => {
    const s = (await cloud.status(sess))!;
    expect(s).toMatchObject({ plan: 'trial', sync: true, has_subscription: false, vault_version: 1 });
    expect(cloud.describePlan(s).label).toBe('Free trial · 14 days left');
  });
  it('refuses a save based on an old version, so two devices never overwrite each other', async () => {
    const v = (await cloud.getVault(sess))!;
    expect(await cloud.saveVault(sess, v.blob, v.version)).toBe(2);
    await expect(cloud.saveVault(sess, v.blob, v.version)).rejects.toMatchObject({ code: 'conflict' });
  });
  it('stops saving, but not reading, when the trial ends', async () => {
    await be.db.query("update public.profiles set trial_ends_at = now() - interval '1 day'");
    const v = (await cloud.getVault(sess))!;
    await expect(cloud.saveVault(sess, v.blob, 1)).rejects.toMatchObject({ code: 'plan_required' });
    expect(cloud.describePlan(await cloud.status(sess))).toMatchObject({ label: 'Sync paused — trial ended', upgrade: true });
  });
  it('never shows one account another account’s vault', async () => {
    const other = await cloud.signUp('b@example.com', 'f'.repeat(64));
    expect(await cloud.getVault(other)).toBeNull();
  });
  it('keeps server-only functions and tables away from signed-in and anonymous users', async () => {
    for (const role of ['anon', 'authenticated'])
      for (const sql of [
        `select public.apply_subscription('${uid()}', 'c', 's', 'active', now(), now())`,
        "select public.recovery_lookup('a@example.com', 'x')",
        "select public.purge_key_ok('x')",
        'select public.run_account_purge()',
        'select * from public.recovery',
        "update public.profiles set plan = 'pro'",
        'update public.vaults set version = 9',
      ])
        await expect(
          be.db.transaction((tx) => tx.exec(`set local role ${role}; ${sql}`)),
          `${role}: ${sql}`,
        ).rejects.toThrow(/permission denied/);
  });
  it('schedules exactly one hourly purge', async () => {
    const { rows } = await be.db.query('select * from cron.job');
    expect(rows).toEqual([{ jobname: 'vv-purge-deleted-accounts', schedule: '17 * * * *', command: 'select public.run_account_purge()' }]);
  });
});

const apply = (sub: string, status: string, at: string) =>
  be.one<{ ok: boolean }>("select public.apply_subscription($1, 'ctm_1', $2, $3, now() + interval '30 days', $4) as ok", [uid(), sub, status, at]);
describe('subscriptions', () => {
  it('turns Pro on when paid and off when it ends', async () => {
    await apply('sub_1', 'active', '2026-12-01');
    expect(await cloud.status(sess)).toMatchObject({ plan: 'pro', sync: true, has_subscription: true });
    await be.db.query("update public.profiles set trial_ends_at = now() - interval '1 day'");
    await apply('sub_1', 'canceled', '2026-12-02');
    expect(await cloud.status(sess)).toMatchObject({ plan: 'free', sync: false });
  });
  it('ignores an event that arrives late', async () => {
    await apply('sub_1', 'canceled', '2026-12-02');
    await apply('sub_1', 'active', '2026-12-01');
    expect((await profile())!.subscription_status).toBe('canceled');
  });
  it('keeps Pro when an older subscription ends after a new one was bought', async () => {
    await apply('sub_old', 'active', '2026-12-01');
    await apply('sub_new', 'active', '2026-12-02');
    await apply('sub_old', 'canceled', '2026-12-03');
    expect(await profile()).toMatchObject({ plan: 'pro', paddle_subscription_id: 'sub_new', subscription_status: 'active' });
  });
  it('still ends Pro when the current subscription ends after an older one', async () => {
    await apply('sub_old', 'active', '2026-12-01');
    await apply('sub_new', 'active', '2026-12-02');
    await apply('sub_old', 'canceled', '2026-12-03');
    await apply('sub_new', 'canceled', '2026-12-04');
    expect((await profile())!.plan).not.toBe('pro');
  });
});

describe('a cancelled plan', () => {
  const label = async () => cloud.describePlan(await cloud.status(sess)).label;
  /** Puts a Paddle event through the webhook's own code and into the database. */
  async function paddleSays(at: number, data: object) {
    const { toUpdate } = (await webhook()) as { toUpdate(event: unknown): Record<string, unknown> };
    const u = toUpdate({
      event_type: 'subscription.updated',
      occurred_at: new Date(at).toISOString(),
      data: { id: 'sub_1', status: 'active', customer_id: 'ctm_1', custom_data: { user_id: uid() }, ...data },
    });
    const args = Object.keys(u).map((name, i) => `${name} => $${i + 1}`);
    await be.db.query(`select public.apply_subscription(${args.join(', ')})`, Object.values(u));
  }
  const now = Date.now();
  const ends = new Date(now + 27 * 864e5);
  const otherYear = ends.getFullYear() !== new Date().getFullYear();
  const shown = `Pro, ends ${ends.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: otherYear ? 'numeric' : undefined })}`;
  const period = { current_billing_period: { ends_at: ends.toISOString() } };
  const cancelled = { ...period, scheduled_change: { action: 'cancel', effective_at: ends.toISOString() } };

  it('says when it ends, and stops saying so when renewal is turned back on', async () => {
    await paddleSays(now, { ...period, scheduled_change: null });
    expect(await label()).toBe('Pro');
    await paddleSays(now + 1000, cancelled);
    expect(await cloud.status(sess)).toMatchObject({ plan: 'pro', sync: true });
    expect(await label()).toBe(shown);
    await paddleSays(now + 2000, { ...period, scheduled_change: null });
    expect(await label()).toBe('Pro');
  });
  it('shows no end date for other planned changes, nor once the plan is over', async () => {
    await paddleSays(now, { ...period, scheduled_change: { action: 'pause', effective_at: ends.toISOString() } });
    expect(await label()).toBe('Pro');
    await paddleSays(now + 1000, cancelled);
    await paddleSays(now + 2000, { status: 'canceled', scheduled_change: null });
    expect((await profile())!.plan_ends_at).toBeNull();
    expect(await label()).toBe('Free trial · 14 days left');
  });
  it('still puts a payment problem first', async () => {
    await paddleSays(now, { ...cancelled, status: 'past_due' });
    expect(await label()).toMatch(/payment problem/);
  });
  it('works with the older webhook, and with a server that doesn’t send the date yet', async () => {
    await apply('sub_1', 'active', '2026-12-01'); // six arguments, as the older webhook sends
    const { plan_ends_at, ...older } = (await cloud.status(sess))!;
    expect(plan_ends_at).toBeNull();
    expect(cloud.describePlan(older).label).toBe('Pro');
  });
});

describe('account deletion', () => {
  const purge = async (key?: string) => {
    key ??= (await be.one<{ secret: string }>("select secret from vault.secrets where name = 'vv_purge_key'"))!.secret;
    return be.function('purge-accounts')(new Request('https://x/', { method: 'POST', headers: { 'x-purge-key': key } }));
  };
  it('waits 7 days, stops renewal, and can be cancelled', async () => {
    await apply('sub_1', 'active', '2026-12-01');
    be.paddle.subscriptions.set('sub_1', { status: 'active', scheduled_change: null });
    const r = await cloud.scheduleDelete(sess);
    expect(Date.parse(r.delete_after) - Date.now()).toBeGreaterThan(6.9 * 864e5);
    expect(be.paddle.subscriptions.get('sub_1')!.scheduled_change).toEqual({ action: 'cancel' });
    expect(await cloud.cancelDelete(sess)).toMatchObject({ renewal: true });
    expect(be.paddle.subscriptions.get('sub_1')!.scheduled_change).toBeNull();
    expect((await cloud.status(sess))!.delete_after).toBeNull();
  });
  it('leaves the plan cancelled when the person had cancelled it before scheduling the deletion', async () => {
    await apply('sub_1', 'active', '2026-12-01');
    be.paddle.subscriptions.set('sub_1', { status: 'active', scheduled_change: { action: 'cancel' } }); // in Manage subscription
    await cloud.scheduleDelete(sess);
    expect(await cloud.cancelDelete(sess)).toMatchObject({ renewal: false });
    expect(be.paddle.subscriptions.get('sub_1')!.scheduled_change).toEqual({ action: 'cancel' });
    expect((await cloud.status(sess))!.delete_after).toBeNull();
  });
  it('remembers nothing from an earlier deletion: cancelling the plan later still counts', async () => {
    await apply('sub_1', 'active', '2026-12-01');
    be.paddle.subscriptions.set('sub_1', { status: 'active', scheduled_change: null });
    await cloud.scheduleDelete(sess);
    await cloud.cancelDelete(sess);
    be.paddle.subscriptions.get('sub_1')!.scheduled_change = { action: 'cancel' };
    await cloud.scheduleDelete(sess);
    expect(await cloud.cancelDelete(sess)).toMatchObject({ renewal: false });
    expect(be.paddle.subscriptions.get('sub_1')!.scheduled_change).toEqual({ action: 'cancel' });
  });
  it('schedules nothing if the subscription can’t be stopped', async () => {
    await apply('sub_1', 'active', '2026-12-01');
    be.paddle.subscriptions.set('sub_1', { status: 'active', scheduled_change: null });
    const real = globalThis.fetch;
    globalThis.fetch = (async (i: RequestInfo, init?: RequestInit) =>
      String(i).includes('paddle.com') ? new Response('{}', { status: 500 }) : real(i, init)) as typeof fetch;
    await expect(cloud.scheduleDelete(sess)).rejects.toMatchObject({ code: 'paddle_error' });
    expect((await profile())!.delete_after).toBeNull();
  });
  it('purges only accounts that are due, with their vault, after ending the subscription', async () => {
    const other = await cloud.signUp('b@example.com', 'f'.repeat(64));
    await apply('sub_1', 'active', '2026-12-01');
    be.paddle.subscriptions.set('sub_1', { status: 'active', scheduled_change: null });
    await be.db.query("update public.profiles set delete_after = now() - interval '1 minute' where id = $1", [uid()]);
    expect((await purge('wrong')).status).toBe(403);
    expect(await (await purge()).json()).toEqual({ ok: true, deleted: 1, skipped: 0 });
    expect(be.paddle.subscriptions.get('sub_1')!.status).toBe('canceled');
    expect((await be.db.query('select 1 from public.vaults')).rows).toHaveLength(0);
    expect(await cloud.status(sess)).toBeNull();
    await expect(cloud.scheduleDelete(sess)).rejects.toMatchObject({ code: 'account_gone' });
    expect(await cloud.status(other)).toMatchObject({ plan: 'trial' });
  });
});

describe('billing', () => {
  it('opens the billing portal only for people with a subscription', async () => {
    await expect(cloud.portalUrl(sess)).rejects.toMatchObject({ code: 'no_subscription' });
    await apply('sub_1', 'active', '2026-12-01');
    expect(await cloud.portalUrl(sess)).toBe('https://portal.example/session');
  });
  it('trusts a Paddle webhook only with a fresh, valid signature', async () => {
    const { verifySignature, toUpdate } = (await webhook()) as {
      verifySignature(raw: string, header: string | null, secret: string, now: number): Promise<boolean>;
      toUpdate(event: unknown): object | null;
    };
    const raw = JSON.stringify({ event_type: 'subscription.activated', occurred_at: '2026-12-01T00:00:00Z', data: { id: 'sub_1', status: 'active', customer_id: 'ctm_1', custom_data: { user_id: uid() } } }); // prettier-ignore
    const now = 1_797_000_000_000;
    const ts = now / 1000;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('whsec'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const h1 = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}:${raw}`))).toString('hex');
    const header = `ts=${ts};h1=${h1}`;
    expect(await verifySignature(raw, header, 'whsec', now)).toBe(true);
    expect(await verifySignature(raw + ' ', header, 'whsec', now)).toBe(false);
    expect(await verifySignature(raw, header, 'other', now)).toBe(false);
    expect(await verifySignature(raw, header, 'whsec', now + 301_000)).toBe(false);
    expect(await verifySignature(raw, null, 'whsec', now)).toBe(false);
    expect(toUpdate(JSON.parse(raw))).toMatchObject({ p_user: uid(), p_status: 'active', p_subscription: 'sub_1' });
    expect(toUpdate({ event_type: 'transaction.completed' })).toBeNull();
  });
});
