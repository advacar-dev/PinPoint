import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatSanitizedMigrationError,
  LOCK_TIMEOUT,
  MigrationExecutionError,
  NON_TRANSACTIONAL_STATEMENT_TIMEOUT,
  resolveMigrationConnection,
  runMigrations,
  sanitizeMigrationError,
  SQLSTATE_LOCK_NOT_AVAILABLE,
  SQLSTATE_UNDEFINED_TABLE,
  STATEMENT_TIMEOUT,
  type MigrationQueryParam,
  type MigrationSqlExecutor,
  type MigrationTxExecutor,
} from "../../../../scripts/lib/migration-runner";
import {
  DRIZZLE_STATEMENT_BREAKPOINT,
  NON_TRANSACTIONAL_PRAGMA,
} from "../../../../scripts/classify-migrations.mjs";

const tempDirs: string[] = [];

function makeMigrationFolder(
  migrations: { tag: string; when: number; sql: string }[]
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migration-runner-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "meta"), { recursive: true });
  writeFileSync(
    path.join(dir, "meta", "_journal.json"),
    JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: migrations.map((m, idx) => ({
        idx,
        version: "7",
        when: m.when,
        tag: m.tag,
        breakpoints: true,
      })),
    })
  );
  for (const m of migrations) {
    writeFileSync(path.join(dir, `${m.tag}.sql`), m.sql);
  }
  return dir;
}

interface FakeCall {
  inTx: boolean;
  kind: "query" | "unsafe";
  sql: string;
  params?: MigrationQueryParam[];
}

