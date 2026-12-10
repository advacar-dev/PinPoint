import "server-only";

import { createAdminClient } from "~/lib/supabase/admin";
import { log } from "~/lib/logger";

/**
 * Requested page size. GoTrue caps it server-side, so paging stops on an
 * empty page, never on a short one (the same contract as the invite
 * uniqueness scan in admin/users/actions.ts, PP-a4st).
 */
const PER_PAGE = 1000;
/** A hard cap, so an API that ignores `page` cannot loop forever. */
const MAX_PAGES = 100;

/**
 * Each account's last sign-in, from Supabase Auth (users-list §3.8). The
 * Auth Admin API is the runtime's only reader of `auth.users`. When any page
 * fails, or paging stops at the cap, the list still loads and every Last
 * sign-in shows a dash, never a mix of real and missing values; the failure
 * is logged.
 */
export async function loadLastSignIns(): Promise<Map<string, Date>> {
  const signIns = new Map<string, Date>();
  try {
    const admin = createAdminClient();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data, error } = await admin.auth.admin.listUsers({
        page,
        perPage: PER_PAGE,
      });
      if (error) throw error;
      if (data.users.length === 0) return signIns;
      for (const user of data.users) {
        if (user.last_sign_in_at) {
          const at = new Date(user.last_sign_in_at);
          if (!Number.isNaN(at.getTime())) signIns.set(user.id, at);
        }
      }
    }
    log.error(
      { action: "loadLastSignIns", maxPages: MAX_PAGES },
      "Stopped reading sign-ins at the page cap"
    );
    return new Map();
  } catch (error) {
    log.error(
      {
        action: "loadLastSignIns",
        err: error instanceof Error ? error.message : String(error),
      },
      "Failed to read last sign-ins"
    );
    return new Map();
  }
}
