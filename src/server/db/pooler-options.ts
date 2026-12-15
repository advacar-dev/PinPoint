import type postgres from "postgres";

/**
 * Canonical postgres-js runtime options for the Supabase Supavisor
 * transaction pooler (`:6543` in prod, local `[db.pooler]` in tests/CI).
 *
 * - `prepare: false`: required on the transaction pooler (`PP-d8l8`, silent
 *   COMMIT loss incident 2026-06-18).
 * - `idle_timeout: 20` + `max: 10`: bounds what one serverless instance holds
 *   on the pooler (EMAXCONN incident 2026-12-10).
 * - `max_pipeline: 1`: one query in flight per connection; Supavisor < 2.10
 *   drops or misroutes pipelined replies (incident 2026-12-11, `#2733`).
 * - `query_timeout: 7`: backstop if the pooler goes silent instead of holding
 *   a request until Vercel's 300 s limit.
 */
export const RUNTIME_POOLER_OPTIONS = {
  prepare: false,
  max: 10,
  idle_timeout: 20,
  max_lifetime: 60 * 30,
  max_pipeline: 1,
  query_timeout: 7,
} as const satisfies postgres.Options<Record<string, postgres.PostgresType>>;