function createFakeExecutor(options?: {
  appliedRows?: { hash: string; created_at: number }[];
  invalidIndexesByAttempt?: Record<
    number,
    { schema_name: string; index_name: string }[]
  >;
  onExecuteUnsafe?: (
    sql: string,
    inTx: boolean,
    attempt: number
  ) => void | Promise<void>;
  onCancelOnTimeout?: () => void;
}) {
  const calls: FakeCall[] = [];
  const applied = [...(options?.appliedRows ?? [])];
  let txCount = 0;
  let unsafeAttempt = 0;
  let invalidQueryCount = 0;

  const makeRunner = (inTx: boolean): MigrationTxExecutor => ({
    query(
      text: string,
      params: MigrationQueryParam[] = []
    ): Promise<Record<string, unknown>[]> {
      calls.push({ inTx, kind: "query", sql: text, params });
      if (text.includes('FROM "drizzle"."__drizzle_migrations"')) {
        return Promise.resolve(
          applied.map((row) => ({
            hash: row.hash,
            created_at: String(row.created_at),
          }))
        );
      }
      if (text.includes('INSERT INTO "drizzle"."__drizzle_migrations"')) {
        applied.push({
          hash: String(params[0]),
          created_at: Number(params[1]),
        });
        return Promise.resolve([]);
      }
      if (text.includes("FROM pg_index")) {
        const rows =
          options?.invalidIndexesByAttempt?.[invalidQueryCount] ?? [];
        invalidQueryCount += 1;
        return Promise.resolve(rows);
      }
      return Promise.resolve([]);
    },
    async executeUnsafe(statement: string): Promise<void> {
      calls.push({ inTx, kind: "unsafe", sql: statement });
      if (
        !statement.startsWith("CREATE SCHEMA") &&
        !statement.startsWith('CREATE TABLE IF NOT EXISTS "drizzle"') &&
        !statement.startsWith("SET ") &&
        !statement.startsWith("DROP INDEX CONCURRENTLY")
      ) {
        unsafeAttempt += 1;
      }
      await options?.onExecuteUnsafe?.(statement, inTx, unsafeAttempt);
    },
  });

  const executor: MigrationSqlExecutor = {
    ...makeRunner(false),
    async inTransaction(
      fn: (tx: MigrationTxExecutor) => Promise<void>
    ): Promise<void> {
      txCount += 1;
      const snapshot = [...applied];
      try {
        await fn(makeRunner(true));
      } catch (err) {
        applied.length = 0;
        applied.push(...snapshot);
        throw err;
      }
    },
    cancelOnTimeout() {
      options?.onCancelOnTimeout?.();
    },
  };

  return {
    executor,
    calls,
    applied,
    getTxCount: () => txCount,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveMigrationConnection", () => {
  const PROD_5432 =
    "postgres://postgres.udhesuizjsgxfeotqybn:secret@aws-0-us-east-2.pooler.supabase.com.invalid:5432/postgres";
  const PROD_6543 =
    "postgres://postgres.udhesuizjsgxfeotqybn:secret@aws-0-us-east-2.pooler.supabase.com.invalid:6543/postgres";
  const LOCAL_54322 = "postgres://postgres:postgres@localhost:54322/postgres";

  it("refuses Vercel production without POSTGRES_URL_NON_POOLING", () => {
    const res = resolveMigrationConnection({
      VERCEL_ENV: "production",
      POSTGRES_URL: PROD_6543,
      DEPLOY_GATE_MIGRATE: "1",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("missing-non-pooling");
  });

  it("refuses :6543 transaction pooler unconditionally (even with DEPLOY_GATE_MIGRATE=1)", () => {
    const res = resolveMigrationConnection({
      POSTGRES_URL_NON_POOLING: PROD_6543,
      DEPLOY_GATE_MIGRATE: "1",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("transaction-pooler");
      expect(res.message).not.toContain("secret");
    }
  });

  it("refuses non-local :5432 DB when DEPLOY_GATE_MIGRATE is unset or non-'1'", () => {
    for (const val of [undefined, "", "0", "false", "true"]) {
      const res = resolveMigrationConnection({
        POSTGRES_URL_NON_POOLING: PROD_5432,
        DEPLOY_GATE_MIGRATE: val,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("missing-deploy-gate");
        expect(res.message).not.toContain("secret");
      }
    }
  });

  it("accepts non-local :5432 DB when DEPLOY_GATE_MIGRATE=1", () => {
    const res = resolveMigrationConnection({
      POSTGRES_URL_NON_POOLING: PROD_5432,
      DEPLOY_GATE_MIGRATE: "1",
    });
    expect(res).toEqual({ ok: true, connectionString: PROD_5432 });
  });

  it("accepts local non-6543 DB without DEPLOY_GATE_MIGRATE (including IPv6 [::1])", () => {
    expect(resolveMigrationConnection({ POSTGRES_URL: LOCAL_54322 })).toEqual({
      ok: true,
      connectionString: LOCAL_54322,
    });
    const ipv6Local = "postgres://postgres:postgres@[::1]:54322/postgres";
    expect(resolveMigrationConnection({ POSTGRES_URL: ipv6Local })).toEqual({
      ok: true,
      connectionString: ipv6Local,
    });
  });
});

describe("sanitizeMigrationError — PII scrubbing (CORE-SEC-007 / Blocker B5)", () => {
  it("strips raw message, detail, hint, where, and unsafe identifier values", () => {
    const pgError = Object.assign(
      new Error(
        'duplicate key value violates unique constraint "users_email_uq": alice@example.com'
      ),
      {
        code: "23505",
        detail: "Key (email)=(alice@example.com) already exists.",
        hint: "Remove duplicate alice@example.com",
        where: "SQL statement with secret@example.com",
        schema_name: "public",
        table_name: "user_profiles",
        column_name: "email",
        constraint_name: "users_email_uq",
      }
    );
    const wrapped = new Error(
      "Failed query: INSERT INTO user_profiles ... alice@example.com",
      {
        cause: pgError,
      }
    );

    const sanitized = sanitizeMigrationError(wrapped, "0118_unique-email");
    const formatted = formatSanitizedMigrationError(sanitized);

    expect(sanitized).toEqual({
      migrationTag: "0118_unique-email",
      sqlstate: "23505",
      summary: "unique_violation",
      schemaName: "public",
      tableName: "user_profiles",
      columnName: "email",
      constraintName: "users_email_uq",
      isLockTimeout: false,
      isUndefinedTable: false,
    });
    expect(formatted).not.toContain("alice@example.com");
    expect(formatted).not.toContain("secret@example.com");
    expect(formatted).not.toContain("Key (email)");
    expect(formatted).toContain("0118_unique-email");
    expect(formatted).toContain("23505");
    expect(formatted).toContain("users_email_uq");
  });

  it("drops identifier fields that do not match strict SQL identifier syntax", () => {
    const weirdError = {
      code: SQLSTATE_UNDEFINED_TABLE,
      table_name: "evil@example.com",
      constraint_name: "contains spaces",
    };
    const sanitized = sanitizeMigrationError(weirdError, "0118_test");
    expect(sanitized.isUndefinedTable).toBe(true);
    expect(sanitized.tableName).toBeNull();
    expect(sanitized.constraintName).toBeNull();
  });

  it("classifies 5-letter Node errno codes like EPIPE as connection_error, never SQLSTATE", () => {
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    const sanitized = sanitizeMigrationError(epipe, "0118_epipe");
    expect(sanitized.sqlstate).toBeNull();
    expect(sanitized.summary).toBe("connection_error (EPIPE)");
  });
});

describe("runMigrations — timeouts, lock retry, and non-transactional execution", () => {
  it("runs normal pending migrations in one transaction with lock_timeout=5s and statement_timeout=30s", async () => {
    const dir = makeMigrationFolder([
      { tag: "0000_first", when: 1000, sql: "CREATE TABLE a (id int);" },
      { tag: "0001_second", when: 2000, sql: "CREATE TABLE b (id int);" },
    ]);
    const fake = createFakeExecutor();

    const result = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      log: () => undefined,
    });

    expect(result.appliedTags).toEqual(["0000_first", "0001_second"]);
    expect(fake.getTxCount()).toBe(1);
    expect(fake.applied).toHaveLength(2);
    expect(
      fake.calls.some(
        (c) => c.inTx && c.sql === `SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`
      )
    ).toBe(true);
    expect(
      fake.calls.some(
        (c) =>
          c.inTx &&
          c.sql === `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`
      )
    ).toBe(true);
  });

  it("retries SQLSTATE 55P03 lock timeout up to 3 times with backoff and succeeds", async () => {
    const dir = makeMigrationFolder([
      {
        tag: "0000_locky",
        when: 1000,
        sql: "ALTER TABLE a ADD COLUMN x text;",
      },
    ]);
    const sleep = vi.fn(() => Promise.resolve());
    const fake = createFakeExecutor({
      onExecuteUnsafe(statement, _inTx, attempt) {
        if (statement.startsWith("ALTER TABLE") && attempt <= 3) {
          throw Object.assign(
            new Error("canceling statement due to lock timeout"),
            {
              code: SQLSTATE_LOCK_NOT_AVAILABLE,
            }
          );
        }
      },
    });

    const result = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      lockRetryBackoffMs: [10, 20, 40],
      sleep,
      log: () => undefined,
    });

    expect(result.appliedTags).toEqual(["0000_locky"]);
    expect(result.lockRetries).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 10);
    expect(sleep).toHaveBeenNthCalledWith(2, 20);
    expect(sleep).toHaveBeenNthCalledWith(3, 40);
  });

  it("fails after exhausting 3 lock-timeout retries", async () => {
    const dir = makeMigrationFolder([
      {
        tag: "0000_locky",
        when: 1000,
        sql: "ALTER TABLE a ADD COLUMN x text;",
      },
    ]);
    const sleep = vi.fn(() => Promise.resolve());
    const fake = createFakeExecutor({
      onExecuteUnsafe(statement) {
        if (statement.startsWith("ALTER TABLE")) {
          throw Object.assign(new Error("lock timeout for alice@example.com"), {
            code: SQLSTATE_LOCK_NOT_AVAILABLE,
          });
        }
      },
    });

    const err = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      maxLockRetries: 3,
      lockRetryBackoffMs: [1, 2, 3],
      sleep,
      log: () => undefined,
    }).catch((caught: unknown) => caught);

    expect(err).toBeInstanceOf(MigrationExecutionError);
    if (err instanceof MigrationExecutionError) {
      expect(err.sanitized.sqlstate).toBe(SQLSTATE_LOCK_NOT_AVAILABLE);
      expect(err.sanitized.migrationTag).toBe("0000_locky");
      expect(formatSanitizedMigrationError(err.sanitized)).not.toContain(
        "alice@example.com"
      );
    }
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("does not retry statement_timeout (57014)", async () => {
    const dir = makeMigrationFolder([
      { tag: "0000_slow", when: 1000, sql: "ALTER TABLE a ADD COLUMN x text;" },
    ]);
    const sleep = vi.fn(() => Promise.resolve());
    const fake = createFakeExecutor({
      onExecuteUnsafe(statement) {
        if (statement.startsWith("ALTER TABLE")) {
          throw Object.assign(
            new Error("canceling statement due to statement timeout"),
            {
              code: "57014",
            }
          );
        }
      },
    });

    await expect(
      runMigrations(fake.executor, {
        migrationsFolder: dir,
        sleep,
        log: () => undefined,
      })
    ).rejects.toBeInstanceOf(MigrationExecutionError);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("enforces the overall migration timeout, cancels connection, and warns outcome may be unknown", async () => {
    const dir = makeMigrationFolder([
      { tag: "0000_hang", when: 1000, sql: "ALTER TABLE a ADD COLUMN x text;" },
    ]);
    const onCancelOnTimeout = vi.fn();
    const fake = createFakeExecutor({
      onCancelOnTimeout,
      onExecuteUnsafe(statement) {
        if (statement.startsWith("ALTER TABLE")) {
          return new Promise<void>(() => undefined);
        }
        return undefined;
      },
    });

    const err = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      overallTimeoutMs: 25,
      log: () => undefined,
    }).catch((caught: unknown) => caught);

    expect(onCancelOnTimeout).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(MigrationExecutionError);
    if (err instanceof MigrationExecutionError) {
      expect(err.sanitized.summary).toContain("overall_migration_timeout");
      expect(err.sanitized.summary).toContain(
        "in-flight DDL outcome may be unknown"
      );
      expect(err.sanitized.migrationTag).toBe("0000_hang");
    }
  });

  it("runs -- pinpoint:non-transactional migrations outside transactions, uses extended statement_timeout, resets session timeouts, and drops INVALID indexes before retry", async () => {
    const dir = makeMigrationFolder([
      { tag: "0000_tx_before", when: 1000, sql: "CREATE TABLE t (c text);" },
      {
        tag: "0001_idx_concurrent",
        when: 2000,
        sql: `${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_t_c" ON "public"."t" ("c");`,
      },
      {
        tag: "0002_tx_after",
        when: 3000,
        sql: "ALTER TABLE t ADD COLUMN d int;",
      },
    ]);

    let concurrentAttempts = 0;
    const sleep = vi.fn(() => Promise.resolve());
    const fake = createFakeExecutor({
      invalidIndexesByAttempt: {
        0: [],
        1: [{ schema_name: "public", index_name: "idx_t_c" }],
      },
      onExecuteUnsafe(statement) {
        if (statement.includes("CREATE INDEX CONCURRENTLY")) {
          concurrentAttempts += 1;
          if (concurrentAttempts === 1) {
            throw Object.assign(new Error("lock timeout"), {
              code: SQLSTATE_LOCK_NOT_AVAILABLE,
            });
          }
        }
      },
    });

    const result = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      lockRetryBackoffMs: [0, 0, 0],
      sleep,
      log: () => undefined,
    });

    expect(result.appliedTags).toEqual([
      "0000_tx_before",
      "0001_idx_concurrent",
      "0002_tx_after",
    ]);
    // tx_before (tx #1), idx_concurrent (outside tx), tx_after (tx #2)
    expect(fake.getTxCount()).toBe(2);
    expect(result.lockRetries).toBe(1);
    expect(result.cleanedInvalidIndexes).toEqual(["public.idx_t_c"]);

    // Non-transactional statement_timeout uses the extended timeout and resets
    // both session timeouts afterward.
    expect(
      fake.calls.some(
        (c) =>
          !c.inTx &&
          c.sql ===
            `SET statement_timeout = '${NON_TRANSACTIONAL_STATEMENT_TIMEOUT}'`
      )
    ).toBe(true);
    expect(
      fake.calls.some((c) => !c.inTx && c.sql === "RESET statement_timeout")
    ).toBe(true);
    expect(
      fake.calls.some((c) => !c.inTx && c.sql === "RESET lock_timeout")
    ).toBe(true);

    // Invalid-index lookup passes a comma-separated string to string_to_array.
    const pgIndexCalls = fake.calls.filter((c) =>
      c.sql.includes("string_to_array($1, ',')")
    );
    expect(pgIndexCalls).toHaveLength(2);
    expect(pgIndexCalls[0]?.params).toEqual(["idx_t_c"]);

    const concurrentCalls = fake.calls.filter((c) =>
      c.sql.includes("CREATE INDEX CONCURRENTLY")
    );
    expect(concurrentCalls).toHaveLength(2);
    expect(concurrentCalls.every((c) => !c.inTx)).toBe(true);

    const dropCalls = fake.calls.filter((c) =>
      c.sql.includes('DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_t_c"')
    );
    expect(dropCalls).toHaveLength(1);
    expect(dropCalls[0]?.inTx).toBe(false);
  });

  it("resumes multi-statement non-transactional retries at the failed statement without re-running committed statements", async () => {
    const dir = makeMigrationFolder([
      {
        tag: "0000_multi_non_tx",
        when: 1000,
        sql: [
          NON_TRANSACTIONAL_PRAGMA,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_first" ON "public"."t" ("a");`,
          DRIZZLE_STATEMENT_BREAKPOINT,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_second" ON "public"."t" ("b");`,
        ].join("\n"),
      },
    ]);

    let secondAttempts = 0;
    const sleep = vi.fn(() => Promise.resolve());
    const fake = createFakeExecutor({
      onExecuteUnsafe(statement) {
        if (statement.includes("idx_second")) {
          secondAttempts += 1;
          if (secondAttempts === 1) {
            throw Object.assign(new Error("lock timeout"), {
              code: SQLSTATE_LOCK_NOT_AVAILABLE,
            });
          }
        }
      },
    });

    const result = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      lockRetryBackoffMs: [0, 0, 0],
      sleep,
      log: () => undefined,
    });

    expect(result.appliedTags).toEqual(["0000_multi_non_tx"]);
    expect(result.lockRetries).toBe(1);
    // idx_first succeeded on attempt 1 and must NOT be re-executed on retry.
    const firstRuns = fake.calls.filter((c) => c.sql.includes("idx_first"));
    const secondRuns = fake.calls.filter((c) => c.sql.includes("idx_second"));
    expect(firstRuns).toHaveLength(1);
    expect(secondRuns).toHaveLength(2);
  });

  it("splits multi-statement non-transactional files into individual calls even without statement-breakpoint", async () => {
    const dir = makeMigrationFolder([
      {
        tag: "0000_no_breakpoint",
        when: 1000,
        sql: [
          NON_TRANSACTIONAL_PRAGMA,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_one" ON "public"."t" ("a");`,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_two" ON "public"."t" ("b");`,
        ].join("\n"),
      },
    ]);

    const fake = createFakeExecutor();
    await runMigrations(fake.executor, {
      migrationsFolder: dir,
      log: () => undefined,
    });

    const indexCalls = fake.calls.filter((c) =>
      c.sql.includes("CREATE INDEX CONCURRENTLY")
    );
    expect(indexCalls).toHaveLength(2);
    expect(indexCalls[0]?.sql).toContain("idx_one");
    expect(indexCalls[0]?.sql).not.toContain("idx_two");
    expect(indexCalls[1]?.sql).toContain("idx_two");
  });

  it("skips RESET session timeouts in finally after a non-transactional overall timeout so a wedged connection cannot hang", async () => {
    const dir = makeMigrationFolder([
      {
        tag: "0000_wedged_non_tx",
        when: 1000,
        sql: `${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_hang" ON "public"."t" ("a");`,
      },
    ]);
    const onCancelOnTimeout = vi.fn();
    const fake = createFakeExecutor({
      onCancelOnTimeout,
      onExecuteUnsafe(statement) {
        if (
          statement.includes("CREATE INDEX CONCURRENTLY") ||
          statement.startsWith("RESET ")
        ) {
          return new Promise<void>(() => undefined);
        }
        return undefined;
      },
    });

    const err = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      overallTimeoutMs: 25,
      log: () => undefined,
    }).catch((caught: unknown) => caught);

    expect(onCancelOnTimeout).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(MigrationExecutionError);
    if (err instanceof MigrationExecutionError) {
      expect(err.sanitized.summary).toContain("overall_migration_timeout");
    }
    expect(fake.calls.some((c) => c.sql.startsWith("RESET "))).toBe(false);
  });

  it("reports missing/corrupt journal or invalid schema ident as migration_preflight_error", async () => {
    const fake = createFakeExecutor();

    const missingFolderErr = await runMigrations(fake.executor, {
      migrationsFolder: path.join(tmpdir(), "nonexistent-drizzle-folder-xyz"),
      log: () => undefined,
    }).catch((caught: unknown) => caught);

    expect(missingFolderErr).toBeInstanceOf(MigrationExecutionError);
    if (missingFolderErr instanceof MigrationExecutionError) {
      expect(missingFolderErr.sanitized.summary).toBe(
        "migration_preflight_error"
      );
      expect(missingFolderErr.sanitized.sqlstate).toBeNull();
    }

    const dir = makeMigrationFolder([
      { tag: "0000_ok", when: 1000, sql: "SELECT 1;" },
    ]);
    const badSchemaErr = await runMigrations(fake.executor, {
      migrationsFolder: dir,
      migrationsSchema: "bad schema; drop",
      log: () => undefined,
    }).catch((caught: unknown) => caught);

    expect(badSchemaErr).toBeInstanceOf(MigrationExecutionError);
    if (badSchemaErr instanceof MigrationExecutionError) {
      expect(badSchemaErr.sanitized.summary).toBe("migration_preflight_error");
    }
  });
});
