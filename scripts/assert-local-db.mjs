/**
 * Guard for destructive database scripts.
 *
 * Every reset/truncate/drop script must call this before touching the DB so we
 * can never accidentally run against a cloud database by pointing
 * POSTGRES_URL at the wrong value. Only loopback hosts are allowed: every
 * checkout's Supabase stack runs on its own machine.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Extracts a normalized lowercase hostname from a database URL, stripping
 * brackets around IPv6 literals (Node's `URL.hostname` keeps `[::1]`).
 * @param {string} databaseUrl
 * @returns {string}
 */
function normalizedHostname(databaseUrl) {
  const rawHost = new URL(databaseUrl).hostname.toLowerCase();
  return rawHost.startsWith("[") && rawHost.endsWith("]")
    ? rawHost.slice(1, -1)
    : rawHost;
}

/**
 * Is this database on this machine? Throws on an unparseable URL.
 * @param {string} databaseUrl
 * @returns {boolean}
 */
export function isLocalDatabaseUrl(databaseUrl) {
  return LOCAL_HOSTS.has(normalizedHostname(databaseUrl));
}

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
