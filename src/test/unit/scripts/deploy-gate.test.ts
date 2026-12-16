/**
 * Unit tests for `scripts/workflow/deploy-gate.mjs` — the scheduled deploy gate,
 * rollback-pause guard, migration classifier bridge, health verifier, and
 * automatic instant rollback orchestrator (Wave 3 PR 3A).
 */

import { describe, expect, it, vi } from "vitest";

import {
  classifyChangedMigrations,
  classifySqlFallback,
  type createVercelClient,
  detectRollbackState,
  evaluatePlan,
  executePromoteAndVerify,
  isDocsOnlyChangeSet,
  normalizeVercelDeployment,
  sendOpsAlert,
  verifyProductionHealth,
} from "../../../../scripts/workflow/deploy-gate.mjs";

const SHA_OLD = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_LIVE = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SHA_HEAD = "3333333ccccccccccccccccccccccccccccccccc";
const SHA_ROLLED_BACK = "4444444ddddddddddddddddddddddddddddddddd";

const instantSleep = () => Promise.resolve();

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFakeVercel(
  overrides: Partial<ReturnType<typeof createVercelClient>> = {}
): ReturnType<typeof createVercelClient> {
  return {
    orgId: "team_test",
    projectId: "prj_test",
    getProject: vi.fn().mockResolvedValue({
      liveDeployment: {
        id: "dpl_live",
        commitSha: SHA_LIVE,
        state: "READY",
        readySubstate: "PROMOTED",
        createdAt: 1_700_000_000_000,
        aliasAssigned: true,
        target: "production",
      },
      lastAliasRequest: {
        type: "promote",
        fromDeploymentId: "dpl_old",
        toDeploymentId: "dpl_live",
        jobStatus: "SUCCEEDED",
      },
    }),
    listProductionDeployments: vi.fn().mockResolvedValue([
      {
        id: "dpl_staged",
        commitSha: SHA_HEAD,
        state: "READY",
        readySubstate: "STAGED",
        createdAt: 1_700_000_100_000,
        aliasAssigned: true,
        target: "production",
      },
      {
        id: "dpl_live",
        commitSha: SHA_LIVE,
        state: "READY",
        readySubstate: "PROMOTED",
        createdAt: 1_700_000_000_000,
        aliasAssigned: true,
        target: "production",
      },
    ]),
    promoteDeployment: vi.fn().mockResolvedValue({}),
    rollbackDeployment: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

describe("isDocsOnlyChangeSet", () => {
  it("returns true when every path is docs, root markdown, agent config, issue template, or LICENSE", () => {
    expect(
      isDocsOnlyChangeSet([
        "docs/feature-specs/release-pipeline.md",
        "AGENTS.md",
        "README.md",
        ".agents/skills/pinpoint-deployment/SKILL.md",
        ".claude/settings.json",
        ".github/ISSUE_TEMPLATE/bug.yml",
        "LICENSE",
      ])
    ).toBe(true);
  });

  it("returns false when any runtime or migration path is included", () => {
    expect(isDocsOnlyChangeSet(["docs/ENV_VARS.md", "src/lib/url.ts"])).toBe(
      false
    );
    expect(isDocsOnlyChangeSet(["drizzle/0118_add_col.sql"])).toBe(false);
    expect(isDocsOnlyChangeSet(["src/components/README.md"])).toBe(false);
    expect(isDocsOnlyChangeSet([])).toBe(false);
  });
});

describe("migration classification", () => {
  it("treats additive SQL (including FK ON UPDATE no action / triggers / grants) as non-destructive and ignores comments or string literals", () => {
    const safeSql = `
      -- DROP TABLE users; TRUNCATE machines; DELETE FROM issues;
      /* ALTER TABLE machines DROP COLUMN name; UPDATE machines SET name = 'x'; */
      ALTER TABLE "machines" ADD COLUMN "notes" text DEFAULT 'DROP TABLE example';
      ALTER TABLE "issues" ADD CONSTRAINT "issues_machine_id_fk" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE no action ON UPDATE no action NOT VALID;
      CREATE TRIGGER "trg_touch" BEFORE UPDATE ON "machines" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
      GRANT UPDATE ON TABLE "machines" TO authenticated;
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_machines_notes" ON "machines" ("notes");
    `;
    const result = classifySqlFallback(safeSql, "drizzle/0118_additive.sql");
    expect(result.destructive).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it.each([
    ["drop-object (column)", "ALTER TABLE machines DROP COLUMN legacy_id;"],
    ["drop-object (index)", "DROP INDEX IF EXISTS idx_old;"],
    [
      "drop-object (constraint)",
      "ALTER TABLE issues DROP CONSTRAINT fk_issues_machine;",
    ],
    ["drop-object (sequence)", "DROP SEQUENCE old_seq;"],
    ["drop-object (extension)", "DROP EXTENSION pg_trgm;"],
    ["drop-object (domain)", "DROP DOMAIN custom_email;"],
    ["truncate-table", "TRUNCATE TABLE audit_logs;"],
    ["delete-from", "DELETE FROM issues WHERE status = 'archived';"],
    ["update-data", 'UPDATE "machines" SET "notes" = NULL;'],
    [
      "update-data (schema-qualified with alias)",
      "SELECT 1; UPDATE ONLY public.machines AS m SET notes = 'x';",
    ],
    [
      "update-data (CTE WITH ... UPDATE ... SET)",
      "WITH stale AS (SELECT id FROM machines WHERE notes IS NULL) UPDATE machines SET notes = 'migrated' FROM stale WHERE machines.id = stale.id;",
    ],
    [
      "update-data (inside DO block BEGIN ... UPDATE ... SET)",
      "DO $$ BEGIN UPDATE machines SET notes = 'x'; END $$;",
    ],
    ["alter-rename", "ALTER TABLE machines RENAME COLUMN a TO b;"],
    [
      "alter-column-type",
      "ALTER TABLE machines ALTER COLUMN year TYPE integer;",
    ],
    ["set-not-null", "ALTER TABLE machines ALTER COLUMN name SET NOT NULL;"],
    [
      "add-column-not-null-no-default",
      "ALTER TABLE machines ADD COLUMN serial text NOT NULL;",
    ],
    ["rls-policy-change", "DROP POLICY my_policy ON machines;"],
    [
      "blocking-unique-index",
      "CREATE UNIQUE INDEX idx_machines_initials ON machines (initials);",
    ],
    [
      "blocking-constraint",
      "ALTER TABLE issues ADD CONSTRAINT chk_status CHECK (status <> '');",
    ],
  ])("flags destructive DDL/DML rule %s", (_rule, sql) => {
    const result = classifySqlFallback(sql, "drizzle/0119_destructive.sql");
    expect(result.destructive).toBe(true);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("fails closed as destructive when canonical scripts/classify-migrations.mjs is absent", () => {
    const result = classifyChangedMigrations(["drizzle/0118_additive.sql"], {
      cwd: "/repo",
      existsSyncImpl: (filePath: string) =>
        !filePath.endsWith("classify-migrations.mjs"),
      readFileSyncImpl: () => 'ALTER TABLE "machines" ADD COLUMN "notes" text;',
    });

    expect(result.hasMigrations).toBe(true);
    expect(result.hasDestructiveMigrations).toBe(true);
    expect(result.usedCanonicalClassifier).toBe(false);
    expect(result.reasons[0]).toContain("failing closed");
  });

  it("delegates to scripts/classify-migrations.mjs when present and formats object reasons cleanly", () => {
    const execMock = vi.fn().mockReturnValue(
      JSON.stringify({
        destructive: true,
        nonTransactional: false,
        reasons: [
          {
            file: "drizzle/0120_drop.sql",
            rule: "drop-column",
            message: "ALTER TABLE ... DROP COLUMN removes an existing column",
            statement: 'ALTER TABLE "machines" DROP COLUMN "legacy"',
          },
          "string-fallback-reason",
        ],
        files: [],
      })
    );
    const result = classifyChangedMigrations(["drizzle/0120_drop.sql"], {
      cwd: "/repo",
      existsSyncImpl: vi.fn().mockReturnValue(true),
      execFileSyncImpl: execMock,
    });

    expect(result.hasMigrations).toBe(true);
    expect(result.hasDestructiveMigrations).toBe(true);
    expect(result.usedCanonicalClassifier).toBe(true);
    expect(result.reasons).toEqual([
      "drizzle/0120_drop.sql: drop-column - ALTER TABLE ... DROP COLUMN removes an existing column",
      "string-fallback-reason",
    ]);
    expect(result.reasons.join("\n")).not.toContain("[object Object]");
    expect(execMock).toHaveBeenCalledWith(
      process.execPath,
      ["/repo/scripts/classify-migrations.mjs", "drizzle/0120_drop.sql"],
      expect.objectContaining({ cwd: "/repo", encoding: "utf8" })
    );
  });
});

describe("detectRollbackState", () => {
  const liveDeployment = {
    id: "dpl_live",
    commitSha: SHA_LIVE,
    state: "READY",
    readySubstate: "PROMOTED",
    createdAt: 1_700_000_000_000,
    aliasAssigned: true,
    target: "production",
  };

  it("detects rollback when Vercel lastAliasRequest.type is rollback", () => {
    const result = detectRollbackState({
      liveDeployment,
      lastAliasRequest: {
        type: "rollback",
        fromDeploymentId: "dpl_bad",
        toDeploymentId: "dpl_live",
        jobStatus: "SUCCEEDED",
      },
      recentProductionDeployments: [
        {
          id: "dpl_bad",
          commitSha: SHA_ROLLED_BACK,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        liveDeployment,
      ],
      isAncestor: () => false,
    });

    expect(result.rollbackDetected).toBe(true);
    expect(result.rolledBackFromSha).toBe(SHA_ROLLED_BACK);
  });

  it("does NOT false-positive on a READY staged build with truthy aliasAssigned and readySubstate STAGED", () => {
    const stagedDeployment = normalizeVercelDeployment({
      uid: "dpl_staged_branch_alias",
      meta: { githubCommitSha: SHA_HEAD },
      readyState: "READY",
      readySubstate: " staged ",
      createdAt: 1_797_461_546_649,
      aliasAssigned: 1_797_461_546_649,
      target: "production",
    });

    if (!stagedDeployment) {
      throw new Error("Expected normalized staged deployment");
    }
    expect(stagedDeployment).toMatchObject({
      aliasAssigned: true,
      readySubstate: "STAGED",
    });

    const result = detectRollbackState({
      liveDeployment,
      lastAliasRequest: {
        type: "promote",
        fromDeploymentId: "dpl_old",
        toDeploymentId: "dpl_live",
        jobStatus: "SUCCEEDED",
      },
      recentProductionDeployments: [stagedDeployment, liveDeployment],
      isAncestor: (a, b) => a === SHA_LIVE && b === SHA_HEAD,
    });

    expect(result.rollbackDetected).toBe(false);
    expect(result.rolledBackFromSha).toBeNull();
  });

  it.each(["PROMOTED", "ROLLING", "ROLLBACK"] as const)(
    "detects rollback when a newer READY deployment with readySubstate %s is ahead of live",
    (readySubstate) => {
      const prevDeployment = normalizeVercelDeployment({
        uid: `dpl_prev_${readySubstate.toLowerCase()}`,
        meta: { githubCommitSha: SHA_ROLLED_BACK },
        readyState: "READY",
        readySubstate,
        createdAt: 1_797_461_546_649,
        aliasAssigned: 1_797_461_546_649,
        target: "production",
      });

      if (!prevDeployment) {
        throw new Error("Expected normalized promoted deployment");
      }

      const result = detectRollbackState({
        liveDeployment,
        lastAliasRequest: null,
        recentProductionDeployments: [prevDeployment, liveDeployment],
        isAncestor: (a, b) => a === SHA_LIVE && b === SHA_ROLLED_BACK,
      });

      expect(result.rollbackDetected).toBe(true);
      expect(result.rolledBackFromSha).toBe(SHA_ROLLED_BACK);
    }
  );

  it("fails closed with a warning on an unknown non-STAGED readySubstate ahead of live", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const unknownSubstateDeployment = normalizeVercelDeployment({
        uid: "dpl_future_substate",
        meta: { githubCommitSha: SHA_ROLLED_BACK },
        readyState: "READY",
        readySubstate: "CANARY",
        createdAt: 1_797_461_546_649,
        aliasAssigned: 1_797_461_546_649,
        target: "production",
      });

      if (!unknownSubstateDeployment) {
        throw new Error("Expected normalized deployment");
      }

      const result = detectRollbackState({
        liveDeployment,
        lastAliasRequest: null,
        recentProductionDeployments: [
          unknownSubstateDeployment,
          liveDeployment,
        ],
        isAncestor: (a, b) => a === SHA_LIVE && b === SHA_ROLLED_BACK,
      });

      expect(result.rollbackDetected).toBe(true);
      expect(result.rolledBackFromSha).toBe(SHA_ROLLED_BACK);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('readySubstate "CANARY"')
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("falls back to aliasAssigned when readySubstate is omitted (older API/fixtures)", () => {
    const promotedWithoutSubstate = normalizeVercelDeployment({
      uid: "dpl_legacy_promoted",
      meta: { githubCommitSha: SHA_ROLLED_BACK },
      readyState: "READY",
      createdAt: 1_700_000_100_000,
      aliasAssigned: 1_700_000_100_000,
      target: "production",
    });
    const stagedWithoutSubstate = normalizeVercelDeployment({
      uid: "dpl_legacy_staged",
      meta: { githubCommitSha: SHA_HEAD },
      readyState: "READY",
      createdAt: 1_700_000_100_000,
      aliasAssigned: false,
      target: "production",
    });

    if (!promotedWithoutSubstate || !stagedWithoutSubstate) {
      throw new Error("Expected normalized legacy deployments");
    }
    expect(promotedWithoutSubstate).toMatchObject({ readySubstate: null });
    expect(stagedWithoutSubstate).toMatchObject({ readySubstate: null });

    const rollbackResult = detectRollbackState({
      liveDeployment,
      lastAliasRequest: null,
      recentProductionDeployments: [promotedWithoutSubstate, liveDeployment],
      isAncestor: (a, b) => a === SHA_LIVE && b === SHA_ROLLED_BACK,
    });
    expect(rollbackResult.rollbackDetected).toBe(true);
    expect(rollbackResult.rolledBackFromSha).toBe(SHA_ROLLED_BACK);

    const stagedResult = detectRollbackState({
      liveDeployment,
      lastAliasRequest: {
        type: "promote",
        fromDeploymentId: "dpl_old",
        toDeploymentId: "dpl_live",
        jobStatus: "SUCCEEDED",
      },
      recentProductionDeployments: [stagedWithoutSubstate, liveDeployment],
      isAncestor: (a, b) => a === SHA_LIVE && b === SHA_HEAD,
    });
    expect(stagedResult.rollbackDetected).toBe(false);
    expect(stagedResult.rolledBackFromSha).toBeNull();
  });
});

describe("evaluatePlan", () => {
  it("pauses cleanly when DEPLOY_FREEZE is enabled and force is false", async () => {
    const vercel = makeFakeVercel();
    const plan = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_HEAD,
        deployFreeze: true,
        force: false,
        allowDestructive: false,
      },
      { vercel }
    );

    expect(plan.shouldDeploy).toBe(false);
    expect(plan.exitCode).toBe(0);
    expect(plan.status).toBe("skipped_freeze");
    expect(vercel.getProject).not.toHaveBeenCalled();
  });

  it("skips cleanly when HEAD is already live unless force is true", async () => {
    const vercel = makeFakeVercel();
    const skipped = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_LIVE,
        deployFreeze: false,
        force: false,
        allowDestructive: false,
      },
      { vercel }
    );
    expect(skipped.shouldDeploy).toBe(false);
    expect(skipped.exitCode).toBe(0);
    expect(skipped.status).toBe("already_live");

    const forced = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_LIVE,
        deployFreeze: false,
        force: true,
        allowDestructive: false,
      },
      {
        vercel,
        isAncestor: () => true,
        listChangedFiles: () => [],
      }
    );
    expect(forced.shouldDeploy).toBe(true);
    expect(forced.hasMigrations).toBe(false);
  });

  it("pauses and alerts pinpoint-ops when a rollback is detected on a scheduled run", async () => {
    const vercel = makeFakeVercel({
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_live",
          commitSha: SHA_LIVE,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_000_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "rollback",
          fromDeploymentId: "dpl_bad",
          toDeploymentId: "dpl_live",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const plan = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
      },
      { vercel, sendAlert }
    );

    expect(plan.shouldDeploy).toBe(false);
    expect(plan.exitCode).toBe(0);
    expect(plan.status).toBe("paused_rollback");
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "digest",
        title: expect.stringContaining("rollback"),
      })
    );
  });

  it("skips docs-only diffs on scheduled runs", async () => {
    const vercel = makeFakeVercel();
    const plan = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: false,
      },
      {
        vercel,
        isAncestor: () => true,
        listChangedFiles: (_a, _b, pathspec) =>
          pathspec ? [] : ["docs/ENV_VARS.md", "README.md"],
      }
    );

    expect(plan.shouldDeploy).toBe(false);
    expect(plan.exitCode).toBe(0);
    expect(plan.status).toBe("skipped_docs_only");
  });

  it("always refuses destructive migrations on schedule, and requires allowDestructive on workflow_dispatch (even with force)", async () => {
    const vercel = makeFakeVercel();
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });
    const destructiveClassifier = () => ({
      hasMigrations: true,
      hasDestructiveMigrations: true,
      reasons: ["drizzle/0120_drop.sql: drop-object"],
      usedCanonicalClassifier: true,
    });
    const deps = {
      vercel,
      sendAlert,
      isAncestor: () => true,
      listChangedFiles: (_a: string, _b: string, pathspec?: string) =>
        pathspec ? ["drizzle/0120_drop.sql"] : ["drizzle/0120_drop.sql"],
      classifyMigrations: destructiveClassifier,
    };

    // Scheduled run refuses even if allowDestructive were somehow true
    const scheduled = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: true,
      },
      deps
    );
    expect(scheduled.shouldDeploy).toBe(false);
    expect(scheduled.exitCode).toBe(1);
    expect(scheduled.status).toBe("blocked_destructive");
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "digest" })
    );

    // Manual dispatch with force=true but allowDestructive=false still refuses
    const forcedWithoutOptIn = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: true,
        allowDestructive: false,
      },
      deps
    );
    expect(forcedWithoutOptIn.shouldDeploy).toBe(false);
    expect(forcedWithoutOptIn.exitCode).toBe(1);

    // Manual dispatch with allowDestructive=true proceeds
    const approved = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: true,
      },
      deps
    );
    expect(approved.shouldDeploy).toBe(true);
    expect(approved.exitCode).toBe(0);
    expect(approved.hasMigrations).toBe(true);
    expect(approved.hasDestructiveMigrations).toBe(true);
  });

  it("returns blocked_unknown_history when live commit cannot be diffed against HEAD, requiring BOTH force=true and allowDestructive=true", async () => {
    const vercel = makeFakeVercel();
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const scheduled = await evaluatePlan(
      {
        eventName: "schedule",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
      },
      {
        vercel,
        sendAlert,
        isAncestor: () => false,
      }
    );
    expect(scheduled.shouldDeploy).toBe(false);
    expect(scheduled.exitCode).toBe(1);
    expect(scheduled.status).toBe("blocked_unknown_history");
    expect(scheduled.hasMigrations).toBe(false);
    expect(scheduled.hasDestructiveMigrations).toBe(false);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "digest",
        title: expect.stringContaining("unknown diff history"),
      })
    );

    // Manual dispatch with only allowDestructive=true (no force) is still blocked
    const manualNoForce = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: false,
        allowDestructive: true,
      },
      {
        vercel,
        sendAlert,
        isAncestor: () => false,
      }
    );
    expect(manualNoForce.shouldDeploy).toBe(false);
    expect(manualNoForce.status).toBe("blocked_unknown_history");

    // Manual dispatch with only force=true (no allowDestructive) is ALSO blocked
    const manualForceOnly = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: true,
        allowDestructive: false,
      },
      {
        vercel,
        sendAlert,
        isAncestor: () => false,
      }
    );
    expect(manualForceOnly.shouldDeploy).toBe(false);
    expect(manualForceOnly.status).toBe("blocked_unknown_history");

    // Manual dispatch with BOTH force=true and allowDestructive=true overrides
    // and sets hasDestructiveMigrations=true (auto-rollback disabled)
    const manualBoth = await evaluatePlan(
      {
        eventName: "workflow_dispatch",
        headSha: SHA_HEAD,
        deployFreeze: false,
        force: true,
        allowDestructive: true,
      },
      {
        vercel,
        sendAlert,
        isAncestor: () => false,
      }
    );
    expect(manualBoth.shouldDeploy).toBe(true);
    expect(manualBoth.exitCode).toBe(0);
    expect(manualBoth.hasMigrations).toBe(true);
    expect(manualBoth.hasDestructiveMigrations).toBe(true);
  });
});

