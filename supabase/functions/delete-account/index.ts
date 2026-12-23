// Vocal Vault: account deletion with a 7-day grace period.
//   POST {action:"schedule"} -> marks the account for deletion in 7 days and stops the Paddle plan from renewing.
//   POST {action:"cancel"}   -> clears the schedule, and turns renewal back on only if scheduling the deletion had stopped it.
//        Someone who had cancelled their plan themselves must not be charged again.
// A pg_cron job (public.purge_deleted_accounts, hourly) deletes accounts whose date has passed;
// their profile and vault rows go with them (ON DELETE CASCADE).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const PADDLE_API = (Deno.env.get("PADDLE_ENV") ?? "sandbox") === "live" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
const PADDLE_KEY = Deno.env.get("PADDLE_API_KEY") ?? "";
const GRACE_DAYS = 7;
const RENEWING = new Set(["active", "trialing"]);   // stop renewal at the end of the paid period (can be undone)
const STOP_NOW = new Set(["past_due", "paused"]);   // nothing paid ahead to keep: end now so no overdue charge is retried
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function paddle(path: string, init: RequestInit = {}) {
  const r = await fetch(PADDLE_API + path, { ...init, headers: { Authorization: `Bearer ${PADDLE_KEY}`, "Content-Type": "application/json" } });
  const j = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, j };
}
const subPath = (id: string) => `/subscriptions/${encodeURIComponent(id)}`;

// Cancels the subscription (at the period end, or now). Returns null on success or an error code.
async function cancelSub(id: string, when: "next_billing_period" | "immediately"): Promise<string | null> {
  if (!PADDLE_KEY) return "billing_not_configured";
  const c = await paddle(`${subPath(id)}/cancel`, { method: "POST", body: JSON.stringify({ effective_from: when }) });
  if (c.ok) return null;
  if (c.status === 403) { console.error("cancel forbidden: API key needs subscription.write", JSON.stringify(c.j)?.slice(0, 300)); return "billing_permission"; }
  // Already cancelled or already set to cancel: that's what we want.
  const g = await paddle(subPath(id));
  if (g.status === 404) return null;
  const s = g.j?.data;
  if (g.ok && (s?.status === "canceled" || s?.scheduled_change?.action === "cancel")) return null;
  console.error("cancel failed", when, c.status, JSON.stringify(c.j)?.slice(0, 300));
  return "paddle_error";
}

// Is the plan already set to end? null = Paddle couldn't tell.
async function isEnding(id: string): Promise<boolean | null> {
  const g = await paddle(subPath(id));
  if (g.status === 404) return false;
  if (!g.ok) { console.error("get sub failed", g.status); return null; }
  const s = g.j?.data;
  return s?.status === "canceled" || s?.scheduled_change?.action === "cancel";
}

// Removes a scheduled cancel so the plan renews again. Returns true if renewal is on (or nothing needed undoing).
async function resumeRenewal(id: string): Promise<boolean> {
  if (!PADDLE_KEY) return false;
  const g = await paddle(subPath(id));
  if (!g.ok) { console.error("get sub failed", g.status); return false; }
  const s = g.j?.data;
  if (s?.status === "canceled") return false;
  if (s?.scheduled_change?.action !== "cancel") return true;
  const u = await paddle(subPath(id), { method: "PATCH", body: JSON.stringify({ scheduled_change: null }) });
  if (!u.ok) console.error("resume failed", u.status, JSON.stringify(u.j)?.slice(0, 300));
  return u.ok;
}

function subOf(jwt: string): string | null {
  try {
    let p = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    while (p.length % 4) p += "=";
    const sub = JSON.parse(atob(p)).sub;
    return typeof sub === "string" && /^[0-9a-f-]{36}$/i.test(sub) ? sub : null;
  } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: who, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !who?.user) {
    // The gateway already checked this token's signature (verify_jwt). If its user no longer exists, say so plainly.
    const sub = subOf(token);
    if (sub) {
      const { data: u, error: uErr } = await admin.auth.admin.getUserById(sub);
      if (!u?.user && (!uErr || (uErr as { status?: number }).status === 404 || /not.?found/i.test(uErr.message))) return reply({ error: "account_gone" }, 410);
    }
    return reply({ error: "not_authenticated" }, 401);
  }
  const uid = who.user.id;
  const body = await req.json().catch(() => ({}));
  const action = body?.action === "cancel" ? "cancel" : "schedule";

  const { data: p, error: pErr } = await admin.from("profiles").select("paddle_subscription_id, subscription_status, delete_after, deletion_stopped_renewal").eq("id", uid).maybeSingle();
  if (pErr) { console.error("profile read failed", pErr.message); return reply({ error: "server" }, 500); }
  if (!p) return reply({ error: "account_gone" }, 410);
  const subId = p.paddle_subscription_id as string | null;
  const status = String(p.subscription_status ?? "");

  if (action === "cancel") {
    if (!p.delete_after) return reply({ ok: true, scheduled: false, renewal: null });
    const { error } = await admin.from("profiles").update({ delete_after: null, deletion_stopped_renewal: false }).eq("id", uid);
    if (error) { console.error("unschedule failed", error.message); return reply({ error: "server" }, 500); }
    let renewal: boolean | null = null; // false = the plan is still set to end
    if (subId && RENEWING.has(status)) {
      if (p.deletion_stopped_renewal) renewal = await resumeRenewal(subId);
      else if (PADDLE_KEY && (await isEnding(subId))) renewal = false;
    }
    return reply({ ok: true, scheduled: false, renewal });
  }

  // schedule
  if (p.delete_after) return reply({ ok: true, scheduled: true, delete_after: p.delete_after, renewal_stopped: null });
  let renewalStopped: boolean | null = null;
  if (subId && (RENEWING.has(status) || STOP_NOW.has(status))) {
    const now = STOP_NOW.has(status);
    const ending = !now && PADDLE_KEY ? await isEnding(subId) : false;
    if (ending === null) return reply({ error: "paddle_error" }, 502); // nothing scheduled
    if (!ending) {
      const err = await cancelSub(subId, now ? "immediately" : "next_billing_period");
      if (err) return reply({ error: err }, err === "billing_not_configured" ? 503 : 502); // nothing scheduled
      renewalStopped = true;
    }
    if (now) {
      const t = new Date().toISOString();
      await admin.from("profiles").update({ subscription_status: "canceled", plan: "free", pro_until: t, paddle_event_at: t }).eq("id", uid);
    }
  }
  const deleteAfter = new Date(Date.now() + GRACE_DAYS * 864e5).toISOString();
  const { error } = await admin.from("profiles").update({ delete_after: deleteAfter, deletion_stopped_renewal: renewalStopped === true }).eq("id", uid);
  if (error) { console.error("schedule failed", error.message); return reply({ error: "server" }, 500); }
  return reply({ ok: true, scheduled: true, delete_after: deleteAfter, renewal_stopped: renewalStopped });
});
