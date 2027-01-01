// Plain JS so the app runtime and the `node`-run scripts share one copy.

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
 * The postgres-js `ssl` option for a connection string: TLS is mandatory for
 * any database that is not on this machine. postgres-js defaults to no TLS and
 * connects in plain text if the URL does not ask for it, so every client passes
 * this explicitly (guarded by pooler-options.test.ts). Local stacks have no
 * TLS; `undefined` leaves the driver's default.
 *
 * `require` encrypts but does not verify the server certificate: Supabase signs
 * it with its own CA, which Node does not trust.
 *
 * An unparseable URL gets `require`, so the driver reports the bad URL.
 *
 * @param {string} databaseUrl
 * @returns {"require" | undefined}
 */
export function databaseSsl(databaseUrl) {
  try {
    return isLocalDatabaseUrl(databaseUrl) ? undefined : "require";
  } catch {
    return "require";
  }
}
