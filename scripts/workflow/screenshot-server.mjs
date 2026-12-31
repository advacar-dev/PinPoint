/**
 * Which local server pr-screenshots.mjs shoots, and how it signs in there.
 *
 * Two servers can serve this checkout: `pnpm run dev:lite` (no Docker) and
 * `pnpm run dev` (the full Supabase stack). They need different sign-ins. The
 * full stack's sign-in step resets the local Supabase database, so a server is
 * only treated as full stack once it has shown that it uses this checkout's.
 */

import { readFileSync } from "node:fs";
import { createServerClient } from "@supabase/ssr";

import { isLiteBackend } from "../dev-lite/run-state.mjs";

const USERS_PATH = new URL("../../src/test/data/users.json", import.meta.url);
const START_HINT =
  "Start one in another terminal with `pnpm run dev:lite` (no Docker needed), then run this again.";

/**
 * Pick the address to shoot: a PORT set in the shell, then this checkout's
 * dev:lite, then the port `pnpm run dev` uses. dev:lite goes first because its
 * state file proves it serves this checkout.
 *
 * @param {{
 *   shellPort: string | undefined,
 *   lite: import("../dev-lite/run-state.mjs").RunState | null,
 *   envPort: string | undefined,
 * }} found `envPort` is PORT from .env.local
 * @returns {{ baseUrl: string, reason: string, otherUrl: string | null }}
 *   `otherUrl` is where a second server would be, if one is running
 */
export function chooseServer({ shellPort, lite, envPort }) {
  if (shellPort) {
    return {
      baseUrl: `http://localhost:${shellPort}`,
      reason: `PORT=${shellPort} is set`,
      otherUrl: null,
    };
  }
  const devUrl = `http://localhost:${envPort || "3000"}`;
  if (!lite) {
    return {
      baseUrl: devUrl,
      reason: "dev:lite is not running in this checkout",
      otherUrl: null,
    };
  }
  if (!lite.siteUrl) {
    throw new Error(
      "dev:lite is still starting. Run this again once it prints the site address."
    );
  }
  return {
    baseUrl: lite.siteUrl,
    reason: "dev:lite is running in this checkout",
    otherUrl: devUrl === lite.siteUrl ? null : devUrl,
  };
}

/** @param {string} baseUrl */
export async function isServerReachable(baseUrl) {
  try {
    // A closed port fails at once; the wait is for a first request compiling.
    const res = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Wait for the site to answer. dev:lite records its address a few seconds
 * before Next.js serves it, and the first request also compiles.
 *
 * @param {string} baseUrl
 * @param {number} timeoutMs
 */
export async function waitForServer(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!(await isServerReachable(baseUrl))) {
    if (Date.now() >= deadline) {
      throw new Error(
        `No PinPoint server answers at ${baseUrl}. ${START_HINT}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * The Supabase URL a running PinPoint server uses, read from the
 * Content-Security-Policy src/proxy.ts sends, or null if there is none.
 *
 * @param {string} baseUrl
 * @returns {Promise<string | null>}
 */
async function readSupabaseUrl(baseUrl) {
  // Signed out, /settings is a redirect from the proxy: no page to compile.
  const response = await fetch(`${baseUrl}/settings`, {
    redirect: "manual",
    headers: { "x-skip-autologin": "true" },
    signal: AbortSignal.timeout(60_000),
  });
  const policy = response.headers.get("content-security-policy") ?? "";
  return (
    /connect-src 'self' (https?:\/\/[^\s;*]+)(?=[\s;])/.exec(policy)?.[1] ??
    null
  );
}

/**
 * Tell dev:lite from the full stack by asking the server's own backend, and
 * refuse a server that uses neither dev:lite nor this checkout's stack.
 *
 * @param {string} baseUrl
 * @param {string | undefined} stackUrl NEXT_PUBLIC_SUPABASE_URL of this checkout
 * @returns {Promise<{ kind: "lite", apiUrl: string } | { kind: "full" }>}
 */
export async function identifyBackend(baseUrl, stackUrl) {
  const supabaseUrl = await readSupabaseUrl(baseUrl);
  if (supabaseUrl && (await isLiteBackend(supabaseUrl))) {
    return { kind: "lite", apiUrl: supabaseUrl };
  }
  if (
    supabaseUrl &&
    stackUrl &&
    new URL(supabaseUrl).origin === new URL(stackUrl).origin
  ) {
    return { kind: "full" };
  }
  throw new Error(
    `The server at ${baseUrl} does not belong to this checkout. ${START_HINT}`
  );
}

/**
 * Sign a sample user in to dev:lite. Returns Playwright storage state and
 * writes no file: a dev:lite session saved in e2e/.auth/ would look valid to
 * the full stack.
 *
 * @param {{ apiUrl: string, baseUrl: string, role: string }} options
 */
export async function signInToLite({ apiUrl, baseUrl, role }) {
  const { email, password } = JSON.parse(readFileSync(USERS_PATH, "utf8"))[
    role
  ];
  /** @type {Map<string, string>} */
  const jar = new Map();
  // The client the app uses, so the cookie names and encoding are the app's.
  // dev:lite does not check the publishable key.
  const supabase = createServerClient(apiUrl, "dev-lite", {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) jar.set(name, value);
      },
    },
  });
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    throw new Error(
      `Could not sign in to dev:lite as the sample ${role} (${email}): ${error.message}. If you changed the sample users, stop dev:lite and restore them with \`pnpm run dev:lite --reset\`.`
    );
  }
  // Without this, dev:lite would sign a lost session back in as the admin.
  jar.set("skip_autologin", "true");
  return {
    cookies: [...jar].map(([name, value]) => ({
      name,
      value,
      domain: new URL(baseUrl).hostname,
      path: "/",
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: /** @type {const} */ ("Lax"),
    })),
    origins: [],
  };
}
