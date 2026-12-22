// Vocal Vault: "forgot master password" with a recovery code.
// The device proves it holds the recovery code by sending a value derived from it (proof). The server only stores
// SHA-256(proof), so it can check the proof without ever being able to derive the code or open the vault.
//   POST {action:"begin",  email, proof}  -> wrapped vault key + encrypted vault (both useless without the code),
//        and emails a one-time code to the account's address (only when the recovery code is right)
//   POST {action:"finish", email, proof, email_token, auth_hash, blob, expected, rec:{salt,wk,wr,ver}}
//        email_token: the code from that email, so the recovery code alone can't take over an account
//        -> stores the vault re-encrypted on the device with the new master password, the new sign-in hash and a
//           fresh recovery code, and signs out every old session. All in one database transaction.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const HEX64 = /^[0-9a-f]{64}$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TOKEN = /^[0-9]{6,10}$/;
const AUTH = () => ({ apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "", "Content-Type": "application/json" });

/** Asks Supabase Auth to email a one-time code. Never creates an account. */
async function sendEmailCode(email: string): Promise<boolean> {
  try {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/otp`, { method: "POST", headers: AUTH(), body: JSON.stringify({ email, create_user: false }) });
    if (!r.ok) console.warn("recover: email code not sent", r.status);
    return r.ok;
  } catch (e) {
    console.error("recover: email code failed", String(e));
    return false;
  }
}
/** Checks (and uses up) the emailed code. Returns the account id it belongs to, or null. */
async function emailCodeOwner(email: string, token: string): Promise<string | null> {
  try {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/verify`, { method: "POST", headers: AUTH(), body: JSON.stringify({ type: "email", email, token }) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return typeof j?.user?.id === "string" ? j.user.id : null;
  } catch {
    return null;
  }
}

async function sha256hex(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const isWrap = (j: any) => j && typeof j.iv === "string" && typeof j.ct === "string" && j.iv.length <= 64 && j.ct.length <= 256;
const isBlob = (b: any) => b && b.app === "vocal-vault" && typeof b.salt === "string" && typeof b.iv === "string" && typeof b.ct === "string";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  const raw = await req.text();
  if (raw.length > 2_000_000) return reply({ error: "too_large" }, 413);
  let body: any; try { body = JSON.parse(raw); } catch { return reply({ error: "bad_request" }, 400); }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const proof = typeof body?.proof === "string" ? body.proof : "";
  if (!email || email.length > 320 || !HEX64.test(proof)) return reply({ error: "bad_request" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const verifier = await sha256hex(proof);
  const { data: hit, error } = await admin.rpc("recovery_lookup", { p_email: email, p_verifier: verifier });
  if (error) { console.error("recover: lookup failed", error.message); return reply({ error: "server" }, 500); }
  if (!hit) { await sleep(400); return reply({ error: "recovery_failed" }, 401); } // same answer for unknown email and wrong code

  if (body.action === "begin") {
    const email_sent = await sendEmailCode(email);
    return reply({ salt: hit.salt, wk: hit.wk, blob: hit.blob ?? null, version: hit.version ?? 0, email_sent });
  }

  if (body.action === "finish") {
    const { auth_hash, blob, expected, rec } = body;
    const exp = Number.isInteger(expected) ? expected : -1;
    if (!HEX64.test(String(auth_hash)) || !rec || !isWrap(rec.wk) || !isWrap(rec.wr) || !HEX64.test(String(rec.ver)) || typeof rec.salt !== "string") return reply({ error: "bad_request" }, 400);
    if (exp >= 1 && (!isBlob(blob) || blob.salt !== rec.salt)) return reply({ error: "bad_request" }, 400);
    const token = typeof body.email_token === "string" ? body.email_token.replace(/\s/g, "") : "";
    if (!TOKEN.test(token) || (await emailCodeOwner(email, token)) !== hit.user_id) return reply({ error: "email_code_failed" }, 403);
    const { data: v, error: e2 } = await admin.rpc("recovery_finish", {
      p_user: hit.user_id, p_verifier_old: verifier, p_auth_hash: auth_hash, p_blob: exp >= 1 ? blob : null, p_expected: exp,
      p_salt: rec.salt, p_wk: rec.wk, p_wr: rec.wr, p_verifier: rec.ver,
    });
    if (e2) {
      const code = /conflict/.test(e2.message) ? "conflict" : /recovery_failed/.test(e2.message) ? "recovery_failed" : "server";
      if (code === "server") console.error("recover: finish failed", e2.message);
      return reply({ error: code }, code === "conflict" ? 409 : code === "recovery_failed" ? 401 : 500);
    }
    return reply({ ok: true, version: v });
  }
  return reply({ error: "bad_request" }, 400);
});
