import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Creates a Supabase admin client using the secret key.
 *
 * This client bypasses RLS and has full admin privileges.
 * Used for operations that require admin access (e.g., deleting auth users).
 *
 * IMPORTANT: This must only be used in server-side code. The "server-only"
 * import above ensures Next.js will throw a build error if this module
 * is ever imported from a Client Component.
 *
 */
export function createAdminClient(): SupabaseClient {
  const url =
    process.env["SUPABASE_URL"] ?? process.env["NEXT_PUBLIC_SUPABASE_URL"];

  // Secret key first: Supabase is retiring the legacy service-role key.
  const secretKey =
    process.env["SUPABASE_SECRET_KEY"] ??
    process.env["SUPABASE_SERVICE_ROLE_KEY"];

  if (!url || !secretKey) {
    throw new Error(
      "Missing Supabase admin env vars: set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)."
    );
  }

  return createClient<Record<string, unknown>, "public">(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
