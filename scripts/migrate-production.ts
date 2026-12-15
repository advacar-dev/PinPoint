#!/usr/bin/env tsx
import postgres from "postgres";
import { join } from "node:path";

import {
  formatSanitizedMigrationError,
  MigrationExecutionError,
  resolveMigrationConnection,
  runMigrations,
  sanitizeMigrationError,
  type MigrationQueryParam,
  type MigrationSqlExecutor,
  type MigrationTxExecutor,
} from "./lib/migration-runner";

// Skip migrations on Vercel preview deployments.
if (process.env["VERCEL_ENV"] === "preview") {
  console.log("⏭️  Skipping migrations on Vercel preview");
  process.exit(0);
}

const resolved = resolveMigrationConnection(process.env);
if (!resolved.ok) {
  console.error(resolved.message);
  process.exit(1);
}

const { connectionString } = resolved;

// `prepare: false` + `max_pipeline: 1`: canonical PinPoint pooler-safety
// options (PP-d8l8, incident 2026-12-11; guarded by pooler-options.test.ts).
// `max: 1` keeps the migrator on a single connection so session timeouts and
// transactions stay coherent.
const sql = postgres(connectionString, {
  max: 1,
  prepare: false,
  max_pipeline: 1,
});

function createPostgresExecutor(
  client: postgres.Sql,
  onEnded: () => void
): MigrationSqlExecutor {
  const wrap = (runner: Pick<postgres.Sql, "unsafe">): MigrationTxExecutor => ({
    async query(
      text: string,
      params: MigrationQueryParam[] = []
    ): Promise<Record<string, unknown>[]> {
      const rows = await runner.unsafe(text, params);
      return [...rows];
    },
    async executeUnsafe(statement: string): Promise<void> {
      await runner.unsafe(statement);
    },
  });

  return {
    ...wrap(client),
    async inTransaction(
      fn: (tx: MigrationTxExecutor) => Promise<void>
    ): Promise<void> {
      await client.begin(async (txSql) => {
        await fn(wrap(txSql));
      });
    },
    async cancelOnTimeout(): Promise<void> {
      onEnded();
      await client.end({ timeout: 1 });
    },
  };
}

async function main() {
  console.log("🔄 Running production migrations...");

  const state = { closedOnTimeout: false };

  try {
    const migrationsFolder = join(process.cwd(), "drizzle");
    await runMigrations(
      createPostgresExecutor(sql, () => {
        state.closedOnTimeout = true;
      }),
      {
        migrationsFolder,
      }
    );
  } catch (error) {
    const sanitized =
      error instanceof MigrationExecutionError
        ? error.sanitized
        : sanitizeMigrationError(error);

    console.error(`\n${formatSanitizedMigrationError(sanitized)}`);

    if (sanitized.isUndefinedTable) {
      console.error("\n💡 Recovery Instructions:");
      console.error(
        "   SQLSTATE 42P01 (undefined_table) usually means a migration was manually"
      );
      console.error("   applied or skipped outside the migrations table.");
      console.error("\n   To fix (from an interactive human terminal):");
      console.error(
        "   1. Inspect which migration failed (see Migration tag above)"
      );
      console.error(
        "   2. Run: MARK_MIGRATION_FORCE_PRODUCTION=1 POSTGRES_URL_NON_POOLING=<url> \\"
      );
      console.error("        tsx scripts/mark-migration-applied.ts <number>");
      console.error("   3. Re-run the deploy gate to retry migrations");
    }

    process.exit(1);
  } finally {
    if (!state.closedOnTimeout) {
      await sql.end();
    }
  }
}

void main();