describe("verifyProductionHealth", () => {
  it("retries transient failures and verifies status ok plus matching commit prefix", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse(503, { status: "unavailable" }))
      .mockResolvedValueOnce(
        makeJsonResponse(200, { status: "ok", commit: SHA_LIVE.slice(0, 7) })
      )
      .mockResolvedValueOnce(
        makeJsonResponse(200, { status: "ok", commit: SHA_HEAD.slice(0, 7) })
      );

    const result = await verifyProductionHealth({
      expectedSha: SHA_HEAD,
      attempts: 4,
      intervalMs: 1,
      fetchImpl: fetchMock,
      sleep: instantSleep,
    });

    expect(result).toEqual({
      ok: true,
      attemptsUsed: 3,
      commit: SHA_HEAD.slice(0, 7),
      commitVerified: true,
    });
  });

  it("gracefully accepts pre-#2775 /api/health/db responses that omit commit", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

    const result = await verifyProductionHealth({
      expectedSha: SHA_HEAD,
      attempts: 2,
      intervalMs: 1,
      fetchImpl: fetchMock,
      sleep: instantSleep,
    });

    expect(result).toEqual({
      ok: true,
      attemptsUsed: 1,
      commit: null,
      commitVerified: false,
    });
  });

  it("fails after exhausting retries when commit never matches", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          makeJsonResponse(200, { status: "ok", commit: SHA_OLD.slice(0, 7) })
        )
      );

    const result = await verifyProductionHealth({
      expectedSha: SHA_HEAD,
      attempts: 3,
      intervalMs: 1,
      fetchImpl: fetchMock,
      sleep: instantSleep,
    });

    expect(result.ok).toBe(false);
    expect(result.attemptsUsed).toBe(3);
    expect(result.reason).toContain("commit mismatch");
  });
});

