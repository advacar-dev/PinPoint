import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";

import { isLocalDatabaseUrl } from "../assert-local-db.mjs";
import {
  extractConcurrentIndexTargets,
  hasNonTransactionalPragma,
  splitExecutableSqlStatements,
} from "../classify-migrations.mjs";
import { describeTarget } from "./db-target.mjs";

export const LOCK_TIMEOUT = "5s";
export const STATEMENT_TIMEOUT = "30s";
export const NON_TRANSACTIONAL_STATEMENT_TIMEOUT = "150s";
export const DEFAULT_OVERALL_TIMEOUT_MS = 180_000;
export const RESET_SESSION_TIMEOUT_MS = 2_000;
export const DEFAULT_MAX_LOCK_RETRIES = 3;
export const DEFAULT_LOCK_RETRY_BACKOFF_MS: readonly number[] = [
  1_000, 2_000, 4_000,
];
export const TRANSACTION_POOLER_PORT = "6543";
export const SQLSTATE_LOCK_NOT_AVAILABLE = "55P03";
export const SQLSTATE_UNDEFINED_TABLE = "42P01";

// Every PostgreSQL SQLSTATE is 5 uppercase alphanumeric chars with at least
// one digit (e.g. 23505, 42P01, 55P03, XX000), distinguishing them from
// 5-letter Node errno codes like EPIPE.
const SAFE_SQLSTATE_RE = /^(?=.*\d)[0-9A-Z]{5}$/;
const SAFE_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_$]{0,62}$/;
const SAFE_RUNTIME_ERROR_CODES = new Set([
  "MIGRATION_PREFLIGHT_ERROR",
  "MIGRATION_TIMEOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "CONNECT_TIMEOUT",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECTION_CLOSED",
  "QUERY_TIMEOUT",
]);

const SQLSTATE_SUMMARIES: Readonly<Record<string, string>> = {
  "08000": "connection_exception",
  "08003": "connection_does_not_exist",
  "08006": "connection_failure",
  "22001": "string_data_right_truncation",
  "22P02": "invalid_text_representation",
  "23502": "not_null_violation",
  "23503": "foreign_key_violation",
  "23505": "unique_violation",
  "23514": "check_violation",
  "25001": "active_sql_transaction",
  "25P02": "in_failed_sql_transaction",
  "28000": "invalid_authorization_specification",
  "28P01": "invalid_password",
  "40001": "serialization_failure",
  "40P01": "deadlock_detected",
  "42501": "insufficient_privilege",
  "42601": "syntax_error",
  "42701": "duplicate_column",
  "42703": "undefined_column",
  "42710": "duplicate_object",
  "42804": "datatype_mismatch",
  "42P01": "undefined_table",
  "42P07": "duplicate_table",
  "53300": "too_many_connections",
  "55P03": "lock_not_available",
  "57014": "query_canceled",
  "57P01": "admin_shutdown",
};

export interface MigrationJournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface MigrationJournal {
  version: string;
  dialect: string;
  entries: MigrationJournalEntry[];
}

export interface ConcurrentIndexTarget {
  schema: string | null;
  name: string;
  ifNotExists: boolean;
  statement: string;
}

export interface LoadedMigration {
  idx: number;
  tag: string;
  hash: string;
  folderMillis: number;
  sql: readonly string[];
  nonTransactional: boolean;
  concurrentIndexes: readonly ConcurrentIndexTarget[];
}

export type PendingMigrationBatch =
  | {
      readonly kind: "transactional";
      readonly migrations: readonly LoadedMigration[];
    }
  | {
      readonly kind: "non-transactional";
      readonly migration: LoadedMigration;
    };

export type ConnectionResolution =
  | { readonly ok: true; readonly connectionString: string }
  | {
      readonly ok: false;
      readonly code:
        | "missing-non-pooling"
        | "missing-url"
        | "transaction-pooler"
        | "missing-deploy-gate";
      readonly message: string;
    };

