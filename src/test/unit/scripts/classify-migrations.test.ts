import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  classifyMigrationSql,
  DRIZZLE_STATEMENT_BREAKPOINT,
  extractConcurrentIndexTargets,
  hasNonTransactionalPragma,
  isBaselineMigrationFile,
  lintMigrationFiles,
  NON_TRANSACTIONAL_PRAGMA,
  splitExecutableSqlStatements,
} from "../../../../scripts/classify-migrations.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-migrations-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("classifyMigrationSql — destructive DDL detection", () => {
  it.each([
    ["DROP TABLE", 'DROP TABLE "old_items";', "drop-table"],
    ["DROP SCHEMA", "DROP SCHEMA IF EXISTS legacy CASCADE;", "drop-schema"],
    ["DROP TYPE", 'DROP TYPE "public"."old_enum";', "drop-type"],
    ["DROP INDEX", 'DROP INDEX "idx_old";', "drop-index"],
    [
      "DROP FUNCTION",
      "DROP FUNCTION IF EXISTS public.old_fn();",
      "drop-function",
    ],
    ["DROP VIEW", "DROP VIEW IF EXISTS public.old_view;", "drop-view"],
    [
      "DROP MATERIALIZED VIEW",
      "DROP MATERIALIZED VIEW IF EXISTS public.old_mv;",
      "drop-view",
    ],
    [
      "DROP TRIGGER",
      'DROP TRIGGER IF EXISTS trg_old ON "machines";',
      "drop-trigger",
    ],
    [
      "DROP SEQUENCE",
      "DROP SEQUENCE IF EXISTS public.old_seq;",
      "drop-sequence",
    ],
    ["DROP EXTENSION", "DROP EXTENSION IF EXISTS pg_trgm;", "drop-extension"],
    [
      "REVOKE privileges",
      'REVOKE SELECT ON TABLE "machines" FROM authenticated;',
      "revoke",
    ],
    [
      "dynamic EXECUTE inside DO block",
      "DO $$ BEGIN EXECUTE 'DROP TABLE machines'; END $$;",
      "dynamic-sql-execute",
    ],
    [
      "dynamic EXECUTE inside DO EXCEPTION WHEN block",
      "DO $$ BEGIN PERFORM 1; EXCEPTION WHEN others THEN EXECUTE 'DROP TABLE machines'; WHEN duplicate_object THEN DROP TABLE legacy; END $$;",
      "dynamic-sql-execute",
    ],
    [
      "DROP TABLE inside subsequent WHEN handler of DO EXCEPTION block",
      "DO $$ BEGIN PERFORM 1; EXCEPTION WHEN unique_violation THEN PERFORM 2; WHEN others THEN DROP TABLE legacy; END $$;",
      "drop-table",
    ],
    [
      "ALTER TABLE DROP COLUMN",
      'ALTER TABLE "machines" DROP COLUMN "legacy_col";',
      "drop-column",
    ],
    [
      "ALTER TABLE DROP bare column",
      'ALTER TABLE "machines" DROP IF EXISTS legacy_col;',
      "drop-column",
    ],
    [
      "ALTER TABLE DROP CONSTRAINT",
      'ALTER TABLE "issues" DROP CONSTRAINT "issues_check";',
      "drop-constraint",
    ],
    [
      "ALTER TABLE RENAME COLUMN",
      'ALTER TABLE "machines" RENAME COLUMN "a" TO "b";',
      "rename",
    ],
    [
      "ALTER TABLE RENAME TO",
      'ALTER TABLE "old_name" RENAME TO "new_name";',
      "rename",
    ],
    ["ALTER INDEX RENAME", 'ALTER INDEX "idx_a" RENAME TO "idx_b";', "rename"],
    [
      "ALTER COLUMN TYPE",
      'ALTER TABLE "issues" ALTER COLUMN "title" SET DATA TYPE varchar(200);',
      "alter-column-type",
    ],
    [
      "ALTER COLUMN TYPE shorthand",
      'ALTER TABLE "issues" ALTER "title" TYPE varchar(200);',
      "alter-column-type",
    ],
    [
      "ADD COLUMN NOT NULL without DEFAULT",
      'ALTER TABLE "machines" ADD COLUMN "serial" text NOT NULL;',
      "add-column-not-null-without-default",
    ],
    [
      "ALTER COLUMN SET NOT NULL",
      'ALTER TABLE "machines" ALTER COLUMN "serial" SET NOT NULL;',
      "set-not-null",
    ],
    ["TRUNCATE", 'TRUNCATE TABLE "audit_log";', "truncate"],
    [
      "DELETE FROM data rewrite",
      "DELETE FROM \"issues\" WHERE status = 'closed';",
      "data-rewrite-delete",
    ],
    [
      "UPDATE data rewrite",
      "UPDATE \"issues\" SET status = 'fixed' WHERE status = 'old';",
      "data-rewrite-update",
    ],
    [
      "CTE DELETE data rewrite",
      'WITH doomed AS (SELECT id FROM "issues") DELETE FROM "issues" WHERE id IN (SELECT id FROM doomed);',
      "data-rewrite-delete",
    ],
    [
      "DO block UPDATE rewrite",
      "DO $$ BEGIN IF true THEN UPDATE machines SET name = 'x'; END IF; END $$;",
      "data-rewrite-update",
    ],
    [
      "blocking ADD CONSTRAINT CHECK",
      'ALTER TABLE "issues" ADD CONSTRAINT "issues_len" CHECK (length(title) > 0);',
      "blocking-add-constraint",
    ],
    [
      "blocking ADD CONSTRAINT FOREIGN KEY",
      'ALTER TABLE "issues" ADD CONSTRAINT "fk_m" FOREIGN KEY ("m_id") REFERENCES "machines"("id");',
      "blocking-add-constraint",
    ],
    [
      "blocking CREATE UNIQUE INDEX",
      'CREATE UNIQUE INDEX "idx_users_email" ON "user_profiles" ("email");',
      "blocking-unique-index",
    ],
    [
      "CREATE POLICY",
      'CREATE POLICY "p1" ON "issues" FOR SELECT USING (true);',
      "rls-create-policy",
    ],
    [
      "ALTER POLICY",
      'ALTER POLICY "p1" ON "issues" USING (false);',
      "rls-alter-policy",
    ],
    [
      "DROP POLICY",
      'DROP POLICY IF EXISTS "p1" ON "issues";',
      "rls-drop-policy",
    ],
    [
      "DISABLE ROW LEVEL SECURITY",
      'ALTER TABLE "issues" DISABLE ROW LEVEL SECURITY;',
      "rls-disable",
    ],
  ])("classifies %s as destructive (%s)", (_label, sqlText, expectedRule) => {
    const result = classifyMigrationSql(sqlText);
    expect(result.destructive).toBe(true);
    expect(result.reasons.map((r) => r.rule)).toContain(expectedRule);
  });

  it("does not misclassify multiline DROP\\n  CONSTRAINT as drop-column", () => {
    const result = classifyMigrationSql(
      'ALTER TABLE "issues" DROP\n  CONSTRAINT "issues_check";'
    );
    expect(result.destructive).toBe(true);
    expect(result.reasons.map((r) => r.rule)).toEqual(["drop-constraint"]);
  });

  it("inspects multi-clause ALTER TABLE statements independently", () => {
    const sqlText =
      'ALTER TABLE "machines" ADD COLUMN "a" text NOT NULL, ADD COLUMN "b" text NOT NULL DEFAULT \'ok\';';
    const result = classifyMigrationSql(sqlText);
    expect(result.destructive).toBe(true);
    expect(result.reasons).toHaveLength(1);
    expect(result.reasons[0]?.rule).toBe("add-column-not-null-without-default");
  });

  it.each([
    [
      "CREATE TABLE with inline NOT NULL & constraints",
      `CREATE TABLE "widgets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" text NOT NULL,
        "slug" text UNIQUE NOT NULL
      );`,
    ],
    ["ADD COLUMN nullable", 'ALTER TABLE "machines" ADD COLUMN "notes" text;'],
    [
      "ADD COLUMN NOT NULL with DEFAULT",
      'ALTER TABLE "machines" ADD COLUMN "archived" boolean NOT NULL DEFAULT false;',
    ],
    [
      "ADD COLUMN GENERATED ALWAYS AS STORED NOT NULL",
      'ALTER TABLE "machines" ADD COLUMN "full_label" text GENERATED ALWAYS AS (name) STORED NOT NULL;',
    ],
    [
      "non-blocking CHECK constraint NOT VALID",
      'ALTER TABLE "issues" ADD CONSTRAINT "issues_len" CHECK (length(title) > 0) NOT VALID;',
    ],
    [
      "VALIDATE CONSTRAINT step 2",
      'ALTER TABLE "issues" VALIDATE CONSTRAINT "issues_len";',
    ],
    [
      "UNIQUE constraint USING INDEX step 2",
      'ALTER TABLE "machines" ADD CONSTRAINT "machines_slug_uq" UNIQUE USING INDEX "idx_machines_slug_uq";',
    ],
    [
      "CREATE UNIQUE INDEX CONCURRENTLY",
      `${NON_TRANSACTIONAL_PRAGMA}\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_machines_slug_uq" ON "machines" ("slug");`,
    ],
    [
      "ALTER TYPE ADD VALUE",
      `${NON_TRANSACTIONAL_PRAGMA}\nALTER TYPE "public"."issue_status" ADD VALUE IF NOT EXISTS 'triaged';`,
    ],
    [
      "destructive keywords inside comments and string literals only",
      `-- DROP TABLE machines; DELETE FROM issues;
       /* TRUNCATE TABLE users; /* nested DROP SCHEMA public; */ */
       ALTER TABLE "machines" ADD COLUMN "note" text NOT NULL DEFAULT 'DROP TABLE foo; UPDATE bar SET x = 1';`,
    ],
    [
      "CREATE OR REPLACE FUNCTION body containing UPDATE",
      `CREATE OR REPLACE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         UPDATE public.machines SET updated_at = now() WHERE id = NEW.id;
         RETURN NEW;
       END;
       $$;`,
    ],
    [
      "ALTER COLUMN DROP DEFAULT / DROP NOT NULL / DROP IDENTITY / DROP EXPRESSION (including multiline whitespace)",
      `ALTER TABLE "machines" ALTER COLUMN "notes" DROP\n  DEFAULT;
       ALTER TABLE "machines" ALTER COLUMN "notes" DROP\n  NOT NULL;
       ALTER TABLE "machines" ALTER COLUMN "seq" DROP   IDENTITY IF EXISTS;
       ALTER TABLE "machines" ALTER COLUMN "computed" DROP\n  EXPRESSION IF EXISTS;`,
    ],
  ])(
    "classifies safe additive migration as non-destructive: %s",
    (_label, sqlText) => {
      const result = classifyMigrationSql(sqlText);
      expect(result.destructive).toBe(false);
      expect(result.reasons).toEqual([]);
    }
  );
});

