// Vocal Vault: returns a Paddle customer-portal link so a signed-in user can manage or cancel their subscription.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const PADDLE_API = (Deno.env.get("PADDLE_ENV") ?? "sandbox") === "live" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
const PADDLE_KEY = Deno.env.get("PADDLE_API_KEY") ?? "";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: who, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !who?.user) return reply({ error: "not_authenticated" }, 401);
  const { data: p } = await admin.from("profiles").select("paddle_customer_id, paddle_subscription_id").eq("id", who.user.id).single();
  if (!p?.paddle_customer_id) return reply({ error: "no_subscription" }, 404);
  if (!PADDLE_KEY) return reply({ error: "billing_not_configured" }, 503);
  const r = await fetch(`${PADDLE_API}/customers/${encodeURIComponent(p.paddle_customer_id)}/portal-sessions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${PADDLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(p.paddle_subscription_id ? { subscription_ids: [p.paddle_subscription_id] } : {}),
  });
  const j = await r.json().catch(() => null);
  const url = j?.data?.urls?.general?.overview;
  if (!r.ok || !url) { console.error("portal session failed", r.status, JSON.stringify(j)?.slice(0, 300)); return reply({ error: "paddle_error" }, 502); }
  return reply({ url });
});
