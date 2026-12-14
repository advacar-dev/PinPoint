/**
 * Integration Test: Supavisor Transaction-Mode Pooler Regression Suite
 *
 * REQUIRES: Local Supabase running with `[db.pooler]` enabled in transaction
 * mode (`pnpm supabase:start` locally, or `setup-supabase` with `pooler: true`
 * in CI) and `POSTGRES_POOLER_URL` set in `.env.local` / environment.
 *
 * Guards against the two production Supavisor `:6543` failure classes:
 *   1. Pipelining / reply misrouting and hangs when concurrent queries exceed
 *      the client pool size (incident 2026-12-11, #2733, PP-7whay.2).
 *   2. Silent COMMIT loss and prepared-statement collisions (`42P05` / `26000`)
 *      under concurrent multi-statement write transactions (`PP-d8l8`).
 */

import { asc, eq, sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "~/server/db";
import * as schema from "~/server/db/schema";
import { issues, machines } from "~/server/db/schema";

const poolerUrl = process.env.POSTGRES_POOLER_URL;
if (!poolerUrl) {
  throw new Error(
    "Missing POSTGRES_POOLER_URL for Supavisor transaction-pooler regression tests.\n" +
      "  Local: regenerate .env.local with `python3 scripts/worktree_setup.py` and restart Supabase.\n" +
      "  CI: ensure `.github/actions/setup-supabase` runs with `pooler: 'true'`."
  );
}

const directUrl = process.env.POSTGRES_URL_NON_POOLING;

// Intentionally tighter than the 20-query burst and 12-tx burst below so every
// test forces connection-pool queuing well past `max`, which is the exact
// regime where pipelining (#2733) drops or misroutes replies on Supavisor.
const POOL_MAX = 4;
const TEST_MACHINE_INITIALS = "ZPLR";

const poolerSql = postgres(poolerUrl, {
  prepare: false,
  max: POOL_MAX,
  idle_timeout: 20,
  max_lifetime: 60 * 5,
  max_pipeline: 1,
  query_timeout: 7,
});

const poolerDb = drizzle(poolerSql, { schema });

// Direct Postgres client (when available) for independent read-back ground
// truth, matching scripts/repro/pp-d8l8-commit-loss.mjs.
const verifySql =
  directUrl && directUrl !== poolerUrl
    ? postgres(directUrl, {
        prepare: false,
        max: 2,
        max_pipeline: 1,
        query_timeout: 7,
      })
    : null;

interface TaggedQueryRow {
  idx: number;
  token: string;
  machine_count: number;
}

interface ParameterlessRow {
  tag: number;
}

class IntentionalRollbackError extends Error {
  constructor() {
    super("intentional rollback sentinel");
  }
}

describe("Supavisor transaction-mode pooler (PP-7whay.2)", () => {
  beforeAll(async () => {
    await poolerDb
      .delete(machines)
      .where(eq(machines.initials, TEST_MACHINE_INITIALS));
  });

  afterAll(async () => {
    try {
      await poolerDb
        .delete(machines)
        .where(eq(machines.initials, TEST_MACHINE_INITIALS));
    } finally {
      await Promise.all([
        poolerSql.end(),
        verifySql ? verifySql.end() : Promise.resolve(),
      ]);
    }
  });

  it("targets a distinct Supavisor pooler endpoint, not direct Postgres", () => {
    const parsedPooler = new URL(poolerUrl);
    expect(parsedPooler.username).toContain(".");
    if (directUrl) {
      const parsedDirect = new URL(directUrl);
      expect(poolerUrl).not.toBe(directUrl);
      expect(parsedPooler.port).not.toBe(parsedDirect.port);
    }
  });

  it("completes 20 concurrent mixed queries above pool max without hangs or reply misrouting (#2733)", async () => {
    // Mix parameterized queries (with staggered pg_sleep so replies return out
    // of order across pooled backends) and parameterless queries, at 5x the
    // pool size (20 > POOL_MAX=4). If pipelining drops a reply or routes it to
    // the wrong waiter, a query times out or receives another caller's token.
    const totalQueries = 20;

    const results = await Promise.all(
      Array.from({ length: totalQueries }, async (_, i) => {
        if (i % 4 === 0) {
          // Parameterless simple-protocol-shaped query (literal only)
          const [row] = await poolerSql.unsafe<ParameterlessRow[]>(
            `SELECT ${1000 + i}::int AS tag`
          );
          return { kind: "parameterless" as const, i, tag: row?.tag };
        }

        const token = `pooler-burst-${i}-${i * 17}`;
        const delaySeconds = i % 2 === 0 ? 0.015 : 0;
        const [row] = await poolerSql<TaggedQueryRow[]>`
          SELECT
            ${i}::int AS idx,
            ${token}::text AS token,
            (SELECT count(*)::int FROM public.machines) AS machine_count
          FROM pg_sleep(${delaySeconds})
        `;
        return {
          kind: "parameterized" as const,
          i,
          idx: row?.idx,
          token: row?.token,
          machineCount: row?.machine_count,
        };
      })
    );

    for (const result of results) {
      if (result.kind === "parameterless") {
        expect(result.tag).toBe(1000 + result.i);
      } else {
        expect(result.idx).toBe(result.i);
        expect(result.token).toBe(`pooler-burst-${result.i}-${result.i * 17}`);
        expect(typeof result.machineCount).toBe("number");
      }
    }
  });

  it("persists every concurrent multi-statement write transaction without silent COMMIT loss (PP-d8l8)", async () => {
    const concurrentTxCount = 12;

    await poolerDb
      .delete(machines)
      .where(eq(machines.initials, TEST_MACHINE_INITIALS));
    await poolerDb.insert(machines).values({
      initials: TEST_MACHINE_INITIALS,
      name: "Supavisor Pooler Regression Machine",
      nextIssueNumber: 1,
    });

    const reservedNumbers = await Promise.all(
      Array.from({ length: concurrentTxCount }, (_, i) =>
        poolerDb.transaction(async (tx) => {
          const [updated] = await tx
            .update(machines)
            .set({
              nextIssueNumber: drizzleSql`${machines.nextIssueNumber} + 1`,
            })
            .where(eq(machines.initials, TEST_MACHINE_INITIALS))
            .returning({ nextIssueNumber: machines.nextIssueNumber });

          if (!updated) {
            throw new Error("Test machine missing inside pooler transaction");
          }

          const reserved = updated.nextIssueNumber - 1;
          await tx.insert(issues).values({
            machineInitials: TEST_MACHINE_INITIALS,
            issueNumber: reserved,
            title: `Pooler concurrent tx #${i}`,
          });
          return reserved;
        })
      )
    );

    // Read ground truth back independently (via direct Postgres when available)
    // to catch silent COMMIT loss where the pooler returned OK without persisting.
    const expectedNumbers = Array.from(
      { length: concurrentTxCount },
      (_, i) => i + 1
    );
    expect([...reservedNumbers].sort((a, b) => a - b)).toEqual(expectedNumbers);

    if (verifySql) {
      const persistedRows = await verifySql<{ issue_number: number }[]>`
        SELECT issue_number
        FROM public.issues
        WHERE machine_initials = ${TEST_MACHINE_INITIALS}
        ORDER BY issue_number ASC
      `;
      expect(persistedRows.map((row) => row.issue_number)).toEqual(
        expectedNumbers
      );

      const [counterRow] = await verifySql<{ next_issue_number: number }[]>`
        SELECT next_issue_number
        FROM public.machines
        WHERE initials = ${TEST_MACHINE_INITIALS}
      `;
      expect(counterRow?.next_issue_number).toBe(concurrentTxCount + 1);
    } else {
      const persistedRows = await poolerDb
        .select({ issueNumber: issues.issueNumber })
        .from(issues)
        .where(eq(issues.machineInitials, TEST_MACHINE_INITIALS))
        .orderBy(asc(issues.issueNumber));
      expect(persistedRows.map((row) => row.issueNumber)).toEqual(
        expectedNumbers
      );
    }
  });

  it("handles prepare:false parameterized queries and clean transaction rollbacks over the pooler", async () => {
    await poolerDb
      .delete(machines)
      .where(eq(machines.initials, TEST_MACHINE_INITIALS));
    await poolerDb.insert(machines).values({
      initials: TEST_MACHINE_INITIALS,
      name: "Supavisor Rollback Test Machine",
      nextIssueNumber: 1,
    });

    // Trigger an intentional rollback inside a transaction block.
    await expect(
      poolerDb.transaction(async (tx) => {
        await tx
          .update(machines)
          .set({ nextIssueNumber: 99 })
          .where(eq(machines.initials, TEST_MACHINE_INITIALS));
        await tx.insert(issues).values({
          machineInitials: TEST_MACHINE_INITIALS,
          issueNumber: 99,
          title: "Must roll back",
        });
        throw new IntentionalRollbackError();
      })
    ).rejects.toThrow(IntentionalRollbackError);

    // Follow up with 10 concurrent parameterized Drizzle reads (> POOL_MAX) to
    // prove the rolled-back connection returned cleanly and `prepare: false`
    // avoids prepared-statement collisions (`42P05` / `26000`) across backends.
    const checks = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const [machine] = await poolerDb
          .select({
            initials: machines.initials,
            nextIssueNumber: machines.nextIssueNumber,
          })
          .from(machines)
          .where(eq(machines.initials, TEST_MACHINE_INITIALS));
        const issueRows = await poolerDb
          .select({ issueNumber: issues.issueNumber })
          .from(issues)
          .where(eq(issues.machineInitials, TEST_MACHINE_INITIALS));
        return { i, machine, issueCount: issueRows.length };
      })
    );

    for (const check of checks) {
      expect(check.machine?.initials).toBe(TEST_MACHINE_INITIALS);
      expect(check.machine?.nextIssueNumber).toBe(1);
      expect(check.issueCount).toBe(0);
    }
  });

  it("app runtime db singleton handles >10 parallel Drizzle queries without misrouting", async () => {
    // src/server/db/index.ts sets max: 10; 12 parallel queries exceed the pool
    // size. When PINPOINT_TEST_USE_POOLER=1, vitest.config.ts routes `db`
    // through POSTGRES_POOLER_URL directly.
    const burstSize = 12;
    const rows = await Promise.all(
      Array.from({ length: burstSize }, async (_, i) => {
        const marker = `runtime-db-${i}`;
        const result = await db.execute(
          drizzleSql`SELECT ${i}::int AS idx, ${marker}::text AS marker`
        );
        const first = result[0];
        return {
          expectedIdx: i,
          expectedMarker: marker,
          actualIdx: first?.idx,
          actualMarker: first?.marker,
        };
      })
    );

    for (const row of rows) {
      expect(row.actualIdx).toBe(row.expectedIdx);
      expect(row.actualMarker).toBe(row.expectedMarker);
    }
  });
});