export interface SanitizedMigrationError {
  readonly migrationTag: string | null;
  readonly sqlstate: string | null;
  readonly summary: string;
  readonly schemaName: string | null;
  readonly tableName: string | null;
  readonly columnName: string | null;
  readonly constraintName: string | null;
  readonly isLockTimeout: boolean;
  readonly isUndefinedTable: boolean;
}

export class MigrationPreflightError extends Error {
  readonly code = "MIGRATION_PREFLIGHT_ERROR";

  constructor(reason: string) {
    super(`Migration preflight failed: ${reason}`);
    this.name = "MigrationPreflightError";
  }
}

export class MigrationOverallTimeoutError extends Error {
  readonly code = "MIGRATION_TIMEOUT";

  constructor(timeoutMs: number) {
    super(`Migration run exceeded overall timeout of ${timeoutMs}ms`);
    this.name = "MigrationOverallTimeoutError";
  }
}

export class MigrationExecutionError extends Error {
  readonly sanitized: SanitizedMigrationError;

  constructor(sanitized: SanitizedMigrationError) {
    super(
      `Migration failed (${sanitized.migrationTag ?? "unknown"}: ${sanitized.sqlstate ?? sanitized.summary})`
    );
    this.name = "MigrationExecutionError";
    this.sanitized = sanitized;
  }
}

export type MigrationQueryParam = string | number;

export interface MigrationTxExecutor {
  query(
    text: string,
    params?: MigrationQueryParam[]
  ): Promise<Record<string, unknown>[]>;
  executeUnsafe(statement: string): Promise<void>;
}

export interface MigrationSqlExecutor extends MigrationTxExecutor {
  inTransaction(fn: (tx: MigrationTxExecutor) => Promise<void>): Promise<void>;
  cancelOnTimeout?(): Promise<void> | void;
}

export interface RunMigrationsOptions {
  migrationsFolder: string;
  migrationsSchema?: string;
  migrationsTable?: string;
  overallTimeoutMs?: number;
  maxLockRetries?: number;
  lockRetryBackoffMs?: readonly number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface RunMigrationsResult {
  totalJournalEntries: number;
  alreadyAppliedCount: number;
  appliedTags: string[];
  lockRetries: number;
  cleanedInvalidIndexes: string[];
}

/**
 * Returns true if `connectionString` targets the `:6543` transaction pooler.
 */
export function isTransactionPoolerUrl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    return parsed.port === TRANSACTION_POOLER_PORT;
  } catch {
    return /:6543(?:\/|\?|$)/.test(connectionString);
  }
}

/**
 * Strict opt-in check for `DEPLOY_GATE_MIGRATE=1`.
 * Only the exact value `"1"` (ignoring surrounding whitespace) counts.
 */
export function isDeployGateMigrateEnabled(value: string | undefined): boolean {
  return value?.trim() === "1";
}

function isLocalTarget(
  connectionString: string,
  env: Readonly<Record<string, string | undefined>>
): boolean {
  try {
    return isLocalDatabaseUrl(connectionString, env);
  } catch {
    return false;
  }
}

/**
 * Resolves and validates the migration connection endpoint and required guards:
 *  - In Vercel production, requires `POSTGRES_URL_NON_POOLING`.
 *  - Unconditionally refuses the `:6543` transaction pooler.
 *  - Unconditionally requires `DEPLOY_GATE_MIGRATE=1` for any non-local DB.
 */
