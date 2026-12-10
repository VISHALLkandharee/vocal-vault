// Vocal Vault billing settings. These values are PUBLIC by design (Paddle's client-side token and price IDs),
// so they're safe to keep in this file. Secret keys live only in Supabase (Edge Function secrets).
window.VV_BILLING = {
  env: 'sandbox',                        // 'sandbox' while testing; 'production' once Paddle approves the account
  clientToken: '',                       // Paddle → Developer tools → Authentication → client-side token (test_… or live_…)
  prices: { monthly: '', yearly: '' }    // Paddle → Catalog → Vocal Vault Pro → price IDs (pri_…)
};
