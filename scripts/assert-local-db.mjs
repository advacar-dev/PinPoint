/**
 * Guard for destructive database scripts.
 *
 * Every reset/truncate/drop script must call this before touching the DB so we
 * can never accidentally run against a cloud database by pointing
 * POSTGRES_URL at the wrong value. Only loopback hosts are allowed: every
 * checkout's Supabase stack runs on its own machine.
 */

import { isLocalDatabaseUrl } from "../src/server/db/connection-security.mjs";

export { isLocalDatabaseUrl };

/**
 * Parse the URL and exit the process if the host is not a local dev stack.
 * Accepts the same env vars the reset scripts already read.
 * @param {string} databaseUrl
 */
export function assertLocalDatabase(databaseUrl) {
  let host;
  let allowed;
  try {
    host = new URL(databaseUrl).hostname.toLowerCase();
    allowed = isLocalDatabaseUrl(databaseUrl);
  } catch (error) {
    console.error("❌ POSTGRES_URL is not a valid URL:", error.message);
    process.exit(2);
  }

  if (!allowed) {
    console.error(
      `❌ Refusing to run destructive DB script against non-local host: "${host}"`
    );
    console.error(
      "   This script is only safe against a local Supabase instance (localhost/127.0.0.1)"
    );
    console.error(
      "   If you really intended this, change POSTGRES_URL in your shell env."
    );
    process.exit(2);
  }
}