describe("executePromoteAndVerify", () => {
  it("waits for staged READY build, promotes, and verifies live health", async () => {
    const vercel = makeFakeVercel({
      listProductionDeployments: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: "dpl_staged",
            commitSha: SHA_HEAD,
            state: "BUILDING",
            readySubstate: null,
            createdAt: 1_700_000_100_000,
            aliasAssigned: false,
            target: "production",
          },
        ])
        .mockResolvedValueOnce([
          {
            id: "dpl_staged",
            commitSha: SHA_HEAD,
            state: "READY",
            readySubstate: "STAGED",
            createdAt: 1_700_000_100_000,
            aliasAssigned: true,
            target: "production",
          },
        ]),
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_staged",
          commitSha: SHA_HEAD,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "promote",
          toDeploymentId: "dpl_staged",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          makeJsonResponse(200, { status: "ok", commit: SHA_HEAD.slice(0, 7) })
        )
      );
    const sendAlert = vi.fn();

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_HEAD,
        previousDeploymentId: "dpl_live",
        hasMigrations: false,
        hasDestructiveMigrations: false,
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(true);
    expect(result.outcome).toBe("promoted_healthy");
    expect(vercel.promoteDeployment).toHaveBeenCalledWith("dpl_staged");
    expect(vercel.rollbackDeployment).not.toHaveBeenCalled();
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it("executes Automatic Instant Rollback and sends immediate alert when safe deploy fails health check", async () => {
    const vercel = makeFakeVercel({
      getProject: vi
        .fn()
        // After promote -> settles on dpl_staged
        .mockResolvedValueOnce({
          liveDeployment: {
            id: "dpl_staged",
            commitSha: SHA_HEAD,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_100_000,
            aliasAssigned: true,
            target: "production",
          },
          lastAliasRequest: {
            type: "promote",
            toDeploymentId: "dpl_staged",
            jobStatus: "SUCCEEDED",
          },
        })
        // After rollback -> settles back on dpl_live
        .mockResolvedValueOnce({
          liveDeployment: {
            id: "dpl_live",
            commitSha: SHA_LIVE,
            state: "READY",
            readySubstate: "ROLLBACK",
            createdAt: 1_700_000_000_000,
            aliasAssigned: true,
            target: "production",
          },
          lastAliasRequest: {
            type: "rollback",
            fromDeploymentId: "dpl_staged",
            toDeploymentId: "dpl_live",
            jobStatus: "SUCCEEDED",
          },
        }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
      );
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_HEAD,
        previousDeploymentId: "dpl_live",
        hasMigrations: true,
        hasDestructiveMigrations: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("rolled_back");
    expect(vercel.rollbackDeployment).toHaveBeenCalledWith("dpl_live");
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "immediate",
        title: expect.stringContaining("Automatic rollback"),
      })
    );
  });

  it("NEVER auto-rolls back a destructive migration deploy on health failure and sends critical immediate alert", async () => {
    const vercel = makeFakeVercel({
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_staged",
          commitSha: SHA_HEAD,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "promote",
          toDeploymentId: "dpl_staged",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
      );
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_HEAD,
        previousDeploymentId: "dpl_live",
        hasMigrations: true,
        hasDestructiveMigrations: true,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("destructive_health_failed_no_rollback");
    expect(vercel.rollbackDeployment).not.toHaveBeenCalled();
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "immediate",
        title: expect.stringContaining("Destructive deploy"),
      })
    );
  });

  it("retries promotion once on transient error and succeeds on second attempt", async () => {
    const vercel = makeFakeVercel({
      promoteDeployment: vi
        .fn()
        .mockRejectedValueOnce(new Error("Vercel API HTTP 502"))
        .mockResolvedValueOnce({}),
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_staged",
          commitSha: SHA_HEAD,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "promote",
          toDeploymentId: "dpl_staged",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          makeJsonResponse(200, { status: "ok", commit: SHA_HEAD.slice(0, 7) })
        )
      );

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_HEAD,
        previousDeploymentId: "dpl_live",
        hasMigrations: true,
        hasDestructiveMigrations: false,
        healthAttempts: 1,
        healthIntervalMs: 1,
        promoteSettlePollMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep }
    );

    expect(result.ok).toBe(true);
    expect(result.outcome).toBe("promoted_healthy");
    expect(vercel.promoteDeployment).toHaveBeenCalledTimes(2);
  });

  it("falls back to the next-older strictly older previously-promoted READY production deployment (ignoring newer and older staged builds) when previousDeploymentId === stagedDeployment.id", async () => {
    const vercel = makeFakeVercel({
      listProductionDeployments: vi
        .fn()
        // First call (waitForStagedDeployment) + second call (rollback fallback lookup)
        .mockResolvedValue([
          {
            id: "dpl_newer_unpromoted",
            commitSha: SHA_HEAD,
            state: "READY",
            readySubstate: "STAGED",
            createdAt: 1_700_000_200_000,
            aliasAssigned: true,
            target: "production",
          },
          {
            id: "dpl_live",
            commitSha: SHA_LIVE,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_100_000,
            aliasAssigned: true,
            target: "production",
          },
          {
            id: "dpl_older_staged",
            commitSha: SHA_OLD,
            state: "READY",
            readySubstate: "STAGED",
            createdAt: 1_700_000_075_000,
            aliasAssigned: true,
            target: "production",
          },
          {
            id: "dpl_older_ready",
            commitSha: SHA_OLD,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_050_000,
            aliasAssigned: true,
            target: "production",
          },
          {
            id: "dpl_oldest_ready",
            commitSha: SHA_OLD,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_000_000,
            aliasAssigned: true,
            target: "production",
          },
        ]),
      getProject: vi
        .fn()
        // After promote -> settles on dpl_live
        .mockResolvedValueOnce({
          liveDeployment: {
            id: "dpl_live",
            commitSha: SHA_LIVE,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_100_000,
            aliasAssigned: true,
            target: "production",
          },
          lastAliasRequest: {
            type: "promote",
            toDeploymentId: "dpl_live",
            jobStatus: "SUCCEEDED",
          },
        })
        // After fallback rollback -> settles on dpl_older_ready
        .mockResolvedValueOnce({
          liveDeployment: {
            id: "dpl_older_ready",
            commitSha: SHA_OLD,
            state: "READY",
            readySubstate: "ROLLBACK",
            createdAt: 1_700_000_000_000,
            aliasAssigned: true,
            target: "production",
          },
          lastAliasRequest: {
            type: "rollback",
            fromDeploymentId: "dpl_live",
            toDeploymentId: "dpl_older_ready",
            jobStatus: "SUCCEEDED",
          },
        }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
      );
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_LIVE,
        previousDeploymentId: "dpl_live",
        hasMigrations: false,
        hasDestructiveMigrations: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("rolled_back");
    expect(result.rolledBackToDeploymentId).toBe("dpl_older_ready");
    expect(vercel.rollbackDeployment).toHaveBeenCalledWith("dpl_older_ready");
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "immediate",
        title: expect.stringContaining("Automatic rollback"),
      })
    );
  });

  it("does NOT roll back to an older STAGED deployment when no older non-STAGED READY candidate exists", async () => {
    const vercel = makeFakeVercel({
      listProductionDeployments: vi.fn().mockResolvedValue([
        {
          id: "dpl_live",
          commitSha: SHA_LIVE,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        {
          id: "dpl_older_staged_only",
          commitSha: SHA_OLD,
          state: "READY",
          readySubstate: "STAGED",
          createdAt: 1_700_000_050_000,
          aliasAssigned: true,
          target: "production",
        },
      ]),
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_live",
          commitSha: SHA_LIVE,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_100_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "promote",
          toDeploymentId: "dpl_live",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
      );
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_LIVE,
        previousDeploymentId: "dpl_live",
        hasMigrations: false,
        hasDestructiveMigrations: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe(
      "health_failed_no_distinct_previous_deployment"
    );
    expect(vercel.rollbackDeployment).not.toHaveBeenCalled();
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "immediate",
        title: expect.stringContaining("no distinct previous deployment"),
      })
    );
  });

  it("skips no-op rollback and sends immediate alert when previousDeploymentId === stagedDeployment.id and no older READY deployment exists", async () => {
    const vercel = makeFakeVercel({
      listProductionDeployments: vi.fn().mockResolvedValue([
        {
          id: "dpl_live",
          commitSha: SHA_LIVE,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_000_000,
          aliasAssigned: true,
          target: "production",
        },
      ]),
      getProject: vi.fn().mockResolvedValue({
        liveDeployment: {
          id: "dpl_live",
          commitSha: SHA_LIVE,
          state: "READY",
          readySubstate: "PROMOTED",
          createdAt: 1_700_000_000_000,
          aliasAssigned: true,
          target: "production",
        },
        lastAliasRequest: {
          type: "promote",
          toDeploymentId: "dpl_live",
          jobStatus: "SUCCEEDED",
        },
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
      );
    const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

    const result = await executePromoteAndVerify(
      {
        headSha: SHA_LIVE,
        previousDeploymentId: "dpl_live",
        hasMigrations: false,
        hasDestructiveMigrations: false,
        opsUrl: "https://ops.example.test",
        oidcToken: "oidc-jwt",
        healthAttempts: 2,
        healthIntervalMs: 1,
      },
      { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe(
      "health_failed_no_distinct_previous_deployment"
    );
    expect(vercel.rollbackDeployment).not.toHaveBeenCalled();
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "immediate",
        title: expect.stringContaining("no distinct previous deployment"),
      })
    );
  });

  it("surfaces Vercel API lookup errors in the immediate alert when fallback rollback lookup fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const vercel = makeFakeVercel({
        listProductionDeployments: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: "dpl_live",
              commitSha: SHA_LIVE,
              state: "READY",
              readySubstate: "PROMOTED",
              createdAt: 1_700_000_000_000,
              aliasAssigned: true,
              target: "production",
            },
          ])
          .mockRejectedValueOnce(new Error("Vercel API HTTP 429")),
        getProject: vi.fn().mockResolvedValue({
          liveDeployment: {
            id: "dpl_live",
            commitSha: SHA_LIVE,
            state: "READY",
            readySubstate: "PROMOTED",
            createdAt: 1_700_000_000_000,
            aliasAssigned: true,
            target: "production",
          },
          lastAliasRequest: {
            type: "promote",
            toDeploymentId: "dpl_live",
            jobStatus: "SUCCEEDED",
          },
        }),
      });
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementation(() =>
          Promise.resolve(makeJsonResponse(503, { status: "unavailable" }))
        );
      const sendAlert = vi.fn().mockResolvedValue({ sent: true, status: 200 });

      const result = await executePromoteAndVerify(
        {
          headSha: SHA_LIVE,
          previousDeploymentId: "dpl_live",
          hasMigrations: false,
          hasDestructiveMigrations: false,
          opsUrl: "https://ops.example.test",
          oidcToken: "oidc-jwt",
          healthAttempts: 1,
          healthIntervalMs: 1,
        },
        { vercel, fetchImpl: fetchMock, sleep: instantSleep, sendAlert }
      );

      expect(result.ok).toBe(false);
      expect(result.outcome).toBe(
        "health_failed_no_distinct_previous_deployment"
      );
      expect(result).toMatchObject({
        fallbackLookupError: expect.stringContaining("429"),
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("Vercel API HTTP 429")
      );
      expect(vercel.rollbackDeployment).not.toHaveBeenCalled();
      expect(sendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "immediate",
          title: expect.stringContaining("rollback target lookup errored"),
          message: expect.stringContaining("Vercel API HTTP 429"),
        })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("sendOpsAlert", () => {
  it("gracefully no-ops when PINPOINT_OPS_URL or OIDC token is unset", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await sendOpsAlert(
      {
        opsUrl: "",
        oidcToken: "",
        severity: "immediate",
        title: "Test",
        message: "Body",
      },
      { fetchImpl: fetchMock }
    );

    expect(res).toEqual({ sent: false, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts a signed deploy-gate alert to /internal/alert", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(makeJsonResponse(200, { ok: true }));

    const res = await sendOpsAlert(
      {
        opsUrl: "https://ops.example.test/",
        oidcToken: "id-token-123",
        severity: "immediate",
        fingerprint: "deploy-gate:test",
        title: "Rollback fired",
        message: "Details here",
      },
      { fetchImpl: fetchMock }
    );

    expect(res).toEqual({ sent: true, status: 200 });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://ops.example.test/internal/alert",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer id-token-123",
          "Content-Type": "application/json",
        }),
      })
    );
  });
});
