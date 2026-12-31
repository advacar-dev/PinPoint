import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * How another process finds the dev:lite running in this checkout. Plain JS so
 * scripts run by bare `node` can use it too.
 */

/** Written by cli.ts while dev:lite runs, removed when it stops. */
export const stateFile = fileURLToPath(
  new URL("../../tmp/dev-lite/running.json", import.meta.url)
);

const stateSchema = z.object({
  pid: z.number(),
  apiUrl: z.string().optional(),
  siteUrl: z.string().optional(),
});

/** @typedef {z.infer<typeof stateSchema>} RunState */

/**
 * @param {number} pid
 * @returns {boolean}
 */
export function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a dev:lite backend answers at this Supabase URL.
 *
 * @param {string} apiUrl
 * @returns {Promise<boolean>}
 */
export async function isLiteBackend(apiUrl) {
  try {
    const response = await fetch(new URL("/auth/v1/health", apiUrl), {
      signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json();
    return response.ok && body?.name === "dev-lite";
  } catch {
    return false;
  }
}

/**
 * The dev:lite running in this checkout. Leftovers from a crash don't count.
 * `apiUrl` and `siteUrl` are missing while it is still starting.
 *
 * @param {string} [file]
 * @returns {Promise<RunState | null>}
 */
export async function findRunning(file = stateFile) {
  if (!existsSync(file)) return null;
  const state = stateSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  if (!processExists(state.pid)) return null;
  if (!state.apiUrl) return state; // still starting
  // A recycled pid would not also answer on the recorded port.
  return (await isLiteBackend(state.apiUrl)) ? state : null;
}
