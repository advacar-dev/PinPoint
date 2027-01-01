import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseSsl } from "./connection-security.mjs";
import * as schema from "./schema";
import { RUNTIME_POOLER_OPTIONS } from "./pooler-options";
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
// `max_pipeline: 1` is REQUIRED on the transaction pooler: one query in flight
// per connection. postgres-js otherwise writes queries onto a connection that
// is still waiting on an earlier one (pipelining), and Supavisor before 2.10
// mishandles that: it hands the server connection back at the first
// ReadyForQuery and drops or misroutes the pipelined query's reply. The query
// never settles, so the request hangs until Vercel's 300 s limit; a backend
// left mid-query later fails an unrelated request with 57014; and locally a
// pipelined reply reached a different client. Once `max: 5` let a single page
// cross the pool size, this hung prod pages for hours (incident 2026-12-11).
// postgres-js v3 had no safe setting: its `max_pipeline: 0` also stopped
// `sql.begin` from getting a connection, so every transaction failed with
// UNSAFE_TRANSACTION. In v4, 1 is the minimum and means no pipelining.
// scripts/lib/pg-client.mjs and the migration scripts set it for the same
// reason; src/server/db/pooler-options.test.ts fails if any of them drops it.
//
// `query_timeout` is the backstop if the pooler goes silent anyway: a query
// that has not settled after 7 s, waiting for a connection and running
// together, is canceled and rejects with QUERY_TIMEOUT instead of holding the
// request for 300 s. This client connects as `postgres`, which has no
// statement_timeout of its own (only the cluster's 2 min); 7 s sits just under
// the 8 s Supabase gives its API roles (`authenticated`, `authenticator`).
const conn =
  globalForDb.conn ??
  postgres(databaseUrl, {
    ...RUNTIME_POOLER_OPTIONS,
    ssl: databaseSsl(databaseUrl),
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
