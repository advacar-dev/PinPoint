import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { runInTransactionContext } from "./transaction-context";

const rawDatabaseUrl = process.env["POSTGRES_URL"];

if (!rawDatabaseUrl) {
  throw new Error(
    "Database URL is not set. Set POSTGRES_URL in .env.local or your deployment environment."
  );
}

// Strip surrounding quotes if present (handles both single and double quotes)
const databaseUrl = rawDatabaseUrl.replace(/^["']|["']$/g, "");

/**
 * Persist the database connection across hot reloads in development.
 * This prevents reaching the connection limit (CORE-TEST-001).
 */
const globalForDb = globalThis as unknown as {
  conn: postgres.Sql | undefined;
};

// `prepare: false` is REQUIRED on the Supabase transaction pooler (POSTGRES_URL,
// `…pooler.supabase.com:6543`): it does not support prepared statements, and
// postgres-js's default (`prepare: true`) caused silent COMMIT loss in prod —
// whole write transactions resolved as committed yet never persisted (PP-d8l8,
// incident 2026-06-18). This is the canonical Drizzle + postgres-js + Supabase
// serverless setting; scripts/lib/pg-client.mjs sets it for the same reason.
// See AGENTS.md §7 (canonical endpoint table).
//
// `idle_timeout` and `max` bound what one serverless instance holds on the
// pooler. postgres-js never closes idle connections by default, so a burst of
// ~20 Vercel instances held 166 connections until Vercel retired the instances;
// Supavisor allows 200 clients, so signed-in pages failed with EMAXCONN for
// about five minutes (incident 2026-12-10). Idle connections now close after
// 20 s, so a burst frees its slots within seconds.
//
// `max` stays at postgres-js's default of 10 because of pipelining. When every
// connection is busy, postgres-js v3 writes the next query onto a busy
// connection, and the transaction pooler mishandles that: one query's Parse is
// stranded on a backend that never gets the rest, Postgres cancels it after
// statement_timeout (2 min), and a pipelined query can get another query's
// rows. With `max: 5`, any page running more than 5 queries at once pipelined,
// so pages hung for 2 minutes and then failed with 57014 (incident
// 2026-12-11). At 10, pipelining needs more than 10 concurrent queries on one
// instance; prod logged no 57014 in the 30 days before `max` was lowered.
// This is the interim fix: it lowers how often pipelining happens, not
// whether it can. v3 cannot turn pipelining off: `max_pipeline: 0` also stops
// `sql.begin` from getting its connection, so every transaction fails with
// UNSAFE_TRANSACTION. The real fix is postgres-js v4 (PR #2708) with
// `max_pipeline: 1`, which in v4 means one query in flight per connection.
const conn =
  globalForDb.conn ??
  postgres(databaseUrl, {
    prepare: false,
    max: 10,
    idle_timeout: 20,
    max_lifetime: 60 * 30,
  });
if (process.env.NODE_ENV !== "production") globalForDb.conn = conn;

const baseDb = drizzle(conn, { schema });

/**
 * Tripwire (CORE-ARCH-011, the "Doodle Bug" PP-2053): run every transaction
 * callback inside the in-transaction AsyncLocalStorage context. The side-effect
 * client wrappers (email, Discord, blob, Vault RPC) assert against that context
 * and throw, so a pre-commit external call can never silently slip back in.
 * The wrapper preserves the original `transaction` type exactly.
 */
const baseTransaction = baseDb.transaction.bind(baseDb);
const wrappedTransaction: typeof baseDb.transaction = (callback, config) =>
  baseTransaction((tx) => runInTransactionContext(() => callback(tx)), config);
baseDb.transaction = wrappedTransaction;

export const db = baseDb;

export type Schema = typeof schema;

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;
export type DbTransaction = DbOrTx;
