import "server-only";

import { z } from "zod";

import { errorMessage } from "~/lib/errors";
import { log } from "~/lib/logger";
import { getSupabaseEnv } from "~/lib/supabase/env";

const settingsSchema = z.object({ passkeys_enabled: z.boolean().optional() });

const CACHE_SECONDS = 300;
const TIMEOUT_MS = 3000;

/**
 * Whether passkeys are turned on in this environment's Supabase project, from
 * its public settings. PinPoint shows nothing about passkeys until they are, so
 * the dashboard switch is the only one. Anything unexpected reads as off: the
 * other ways to sign in keep working.
 */
export async function arePasskeysEnabled(): Promise<boolean> {
  try {
    const { url, publishableKey } = getSupabaseEnv();
    const response = await fetch(`${url}/auth/v1/settings`, {
      headers: { apikey: publishableKey },
      next: { revalidate: CACHE_SECONDS },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const settings = settingsSchema.safeParse(await response.json());
    return settings.success && settings.data.passkeys_enabled === true;
  } catch (error) {
    log.warn(
      { action: "passkeys.availability", err: errorMessage(error, "Unknown") },
      "Could not read the Supabase auth settings; passkeys are hidden"
    );
    return false;
  }
}