export function resolveMigrationConnection(
  env: Readonly<Record<string, string | undefined>>
): ConnectionResolution {
  const isVercelProduction = env["VERCEL_ENV"] === "production";
  const nonPooling = env["POSTGRES_URL_NON_POOLING"];

  if (isVercelProduction && !nonPooling) {
    return {
      ok: false,
      code: "missing-non-pooling",
      message:
        "❌ POSTGRES_URL_NON_POOLING is required in production but is unset.\n" +
        "   Refusing to fall back to the :6543 transaction pooler (POSTGRES_URL) for DDL.",
    };
  }

  const connectionString = nonPooling ?? env["POSTGRES_URL"];
  if (!connectionString) {
    return {
      ok: false,
      code: "missing-url",
      message:
        "❌ No database connection string found (checked POSTGRES_URL_NON_POOLING, POSTGRES_URL)",
    };
  }

  if (isTransactionPoolerUrl(connectionString)) {
    return {
      ok: false,
      code: "transaction-pooler",
      message:
        `❌ Refusing to run migrations against transaction pooler :${TRANSACTION_POOLER_PORT}.\n` +
        `   Target: ${describeTarget(connectionString)}\n` +
        "   DDL requires the session pooler (:5432, POSTGRES_URL_NON_POOLING) or a direct endpoint.",
    };
  }

  if (
    !isLocalTarget(connectionString, env) &&
    !isDeployGateMigrateEnabled(env["DEPLOY_GATE_MIGRATE"])
  ) {
    return {
      ok: false,
      code: "missing-deploy-gate",
      message:
        "❌ Refusing to run migrations against a non-local database without DEPLOY_GATE_MIGRATE=1.\n" +
        `   Target: ${describeTarget(connectionString)}\n` +
        "   Production migrations run through the Deploy Gate workflow (which sets DEPLOY_GATE_MIGRATE=1).",
    };
  }

  return { ok: true, connectionString };
}

