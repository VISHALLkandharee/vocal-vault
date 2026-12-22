// Vocal Vault billing settings. These values are PUBLIC by design (Paddle's client-side token and price IDs),
// so they're safe to keep in this file. Secret keys live only in Supabase (Edge Function secrets).
window.VV_BILLING = {
  env: 'sandbox',                        // 'sandbox' while testing; 'production' once Paddle approves the account
  clientToken: 'test_7029a7ef7c6feff7c261dee1f52', // Paddle → Developer tools → Authentication → client-side token (test_… or live_…)
  prices: { monthly: 'pri_01ma51br2yn2n5ajr4pt4nry6c', yearly: 'pri_01ma51dwjx4cab7zg841mjms7q' } // Paddle → Catalog → Vocal Vault Pro → price IDs (pri_…)
};
