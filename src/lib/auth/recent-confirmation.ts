import "server-only";

import {
  createClient as createSupabaseClient,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { z } from "zod";

import { reportError } from "~/lib/observability/report-error";
import { getSupabaseEnv } from "~/lib/supabase/env";

/** How long a passkey or emailed code counts (accounts spec 5.9). */
const RECENT_SECONDS = 10 * 60;

const CONFIRMING_METHODS = new Set(["passkey", "otp"]);

const methodsSchema = z.array(
  z.object({ method: z.string(), timestamp: z.number() })
);

/**
 * Whether the session proves the person used a passkey or an emailed code in
 * the last 10 minutes. Supabase records how each session was signed in, and
 * when, in the token's `amr` claim; refreshing the token keeps the time.
 */
export async function hasRecentConfirmation(
  supabase: SupabaseClient,
  nowMs: number = Date.now()
): Promise<boolean> {
  const { data } = await supabase.auth.getClaims();
  const methods = methodsSchema.safeParse(data?.claims.amr);
  if (!methods.success) return false;
  const oldest = nowMs / 1000 - RECENT_SECONDS;
  return methods.data.some(
    ({ method, timestamp }) =>
      CONFIRMING_METHODS.has(method) && timestamp >= oldest
  );
}

/**
 * A client with no cookies, for checking a passkey or code without touching the
 * person's session: a passkey can belong to someone else's account.
 */
export function createDetachedClient(): SupabaseClient {
  const { url, publishableKey } = getSupabaseEnv();
  return createSupabaseClient<Record<string, unknown>, "public">(
    url,
    publishableKey,
    {
      auth: { autoRefreshToken: false, persistSession: false },
    }
  );
}

/** Use the session a passkey or code just earned, and end the one it replaces. */
export async function replaceSession(
  supabase: SupabaseClient,
  next: Session,
  userId: string
): Promise<void> {
  const {
    data: { session: previous },
  } = await supabase.auth.getSession();

  const { error } = await supabase.auth.setSession({
    access_token: next.access_token,
    refresh_token: next.refresh_token,
  });
  if (error) throw error;

  if (!previous) return;
  const { error: endError } = await supabase.auth.admin.signOut(
    previous.access_token,
    "local"
  );
  if (endError) {
    reportError(endError, {
      action: "auth.replaceSession",
      bestEffort: true,
      userId,
    });
  }
}