function readRecordProp(
  obj: Record<string, unknown>,
  key: string
): string | null {
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function readSafeIdentifier(
  obj: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const val = readRecordProp(obj, key);
    if (val !== null && SAFE_IDENTIFIER_RE.test(val)) {
      return val;
    }
  }
  return null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Extracts strictly PII-free diagnostic fields from an error (and its `cause`
 * chain). NEVER reads or returns raw Postgres `message`, `detail`, `hint`,
 * `where`, `query`, `parameters`, or `stack` (CORE-SEC-007, Blocker B5).
 */
export function sanitizeMigrationError(
  error: unknown,
  migrationTag: string | null = null
): SanitizedMigrationError {
  let sqlstate: string | null = null;
  let runtimeCode: string | null = null;
  let schemaName: string | null = null;
  let tableName: string | null = null;
  let columnName: string | null = null;
  let constraintName: string | null = null;

  let current: unknown = error;
  for (let depth = 0; depth < 5 && isObjectRecord(current); depth += 1) {
    const rawCode = readRecordProp(current, "code");
    if (rawCode !== null) {
      if (runtimeCode === null && SAFE_RUNTIME_ERROR_CODES.has(rawCode)) {
        runtimeCode = rawCode;
      } else if (sqlstate === null && SAFE_SQLSTATE_RE.test(rawCode)) {
        sqlstate = rawCode;
      }
    }

    schemaName ??= readSafeIdentifier(current, ["schema_name", "schema"]);
    tableName ??= readSafeIdentifier(current, ["table_name", "table"]);
    columnName ??= readSafeIdentifier(current, ["column_name", "column"]);
    constraintName ??= readSafeIdentifier(current, [
      "constraint_name",
      "constraint",
    ]);

    current = current["cause"];
  }

  let summary: string;
  if (sqlstate !== null) {
    summary = SQLSTATE_SUMMARIES[sqlstate] ?? "postgres_error";
  } else if (runtimeCode === "MIGRATION_PREFLIGHT_ERROR") {
    summary = "migration_preflight_error";
  } else if (runtimeCode === "MIGRATION_TIMEOUT") {
    summary =
      "overall_migration_timeout (connection closed; in-flight DDL outcome may be unknown — inspect database state before retrying)";
  } else if (runtimeCode !== null) {
    summary = `connection_error (${runtimeCode})`;
  } else {
    summary = "unexpected_migration_error";
  }

  return {
    migrationTag,
    sqlstate,
    summary,
    schemaName,
    tableName,
    columnName,
    constraintName,
    isLockTimeout: sqlstate === SQLSTATE_LOCK_NOT_AVAILABLE,
    isUndefinedTable: sqlstate === SQLSTATE_UNDEFINED_TABLE,
  };
}

/**
 * Formats a `SanitizedMigrationError` for public CI/Actions logs with zero PII.
 */
export function formatSanitizedMigrationError(
  sanitized: SanitizedMigrationError
): string {
  const lines = ["❌ Migration failed (details scrubbed for PII safety):"];
  if (sanitized.migrationTag !== null) {
    lines.push(`   Migration:  ${sanitized.migrationTag}`);
  }
  if (sanitized.sqlstate !== null) {
    lines.push(`   SQLSTATE:   ${sanitized.sqlstate}`);
  }
  lines.push(`   Summary:    ${sanitized.summary}`);
  if (sanitized.schemaName !== null) {
    lines.push(`   Schema:     ${sanitized.schemaName}`);
  }
  if (sanitized.tableName !== null) {
    lines.push(`   Table:      ${sanitized.tableName}`);
  }
  if (sanitized.columnName !== null) {
    lines.push(`   Column:     ${sanitized.columnName}`);
  }
  if (sanitized.constraintName !== null) {
    lines.push(`   Constraint: ${sanitized.constraintName}`);
  }
  return lines.join("\n");
}

function isMigrationJournalEntry(
  value: unknown
): value is MigrationJournalEntry {
  return (
    isObjectRecord(value) &&
    typeof value["idx"] === "number" &&
    typeof value["version"] === "string" &&
    typeof value["when"] === "number" &&
    typeof value["tag"] === "string" &&
    typeof value["breakpoints"] === "boolean"
  );
}

/**
 * Reads Drizzle migrations using Drizzle's own `readMigrationFiles` (so hashes
 * and `folderMillis` match by construction) enriched with journal tags and
 * `-- pinpoint:non-transactional` metadata.
 */
export function loadMigrationsFromFolder(
  migrationsFolder: string
): LoadedMigration[] {
  const journalPath = join(migrationsFolder, "meta", "_journal.json");
  let parsedJournal: unknown;
  try {
    parsedJournal = JSON.parse(readFileSync(journalPath, "utf8"));
  } catch {
    throw new MigrationPreflightError("unreadable or invalid Drizzle journal");
  }
  if (
    !isObjectRecord(parsedJournal) ||
    !Array.isArray(parsedJournal["entries"])
  ) {
    throw new MigrationPreflightError("invalid Drizzle journal structure");
  }

  const rawEntries: unknown[] = parsedJournal["entries"];
  const entries: MigrationJournalEntry[] = [];
  for (const item of rawEntries) {
    if (!isMigrationJournalEntry(item)) {
      throw new MigrationPreflightError("malformed Drizzle journal entry");
    }
    entries.push(item);
  }
  let drizzleMetas: ReturnType<typeof readMigrationFiles>;
  try {
    drizzleMetas = readMigrationFiles({ migrationsFolder });
  } catch {
    throw new MigrationPreflightError("failed to read Drizzle migration files");
  }

  if (entries.length !== drizzleMetas.length) {
    throw new MigrationPreflightError(
      "journal entry count does not match migration files"
    );
  }

  return entries.map((entry, idx) => {
    const meta = drizzleMetas[idx];
    if (!meta) {
      throw new MigrationPreflightError("missing migration metadata entry");
    }
    let rawSql: string;
    try {
      rawSql = readFileSync(join(migrationsFolder, `${entry.tag}.sql`), "utf8");
    } catch {
      throw new MigrationPreflightError("missing migration SQL file");
    }
    const nonTransactional = hasNonTransactionalPragma(rawSql);
    const concurrentIndexes = nonTransactional
      ? extractConcurrentIndexTargets(rawSql)
      : [];
    // For non-transactional migrations, always split into individual statements
    // even if a file omits `--> statement-breakpoint`, because Postgres wraps
    // multi-statement protocol messages in an implicit transaction block.
    const statements = nonTransactional
      ? meta.sql.flatMap((chunk) => splitExecutableSqlStatements(chunk))
      : meta.sql;

    return {
      idx: entry.idx,
      tag: entry.tag,
      hash: meta.hash,
      folderMillis: meta.folderMillis,
      sql: statements,
      nonTransactional,
      concurrentIndexes,
    };
  });
}

/**
 * Partitions pending migrations into contiguous transactional batches and
 * isolated `-- pinpoint:non-transactional` migrations.
 *
 * When there are no non-transactional pending migrations, all pending
 * migrations run in ONE atomic transaction (matching Drizzle's `migrate()`).
 */
export function partitionPendingMigrations(
  migrations: readonly LoadedMigration[],
  lastAppliedCreatedAt: number | null
): PendingMigrationBatch[] {
  const pending = migrations.filter(
    (migration) =>
      lastAppliedCreatedAt === null ||
      migration.folderMillis > lastAppliedCreatedAt
  );

  const batches: PendingMigrationBatch[] = [];
  let currentTx: LoadedMigration[] = [];

  for (const migration of pending) {
    if (migration.nonTransactional) {
      if (currentTx.length > 0) {
        batches.push({ kind: "transactional", migrations: currentTx });
        currentTx = [];
      }
      batches.push({ kind: "non-transactional", migration });
    } else {
      currentTx.push(migration);
    }
  }

  if (currentTx.length > 0) {
    batches.push({ kind: "transactional", migrations: currentTx });
  }

  return batches;
}

function quoteIdent(identifier: string): string {
  if (!SAFE_IDENTIFIER_RE.test(identifier)) {
    throw new MigrationPreflightError("unsafe SQL identifier");
  }
  return `"${identifier}"`;
}

function remainingTimeMs(
  deadlineMs: number,
  overallTimeoutMs: number,
  now: () => number
): number {
  const remaining = deadlineMs - now();
  if (remaining <= 0) {
    throw new MigrationOverallTimeoutError(overallTimeoutMs);
  }
  return remaining;
}

async function withOverallTimeout<T>(
  operation: () => Promise<T>,
  deadlineMs: number,
  overallTimeoutMs: number,
  now: () => number,
  onTimeout?: () => Promise<void> | void
): Promise<T> {
  const remaining = remainingTimeMs(deadlineMs, overallTimeoutMs, now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      Promise.resolve(onTimeout?.()).catch(() => undefined);
      reject(new MigrationOverallTimeoutError(overallTimeoutMs));
    }, remaining);
  });

  try {
    return await Promise.race([operation(), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function runBoundedReset(
  operation: () => Promise<void>,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([operation().catch(() => undefined), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function cleanupInvalidConcurrentIndexes(
  executor: MigrationSqlExecutor,
  targets: readonly ConcurrentIndexTarget[],
  log: (line: string) => void
): Promise<string[]> {
  if (targets.length === 0) return [];

  const names = [...new Set(targets.map((target) => target.name))].filter(
    (name) => SAFE_IDENTIFIER_RE.test(name)
  );
  if (names.length === 0) return [];

  // Pass a comma-separated string of validated SQL identifiers (never contains
  // commas) so postgres.unsafe and PGlite handle it identically without array
  // parameter serialization quirks.
  const invalidRows = await executor.query(
    `SELECT n.nspname AS schema_name, c.relname AS index_name
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT i.indisvalid
       AND c.relname = ANY(string_to_array($1, ','))`,
    [names.join(",")]
  );

  const dropped: string[] = [];
  for (const row of invalidRows) {
    const schemaName = row["schema_name"];
    const indexName = row["index_name"];
    if (
      typeof schemaName !== "string" ||
      typeof indexName !== "string" ||
      !SAFE_IDENTIFIER_RE.test(schemaName) ||
      !SAFE_IDENTIFIER_RE.test(indexName)
    ) {
      continue;
    }

    const matchesTarget = targets.some(
      (target) =>
        target.name === indexName &&
        (target.schema === null || target.schema === schemaName)
    );
    if (!matchesTarget) continue;

    const qualified = `${quoteIdent(schemaName)}.${quoteIdent(indexName)}`;
    log(`🧹 Dropping INVALID concurrent index before retry: ${qualified}`);
    await executor.executeUnsafe(
      `DROP INDEX CONCURRENTLY IF EXISTS ${qualified}`
    );
    dropped.push(`${schemaName}.${indexName}`);
  }

  return dropped;
}

/**
 * Executes pending Drizzle migrations with:
 *  - Server-side `lock_timeout = '5s'` (retried up to `maxLockRetries` times
 *    on SQLSTATE `55P03` with backoff)
 *  - Server-side `statement_timeout = '30s'`
 *  - Overall run timeout (`overallTimeoutMs`, default 180s)
 *  - Atomic transactional execution for normal migrations and out-of-transaction
 *    execution with `INVALID` index cleanup for `-- pinpoint:non-transactional`
 *    migrations
 *  - PII-scrubbed `MigrationExecutionError` on any failure
 */
export async function runMigrations(
  executor: MigrationSqlExecutor,
  options: RunMigrationsOptions
): Promise<RunMigrationsResult> {
  const migrationsSchema = options.migrationsSchema ?? "drizzle";
  const migrationsTable = options.migrationsTable ?? "__drizzle_migrations";
  const overallTimeoutMs =
    options.overallTimeoutMs ?? DEFAULT_OVERALL_TIMEOUT_MS;
  const maxLockRetries = options.maxLockRetries ?? DEFAULT_MAX_LOCK_RETRIES;
  const lockRetryBackoffMs =
    options.lockRetryBackoffMs ?? DEFAULT_LOCK_RETRY_BACKOFF_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? ((line: string) => console.log(line));

  const deadlineMs = now() + overallTimeoutMs;

  let activeTag: string | null = null;
  let lockRetries = 0;
  const appliedTags: string[] = [];
  const cleanedInvalidIndexes: string[] = [];

  const timeoutState = { timedOut: false };
  const cancelOnTimeout = () => {
    timeoutState.timedOut = true;
    return executor.cancelOnTimeout?.();
  };

  try {
    const schemaIdent = quoteIdent(migrationsSchema);
    const tableIdent = quoteIdent(migrationsTable);
    const loaded = loadMigrationsFromFolder(options.migrationsFolder);
    await withOverallTimeout(
      async () => {
        await executor.executeUnsafe(
          `CREATE SCHEMA IF NOT EXISTS ${schemaIdent}`
        );
        await executor.executeUnsafe(
          `CREATE TABLE IF NOT EXISTS ${schemaIdent}.${tableIdent} (
            id SERIAL PRIMARY KEY,
            hash text NOT NULL,
            created_at bigint
          )`
        );
      },
      deadlineMs,
      overallTimeoutMs,
      now,
      cancelOnTimeout
    );

    const appliedRows = await withOverallTimeout(
      () =>
        executor.query(
          `SELECT hash, created_at FROM ${schemaIdent}.${tableIdent} ORDER BY created_at ASC`
        ),
      deadlineMs,
      overallTimeoutMs,
      now,
      cancelOnTimeout
    );

    const lastAppliedCreatedAt =
      appliedRows.length > 0
        ? Math.max(...appliedRows.map((row) => Number(row["created_at"])))
        : null;

    const batches = partitionPendingMigrations(loaded, lastAppliedCreatedAt);
    const pendingCount = batches.reduce(
      (sum, batch) =>
        sum + (batch.kind === "transactional" ? batch.migrations.length : 1),
      0
    );

    if (pendingCount === 0) {
      log("✅ All migrations already applied, nothing to do");
      return {
        totalJournalEntries: loaded.length,
        alreadyAppliedCount: appliedRows.length,
        appliedTags,
        lockRetries,
        cleanedInvalidIndexes,
      };
    }

    log(`⏳ Applying ${pendingCount} pending migration(s)...`);

    const executeWithLockRetry = async (
      label: string,
      fn: () => Promise<void>
    ): Promise<void> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await withOverallTimeout(
            fn,
            deadlineMs,
            overallTimeoutMs,
            now,
            cancelOnTimeout
          );
          return;
        } catch (err) {
          const sanitized = sanitizeMigrationError(err, activeTag);
          if (sanitized.isLockTimeout && attempt < maxLockRetries) {
            const delayMs =
              lockRetryBackoffMs[attempt] ??
              lockRetryBackoffMs[lockRetryBackoffMs.length - 1] ??
              1_000;
            lockRetries += 1;
            log(
              `⚠️  Lock timeout (${SQLSTATE_LOCK_NOT_AVAILABLE}) on ${activeTag ?? label}; retry ${attempt + 1}/${maxLockRetries} in ${delayMs}ms...`
            );
            const remaining = remainingTimeMs(
              deadlineMs,
              overallTimeoutMs,
              now
            );
            if (delayMs >= remaining) {
              await Promise.resolve(cancelOnTimeout()).catch(() => undefined);
              throw new MigrationOverallTimeoutError(overallTimeoutMs);
            }
            await sleep(delayMs);
            continue;
          }
          throw new MigrationExecutionError(sanitized);
        }
      }
    };

    for (const batch of batches) {
      if (batch.kind === "transactional") {
        const firstTag = batch.migrations[0]?.tag ?? "batch";
        await executeWithLockRetry(firstTag, async () => {
          await executor.inTransaction(async (tx) => {
            await tx.executeUnsafe(
              `SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`
            );
            await tx.executeUnsafe(
              `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`
            );
            for (const migration of batch.migrations) {
              activeTag = migration.tag;
              for (const stmt of migration.sql) {
                if (stmt.trim().length === 0) continue;
                await tx.executeUnsafe(stmt);
              }
              await tx.query(
                `INSERT INTO ${schemaIdent}.${tableIdent} ("hash", "created_at") VALUES ($1, $2)`,
                [migration.hash, migration.folderMillis]
              );
            }
          });
        });
        for (const migration of batch.migrations) {
          appliedTags.push(migration.tag);
        }
      } else {
        const { migration } = batch;
        activeTag = migration.tag;
        log(
          `🔓 Running non-transactional migration outside transaction: ${migration.tag}`
        );
        const executableStatements = migration.sql.filter(
          (stmt) => stmt.trim().length > 0
        );
        // Track completed statements so a lock-timeout retry resumes at the
        // failed statement instead of re-running already-committed statements.
        let nextStatementIdx = 0;
        try {
          await executeWithLockRetry(migration.tag, async () => {
            await executor.executeUnsafe(
              `SET lock_timeout = '${LOCK_TIMEOUT}'`
            );
            await executor.executeUnsafe(
              `SET statement_timeout = '${NON_TRANSACTIONAL_STATEMENT_TIMEOUT}'`
            );
            const dropped = await cleanupInvalidConcurrentIndexes(
              executor,
              migration.concurrentIndexes,
              log
            );
            cleanedInvalidIndexes.push(...dropped);

            for (
              let i = nextStatementIdx;
              i < executableStatements.length;
              i += 1
            ) {
              const stmt = executableStatements[i];
              if (!stmt) continue;
              await executor.executeUnsafe(stmt);
              nextStatementIdx = i + 1;
            }

            await executor.query(
              `INSERT INTO ${schemaIdent}.${tableIdent} ("hash", "created_at") VALUES ($1, $2)`,
              [migration.hash, migration.folderMillis]
            );
          });
        } finally {
          if (!timeoutState.timedOut) {
            await runBoundedReset(
              () => executor.executeUnsafe("RESET statement_timeout"),
              RESET_SESSION_TIMEOUT_MS
            );
            await runBoundedReset(
              () => executor.executeUnsafe("RESET lock_timeout"),
              RESET_SESSION_TIMEOUT_MS
            );
          }
        }
        appliedTags.push(migration.tag);
      }
    }

    log(`✅ Migrations completed successfully (${appliedTags.length} applied)`);
    return {
      totalJournalEntries: loaded.length,
      alreadyAppliedCount: appliedRows.length,
      appliedTags,
      lockRetries,
      cleanedInvalidIndexes,
    };
  } catch (err) {
    if (err instanceof MigrationExecutionError) throw err;
    throw new MigrationExecutionError(sanitizeMigrationError(err, activeTag));
  }
}
