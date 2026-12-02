// Netlify Scheduled Function: Keep Supabase alive automatically every day
// Prevents Supabase Free Tier auto-pause after 7 days of inactivity

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://vgqrasazquaoqskrsryv.supabase.co';
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_ug91i0ItCpe0ord5YKAaAg_wY4dMrQM';

export default async () => {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] Netlify Keep-Alive ping -> ${SUPABASE_URL}`);

  try {
    const [dbRes, authRes] = await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/products?select=id&limit=1`, {
        method: 'GET',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
        },
      }),
      fetch(`${SUPABASE_URL}/auth/v1/health`, {
        method: 'GET',
        headers: { apikey: SUPABASE_KEY },
      }),
    ]);

    console.log(`[${timestamp}] DB HTTP ${dbRes.status} | Auth HTTP ${authRes.status}`);

    return new Response(
      JSON.stringify({
        ok: dbRes.ok && authRes.ok,
        dbStatus: dbRes.status,
        authStatus: authRes.status,
        timestamp,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error(`[${timestamp}] Keep-Alive error:`, err.message);
    return new Response(JSON.stringify({ ok: false, error: err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

// Runs automatically every day at 08:00 UTC on Netlify servers
export const config = {
  schedule: '0 8 * * *',
};
