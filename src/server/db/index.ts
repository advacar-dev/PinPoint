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
// `max` and `idle_timeout` bound what one serverless instance holds on the
// pooler. postgres-js's defaults (10 connections, never closed when idle) let a
// burst of ~20 Vercel instances hold 166 connections until Vercel retired the
// instances; Supavisor allows 200 clients, so signed-in pages failed with
// EMAXCONN for about five minutes (incident 2026-12-10). Idle connections now
// close after 20 s, so a burst frees its slots within seconds.
//
// `max_pipeline: 0` turns off postgres-js pipelining: a query is never written
// to a connection that still has one in flight; it waits in the client's queue.
// The transaction pooler mishandles pipelined queries: one query's Parse is
// stranded on a backend that never gets the rest, Postgres cancels it after
// statement_timeout (2 min), and a pipelined query can get another query's
// rows. With `max: 5`, any page running more than 5 queries at once pipelined,
// so pages hung for 2 minutes and then failed with 57014 (incident 2026-12-11).
// The value is version-specific: in postgres-js v3, 0 means no pipelining (1
// still pipelines one query); in v4 the equivalent is `max_pipeline: 1`.
// v3 reads `max_pipeline` at runtime but its `Options` type omits it, so the
// options are a separate object rather than an inline literal, which would
// fail TypeScript's excess-property check.
const clientOptions = {
  prepare: false,
  max: 5,
  idle_timeout: 20,
  max_lifetime: 60 * 30,
  max_pipeline: 0,
};
const conn = globalForDb.conn ?? postgres(databaseUrl, clientOptions);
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
