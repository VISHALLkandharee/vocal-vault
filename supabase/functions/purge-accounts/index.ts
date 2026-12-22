// Vocal Vault: deletes accounts whose 7-day deletion grace period has passed. Called hourly by pg_cron.
// Before deleting, it ends any Paddle subscription that is still running, so nobody is charged for a deleted account
// (for example if they turned renewal back on in the billing portal during the grace period).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const PADDLE_API = (Deno.env.get("PADDLE_ENV") ?? "sandbox") === "live" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
const PADDLE_KEY = Deno.env.get("PADDLE_API_KEY") ?? "";
const BATCH = 50;

async function paddle(path: string, init: RequestInit = {}) {
  const r = await fetch(PADDLE_API + path, { ...init, headers: { Authorization: `Bearer ${PADDLE_KEY}`, "Content-Type": "application/json" } });
  const j = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, j };
}

// true when the subscription is ended (or never existed in this Paddle environment).
async function endSub(id: string): Promise<boolean> {
  if (!PADDLE_KEY) return false;
  const p = `/subscriptions/${encodeURIComponent(id)}`;
  const g = await paddle(p);
  if (g.status === 404) return true;
  if (!g.ok) { console.error("purge: get sub failed", g.status); return false; }
  if (g.j?.data?.status === "canceled") return true;
  const c = await paddle(`${p}/cancel`, { method: "POST", body: JSON.stringify({ effective_from: "immediately" }) });
  if (!c.ok) console.error("purge: cancel failed", c.status, JSON.stringify(c.j)?.slice(0, 300));
  return c.ok;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: okKey } = await admin.rpc("purge_key_ok", { k: req.headers.get("x-purge-key") ?? "" });
  if (okKey !== true) return new Response("Forbidden", { status: 403 });

  const { data: due, error } = await admin.from("profiles").select("id, paddle_subscription_id, subscription_status")
    .not("delete_after", "is", null).lte("delete_after", new Date().toISOString()).limit(BATCH);
  if (error) { console.error("purge: read failed", error.message); return Response.json({ error: "server" }, { status: 500 }); }

  let deleted = 0, skipped = 0;
  for (const p of due ?? []) {
    if (p.paddle_subscription_id && p.subscription_status !== "canceled" && !(await endSub(p.paddle_subscription_id))) { skipped++; continue; } // retried next hour
    const { error: e } = await admin.auth.admin.deleteUser(p.id); // profile and vault rows go with it (ON DELETE CASCADE)
    if (e) { console.error("purge: delete failed", p.id, e.message); skipped++; } else deleted++;
  }
  if (deleted || skipped) console.log("purge:", { deleted, skipped });
  return Response.json({ ok: true, deleted, skipped });
});