describe("non-transactional pragma & concurrent index rules", () => {
  it("recognizes -- pinpoint:non-transactional only in leading comment header", () => {
    expect(
      hasNonTransactionalPragma(
        `-- generated\n${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS idx ON t (c);`
      )
    ).toBe(true);
    expect(
      hasNonTransactionalPragma(
        `SELECT 1;\n${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS idx ON t (c);`
      )
    ).toBe(false);
  });

  it("flags CONCURRENTLY or ALTER TYPE ADD VALUE without the pragma", () => {
    const concurrent = classifyMigrationSql(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_a" ON "t" ("c");'
    );
    expect(concurrent.nonTransactional).toBe(false);
    expect(concurrent.requiresNonTransactional).toBe(true);
    expect(concurrent.lintErrors.map((e) => e.rule)).toContain(
      "require-non-transactional-pragma"
    );

    const alterType = classifyMigrationSql(
      "ALTER TYPE issue_severity ADD VALUE 'blocker';"
    );
    expect(alterType.lintErrors.map((e) => e.rule)).toContain(
      "require-non-transactional-pragma"
    );
  });

  it("requires IF NOT EXISTS on non-transactional CREATE INDEX CONCURRENTLY", () => {
    const missingIfNotExists = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nCREATE UNIQUE INDEX CONCURRENTLY "idx_a" ON "public"."t" ("c");`
    );
    expect(missingIfNotExists.nonTransactional).toBe(true);
    expect(missingIfNotExists.lintErrors.map((e) => e.rule)).toContain(
      "concurrent-index-require-if-not-exists"
    );
  });

  it("requires idempotency guards on non-transactional ALTER TYPE ADD VALUE and DROP INDEX CONCURRENTLY", () => {
    const alterTypeNoGuard = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nALTER TYPE "public"."issue_status" ADD VALUE 'triaged';`
    );
    expect(alterTypeNoGuard.lintErrors.map((e) => e.rule)).toContain(
      "non-transactional-alter-type-require-if-not-exists"
    );

    const alterTypeWithGuard = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nALTER TYPE "public"."issue_status" ADD VALUE IF NOT EXISTS 'triaged';`
    );
    expect(alterTypeWithGuard.lintErrors).toEqual([]);

    const dropIndexNoGuard = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nDROP INDEX CONCURRENTLY "idx_old";`
    );
    expect(dropIndexNoGuard.lintErrors.map((e) => e.rule)).toContain(
      "non-transactional-drop-index-require-if-exists"
    );

    const dropIndexWithGuard = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nDROP INDEX CONCURRENTLY IF EXISTS "idx_old";`
    );
    expect(dropIndexWithGuard.lintErrors).toEqual([]);
  });

  it("forbids explicit BEGIN/COMMIT in non-transactional migrations", () => {
    const res = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nBEGIN;\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_a" ON "t" ("c");\nCOMMIT;`
    );
    expect(res.lintErrors.map((e) => e.rule)).toContain(
      "non-transactional-forbids-explicit-tx"
    );
  });

  it("does not treat PL/pgSQL BEGIN/END inside DO blocks as explicit transactions", () => {
    const res = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nDO $$ BEGIN IF true THEN PERFORM 1; END IF; END $$;`
    );
    expect(res.lintErrors.map((e) => e.rule)).not.toContain(
      "non-transactional-forbids-explicit-tx"
    );
    expect(res.lintErrors).toEqual([]);
  });

  it("requires --> statement-breakpoint between multiple statements in non-transactional migrations", () => {
    const missingBreakpoints = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_a" ON "t" ("a");\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_b" ON "t" ("b");`
    );
    expect(missingBreakpoints.lintErrors.map((e) => e.rule)).toContain(
      "non-transactional-require-statement-breakpoints"
    );

    const withBreakpoints = classifyMigrationSql(
      `${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_a" ON "t" ("a");\n${DRIZZLE_STATEMENT_BREAKPOINT}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_b" ON "t" ("b");`
    );
    expect(withBreakpoints.lintErrors).toEqual([]);
  });

  it("splitExecutableSqlStatements splits multi-statement SQL while preserving literals and dollar-quoted blocks", () => {
    const parts = splitExecutableSqlStatements(`
      -- comment with ; semicolon
      ALTER TYPE status ADD VALUE IF NOT EXISTS 'a;b';
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_x" ON "t" ("c");
      DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;
    `);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toContain("'a;b'");
    expect(parts[1]).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_x"'
    );
    expect(parts[2]).toContain("PERFORM 1; PERFORM 2;");
  });

  it("extracts schema-qualified and unqualified concurrent index targets", () => {
    const targets = extractConcurrentIndexTargets(`
      ${NON_TRANSACTIONAL_PRAGMA}
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_unqualified" ON "machines" ("name");
      CREATE UNIQUE INDEX CONCURRENTLY "public"."idx_qualified" ON "public"."machines" ("slug");
    `);
    expect(targets).toEqual([
      expect.objectContaining({
        schema: null,
        name: "idx_unqualified",
        ifNotExists: true,
      }),
      expect.objectContaining({
        schema: "public",
        name: "idx_qualified",
        ifNotExists: false,
      }),
    ]);
  });
});

