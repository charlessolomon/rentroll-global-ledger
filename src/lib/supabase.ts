import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The browser's Supabase client. AUTHENTICATION ONLY.
 *
 * This client signs people in and holds the session. It does not read tenant
 * data — properties, tenancies, charges and payments are fetched from the API
 * in src/lib/api-client.ts, which enforces permissions and scope before it
 * answers, and writes the audit trail.
 *
 * The anon key below is public by design and safe to ship in the bundle: it
 * grants nothing on its own, because every table has RLS enabled and forced.
 * The service role key is the dangerous one, and it lives only on the server.
 */

// Bracket access because import.meta.env is typed as an index signature and
// the project compiles with noPropertyAccessFromIndexSignature.
const url = import.meta.env["VITE_SUPABASE_URL"];
const anonKey = import.meta.env["VITE_SUPABASE_ANON_KEY"];

if (!url || !anonKey) {
  // Failing loudly at module load beats a stream of confusing 401s later.
  throw new Error(
    "VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set. Copy .env.example to .env.",
  );
}

export const supabase: SupabaseClient = createClient(url, anonKey, {
  auth: {
    // Tokens live in localStorage and refresh in the background. The API
    // re-reads membership and permissions on every request, so revoking
    // someone's access takes effect on their next call rather than whenever
    // their token happens to expire.
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: "pkce",
  },
});

/**
 * The current access token, or null.
 *
 * Reads from the client rather than caching, so a token refreshed in another
 * tab is picked up rather than a stale one being sent.
 */
export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
