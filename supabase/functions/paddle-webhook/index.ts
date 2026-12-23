// Vocal Vault: Paddle Billing webhook -> plan changes.
// Verifies the Paddle-Signature header (HMAC-SHA256 of "ts:rawBody") before trusting anything.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const SECRET = Deno.env.get("PADDLE_WEBHOOK_SECRET") ?? "";
const TOLERANCE_S = 300;
const enc = new TextEncoder();

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function verifySignature(raw: string, header: string | null, secret: string, now = Date.now()): Promise<boolean> {
  if (!secret || !header) return false;
  let ts = "";
  const h1s: string[] = [];
  for (const part of header.split(";")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "ts") ts = v;
    if (k === "h1" && v) h1s.push(v); // several h1 values appear while a secret is being rotated
  }
  if (!ts || !h1s.length || !/^\d+$/.test(ts)) return false;
  if (Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}:${raw}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return h1s.some((h) => safeEqual(h, hex));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Turns a Paddle event into the arguments for public.apply_subscription, or null if irrelevant.
export function toUpdate(evt: any) {
  const type = String(evt?.event_type ?? "");
  if (!type.startsWith("subscription.")) return null;
  const d = evt.data ?? {};
  const uid = d.custom_data?.user_id;
  return {
    p_user: typeof uid === "string" && UUID.test(uid) ? uid : null,
    p_customer: d.customer_id ?? null,
    p_subscription: d.id ?? null,
    p_status: String(d.status ?? ""),
    p_period_end: d.current_billing_period?.ends_at ?? null,
    p_occurred: evt.occurred_at ?? new Date().toISOString(),
    // set once a cancellation is planned for the end of the paid period; gone again when that is undone
    p_ends_at: d.scheduled_change?.action === "cancel" ? (d.scheduled_change.effective_at ?? d.current_billing_period?.ends_at ?? null) : null,
  };
}

if (import.meta.main) {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  Deno.serve(async (req) => {
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const raw = await req.text();
    if (!(await verifySignature(raw, req.headers.get("paddle-signature"), SECRET))) return new Response("Invalid signature", { status: 401 });
    let evt: any;
    try { evt = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }
    const u = toUpdate(evt);
    if (!u) return Response.json({ ok: true, ignored: evt?.event_type ?? null });
    if (!u.p_status) return Response.json({ ok: true, ignored: "no status" });
    const { data, error } = await sb.rpc("apply_subscription", u);
    if (error) { console.error("apply_subscription failed", evt.event_id, error.message); return new Response("Retry later", { status: 500 }); } // Paddle retries
    if (!data) console.warn("No matching user for", evt.event_id, u.p_subscription);
    return Response.json({ ok: true, applied: !!data });
  });
}
