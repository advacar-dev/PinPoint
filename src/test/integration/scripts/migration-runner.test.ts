import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import {
  DRIZZLE_STATEMENT_BREAKPOINT,
  NON_TRANSACTIONAL_PRAGMA,
} from "../../../../scripts/classify-migrations.mjs";
import {
  runMigrations,
  type MigrationQueryParam,
  type MigrationSqlExecutor,
  type MigrationTxExecutor,
} from "../../../../scripts/lib/migration-runner";
import { getTestDb } from "~/test/setup/pglite";

const SCHEMA = "migration_runner_test";
const TABLE = "__migrations";

interface PgliteQueryClient {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: T[] }>;
  transaction<T>(fn: (tx: PgliteQueryClient) => Promise<T>): Promise<T>;
}

function isPgliteQueryClient(value: unknown): value is PgliteQueryClient {
  return (
    typeof value === "object" &&
    value !== null &&
    "query" in value &&
    typeof value.query === "function" &&
    "transaction" in value &&
    typeof value.transaction === "function"
  );
}

function extractPgliteClient(db: unknown): PgliteQueryClient {
  if (
    typeof db === "object" &&
    db !== null &&
    "$client" in db &&
    isPgliteQueryClient(db.$client)
  ) {
    return db.$client;
  }
  throw new Error("Expected worker-scoped PGlite client on getTestDb()");
}

function createPgliteExecutor(client: PgliteQueryClient): MigrationSqlExecutor {
  const wrap = (runner: PgliteQueryClient): MigrationTxExecutor => ({
    async query(
      text: string,
      params: MigrationQueryParam[] = []
    ): Promise<Record<string, unknown>[]> {
      const result = await runner.query<Record<string, unknown>>(text, params);
      return result.rows;
    },
    async executeUnsafe(statement: string): Promise<void> {
      await runner.query(statement);
    },
  });

  return {
    ...wrap(client),
    async inTransaction(
      fn: (tx: MigrationTxExecutor) => Promise<void>
    ): Promise<void> {
      await client.transaction(async (tx) => {
        await fn(wrap(tx));
      });
    },
  };
}

function writeMigrationsFolder(
  migrations: { tag: string; when: number; sql: string }[]
): string {
  const dir = mkdtempSync(join(tmpdir(), "migration-runner-pglite-"));
  mkdirSync(join(dir, "meta"), { recursive: true });
  writeFileSync(
    join(dir, "meta", "_journal.json"),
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
    writeFileSync(join(dir, `${m.tag}.sql`), m.sql);
  }
  return dir;
}

describe("runMigrations (PGlite integration)", () => {
  let dir = "";

  afterEach(async () => {
    const db = await getTestDb();
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`));
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = "";
    }
  });

  it("executes transactional + non-transactional migrations including pg_index invalid-index check against real Postgres", async () => {
    const db = await getTestDb();
    const executor = createPgliteExecutor(extractPgliteClient(db));

    dir = writeMigrationsFolder([
      {
        tag: "0000_create_items",
        when: 1000,
        sql: `CREATE TABLE ${SCHEMA}.items (id int PRIMARY KEY, slug text);`,
      },
      {
        tag: "0001_concurrent_indexes",
        when: 2000,
        sql: [
          NON_TRANSACTIONAL_PRAGMA,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_runner_items_slug ON ${SCHEMA}.items (slug);`,
          DRIZZLE_STATEMENT_BREAKPOINT,
          `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_runner_items_slug_uq ON ${SCHEMA}.items (slug);`,
        ].join("\n"),
      },
      {
        tag: "0002_add_notes",
        when: 3000,
        sql: `ALTER TABLE ${SCHEMA}.items ADD COLUMN notes text;`,
      },
    ]);

    const firstRun = await runMigrations(executor, {
      migrationsFolder: dir,
      migrationsSchema: SCHEMA,
      migrationsTable: TABLE,
      log: () => undefined,
    });

    expect(firstRun.appliedTags).toEqual([
      "0000_create_items",
      "0001_concurrent_indexes",
      "0002_add_notes",
    ]);

    // Verify indexes were actually created and are valid in pg_index.
    const indexes = await db.execute<{ indexname: string }>(
      sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${SCHEMA} AND tablename = 'items' ORDER BY indexname`
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      "idx_runner_items_slug",
      "idx_runner_items_slug_uq",
      "items_pkey",
    ]);

    // Verify a second run is a clean no-op and session timeouts were reset.
    const secondRun = await runMigrations(executor, {
      migrationsFolder: dir,
      migrationsSchema: SCHEMA,
      migrationsTable: TABLE,
      log: () => undefined,
    });
    expect(secondRun.appliedTags).toEqual([]);
    expect(secondRun.alreadyAppliedCount).toBe(3);

    const timeouts = await db.execute<{ name: string; setting: string }>(
      sql`SELECT name, setting FROM pg_settings WHERE name IN ('lock_timeout', 'statement_timeout') ORDER BY name`
    );
    expect(timeouts.rows).toEqual([
      { name: "lock_timeout", setting: "0" },
      { name: "statement_timeout", setting: "0" },
    ]);
  });
});