describe("lintMigrationFiles (Squawk + classifier) & CLI", () => {
  it("grandfathers baseline migrations <= 0117 and lints >= 0118", () => {
    expect(isBaselineMigrationFile("drizzle/0000_initv2.sql")).toBe(true);
    expect(
      isBaselineMigrationFile("drizzle/0117_organization-account.sql")
    ).toBe(true);
    expect(isBaselineMigrationFile("drizzle/0118_new-feature.sql")).toBe(false);
  });

  it("passes Squawk + classifier on valid additive and non-transactional migrations", () => {
    const dir = makeTempDir();
    const additive = path.join(dir, "0118_add-column.sql");
    const concurrent = path.join(dir, "0119_add-index.sql");

    writeFileSync(
      additive,
      'ALTER TABLE "machines" ADD COLUMN "notes" text;\n'
    );
    writeFileSync(
      concurrent,
      `${NON_TRANSACTIONAL_PRAGMA}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_machines_notes" ON "machines" ("notes");\n`
    );

    const report = lintMigrationFiles([additive, concurrent]);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.checkedFiles).toEqual([additive, concurrent]);
  });

  it("fails Squawk on a blocking non-concurrent index in a post-baseline migration", () => {
    const dir = makeTempDir();
    const blocking = path.join(dir, "0118_blocking-index.sql");
    writeFileSync(
      blocking,
      'CREATE INDEX "idx_machines_notes" ON "machines" ("notes");\n'
    );

    const report = lintMigrationFiles([blocking]);
    expect(report.ok).toBe(false);
    expect(report.errors.join("\n")).toContain(
      "require-concurrent-index-creation"
    );
  });

  it("surfaces ENOENT and pnpm install hint when squawk binary is missing", () => {
    const dir = makeTempDir();
    const file = path.join(dir, "0118_add-col.sql");
    writeFileSync(file, 'ALTER TABLE "machines" ADD COLUMN "notes" text;\n');
    const missingBin = path.join(dir, "nonexistent-squawk-bin");

    const fileReport = lintMigrationFiles([file], { squawkBin: missingBin });
    expect(fileReport.ok).toBe(false);
    expect(fileReport.errors.join("\n")).toContain("ENOENT");
    expect(fileReport.errors.join("\n")).toContain("pnpm install");

    const configReport = lintMigrationFiles([], { squawkBin: missingBin });
    expect(configReport.ok).toBe(false);
    expect(configReport.errors.join("\n")).toContain("ENOENT");
    expect(configReport.errors.join("\n")).toContain("pnpm install");
  });

  it("CLI outputs machine-readable JSON for classifyMigrationFiles", () => {
    const dir = makeTempDir();
    const file = path.join(dir, "0118_drop-col.sql");
    writeFileSync(file, 'ALTER TABLE "machines" DROP COLUMN "legacy";\n');

    const cli = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), "scripts/classify-migrations.mjs"), file],
      { encoding: "utf8" }
    );
    expect(cli.status).toBe(0);
    const parsed: unknown = JSON.parse(cli.stdout);
    expect(parsed).toMatchObject({
      destructive: true,
      nonTransactional: false,
      reasons: [
        expect.objectContaining({
          rule: "drop-column",
        }),
      ],
    });
  });
});
