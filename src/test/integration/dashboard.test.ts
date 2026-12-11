/**
 * Integration Test: Dashboard Queries with PGlite
 *
 * Tests dashboard-specific queries:
 * - Issues assigned to current user
 * - Recently reported issues
 * - Newest machines
 * - Recently fixed machines
 * - Dashboard stats
 */

import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  eq,
  desc,
  and,
  ne,
  sql,
  inArray,
  notInArray,
  not,
  exists,
} from "drizzle-orm";
import { asDbOrTx, getTestDb, setupTestDb } from "~/test/setup/pglite";
import { machines, issues, userProfiles } from "~/server/db/schema";
import {
  createTestMachine,
  createTestIssue,
  createTestUser,
} from "~/test/helpers/factories";
import { deriveMachineStatus } from "~/lib/machines/status";
import { CLOSED_STATUSES } from "~/lib/issues/status";
import { loadDashboardData } from "~/lib/dashboard/queries";
import { issueMachineNotRemoved } from "~/lib/machines/queries";

describe("Dashboard Queries (PGlite)", () => {
  // Set up worker-scoped PGlite and auto-cleanup after each test
  setupTestDb();

  describe("Assigned Issues Query", () => {
    it("should return only open issues assigned to specific user", async () => {
      const db = await getTestDb();

      // Create users
      const user1 = createTestUser({ firstName: "User", lastName: "1" });
      const user2 = createTestUser({ firstName: "User", lastName: "2" });
      const [testUser1] = await db
        .insert(userProfiles)
        .values(user1)
        .returning();
      const [testUser2] = await db
        .insert(userProfiles)
        .values(user2)
        .returning();

      // Create machine
      const testMachine = createTestMachine({ initials: "MM" });
      const [machine] = await db
        .insert(machines)
        .values(testMachine)
        .returning();

      // Create issues: 2 for user1 (1 open, 1 fixed), 1 for user2
      await db.insert(issues).values([
        createTestIssue(machine.initials, {
          title: "Issue 1 for User 1",
          issueNumber: 1,
          assignedTo: testUser1.id,
          status: "new",
        }),
        createTestIssue(machine.initials, {
          title: "Issue 2 for User 1 (fixed)",
          issueNumber: 2,
          assignedTo: testUser1.id,
          status: "fixed",
        }),
        createTestIssue(machine.initials, {
          title: "Issue for User 2",
          issueNumber: 3,
          assignedTo: testUser2.id,
          status: "new",
        }),
      ]);

      // Query assigned issues for user1 (dashboard query pattern)
      const assignedIssues = await db.query.issues.findMany({
        where: and(
          eq(issues.assignedTo, testUser1.id),
          ne(issues.status, "fixed")
        ),
        orderBy: desc(issues.createdAt),
        with: {
          machine: {
            columns: {
              id: true,
              name: true,
            },
          },
        },
      });

      // Should only return 1 open issue for user1
      expect(assignedIssues).toHaveLength(1);
      expect(assignedIssues[0].title).toBe("Issue 1 for User 1");
    });

    it("should return empty array when user has no assigned issues", async () => {
      const db = await getTestDb();

      const userId = randomUUID();

      // Query with no data
      const assignedIssues = await db.query.issues.findMany({
        where: and(eq(issues.assignedTo, userId), ne(issues.status, "fixed")),
      });

      expect(assignedIssues).toHaveLength(0);
    });
  });

  describe("Recently Reported Issues Query", () => {
    it("should return last 10 issues with machine and reporter", async () => {
      const db = await getTestDb();

      // Create user and machine
      const testUser = createTestUser({
        firstName: "Reporter",
        lastName: "User",
      });
      const [user] = await db.insert(userProfiles).values(testUser).returning();

      const testMachine = createTestMachine({ initials: "RR" });
      const [machine] = await db
        .insert(machines)
        .values(testMachine)
        .returning();

      // Create 12 issues to test limit of 10
      const issuesData = Array.from({ length: 12 }, (_, i) =>
        createTestIssue(machine.initials, {
          title: `Issue ${i + 1}`,
          issueNumber: i + 1,
          reportedBy: user.id,
          createdAt: new Date(Date.now() - (12 - i) * 1000), // Stagger timestamps
        })
      );
      await db.insert(issues).values(issuesData);

      // Query recent issues (dashboard query pattern)
      const recentIssues = await db.query.issues.findMany({
        orderBy: desc(issues.createdAt),
        limit: 10,
        with: {
          machine: {
            columns: {
              id: true,
              name: true,
            },
          },
          reportedByUser: {
            columns: {
              id: true,
              name: true,
            },
          },
        },
      });

      // Should return exactly 10 (most recent)
      expect(recentIssues).toHaveLength(10);
      expect(recentIssues[0].title).toBe("Issue 12"); // Most recent
      expect(recentIssues[9].title).toBe("Issue 3"); // 10th most recent
    });
  });

  describe("Newest Machines Query", () => {
    it("should return 3 most recently added machines ordered by createdAt", async () => {
      const db = await getTestDb();

      // Create 5 machines with staggered creation times
      const now = Date.now();
      await db
        .insert(machines)
        .values([
          createTestMachine({
            name: "Oldest Machine",
            initials: "M1",
            createdAt: new Date(now - 5000),
          }),
          createTestMachine({
            name: "Old Machine",
            initials: "M2",
            createdAt: new Date(now - 4000),
          }),
          createTestMachine({
            name: "Third Newest",
            initials: "M3",
            createdAt: new Date(now - 3000),
          }),
          createTestMachine({
            name: "Second Newest",
            initials: "M4",
            createdAt: new Date(now - 2000),
          }),
          createTestMachine({
            name: "Newest Machine",
            initials: "M5",
            createdAt: new Date(now - 1000),
          }),
        ])
        .returning();

      // Query newest machines (dashboard query pattern)
      const newestMachines = await db.query.machines.findMany({
        orderBy: desc(machines.createdAt),
        limit: 3,
        columns: {
          id: true,
          name: true,
          initials: true,
          createdAt: true,
        },
      });

      // Should return exactly 3 most recent machines
      expect(newestMachines).toHaveLength(3);
      expect(newestMachines[0].name).toBe("Newest Machine");
      expect(newestMachines[1].name).toBe("Second Newest");
      expect(newestMachines[2].name).toBe("Third Newest");
    });

    it("should return empty array when no machines exist", async () => {
      const db = await getTestDb();

      // Query with no machines
      const newestMachines = await db.query.machines.findMany({
        orderBy: desc(machines.createdAt),
        limit: 3,
      });

      expect(newestMachines).toHaveLength(0);
    });
  });

  describe("Recently Fixed Machines Query", () => {
    it("should return machines that had major/unplayable issues but now have none", async () => {
      const db = await getTestDb();

      // Create 4 machines
      const [machine1, machine2, machine3, machine4] = await db
        .insert(machines)
        .values([
          createTestMachine({ name: "Recently Fixed 1", initials: "RF1" }),
          createTestMachine({ name: "Recently Fixed 2", initials: "RF2" }),
          createTestMachine({ name: "Still Broken", initials: "SB" }),
          createTestMachine({ name: "Never Broken", initials: "NB" }),
        ])
        .returning();

      const now = Date.now();

      // Machine 1: Had major issue, now fixed (most recent fix)
      await db.insert(issues).values(
        createTestIssue(machine1.initials, {
          issueNumber: 1,
          severity: "major",
          status: "fixed",
          updatedAt: new Date(now - 1000),
        })
      );

      // Machine 2: Had unplayable issue, now fixed (older fix)
      await db.insert(issues).values(
        createTestIssue(machine2.initials, {
          issueNumber: 1,
          severity: "unplayable",
          status: "fixed",
          updatedAt: new Date(now - 2000),
        })
      );

      // Machine 3: Has major issue (closed) but ALSO has open major issue (should NOT appear)
      await db.insert(issues).values([
        createTestIssue(machine3.initials, {
          issueNumber: 1,
          severity: "major",
          status: "fixed",
          updatedAt: new Date(now - 500),
        }),
        createTestIssue(machine3.initials, {
          issueNumber: 2,
          severity: "major",
          status: "new",
        }),
      ]);

      // Machine 4: Never had major/unplayable issues (should NOT appear)
      await db.insert(issues).values(
        createTestIssue(machine4.initials, {
          issueNumber: 1,
          severity: "minor",
          status: "fixed",
        })
      );

      // Query recently fixed machines (dashboard query pattern)
      const recentlyFixedMachines = await db
        .select({
          id: machines.id,
          name: machines.name,
          initials: machines.initials,
          fixedAt: sql<Date | null>`max(${issues.updatedAt})`.as("fixed_at"),
        })
        .from(machines)
        .innerJoin(issues, eq(issues.machineInitials, machines.initials))
        .where(
          and(
            // Issue was major or unplayable
            inArray(issues.severity, ["major", "unplayable"]),
            // Issue is now closed
            inArray(issues.status, [...CLOSED_STATUSES]),
            // Machine has NO open major/unplayable issues currently
            not(
              exists(
                db
                  .select({ one: sql`1` })
                  .from(issues)
                  .where(
                    and(
                      eq(issues.machineInitials, machines.initials),
                      inArray(issues.severity, ["major", "unplayable"]),
                      notInArray(issues.status, [...CLOSED_STATUSES])
                    )
                  )
              )
            )
          )
        )
        .groupBy(machines.id, machines.name, machines.initials)
        .orderBy(sql`max(${issues.updatedAt}) DESC`)
        .limit(3);

      // Should return machine1 and machine2 (recently fixed), not machine3 (still has open issues) or machine4 (never had major issues)
      expect(recentlyFixedMachines).toHaveLength(2);
      expect(recentlyFixedMachines[0].name).toBe("Recently Fixed 1"); // Most recent fix
      expect(recentlyFixedMachines[1].name).toBe("Recently Fixed 2");
    });

    it("should return empty array when no machines have been recently fixed", async () => {
      const db = await getTestDb();

      // Create machine with open issue
      const [machine] = await db
        .insert(machines)
        .values(createTestMachine({ initials: "BR" }))
        .returning();

      await db.insert(issues).values(
        createTestIssue(machine.initials, {
          issueNumber: 1,
          severity: "major",
          status: "new",
        })
      );

      // Query should return nothing
      const recentlyFixedMachines = await db
        .select({
          id: machines.id,
          name: machines.name,
          initials: machines.initials,
          fixedAt: sql<Date | null>`max(${issues.updatedAt})`.as("fixed_at"),
        })
        .from(machines)
        .innerJoin(issues, eq(issues.machineInitials, machines.initials))
        .where(
          and(
            inArray(issues.severity, ["major", "unplayable"]),
            inArray(issues.status, [...CLOSED_STATUSES]),
            not(
              exists(
                db
                  .select({ one: sql`1` })
                  .from(issues)
                  .where(
                    and(
                      eq(issues.machineInitials, machines.initials),
                      inArray(issues.severity, ["major", "unplayable"]),
                      notInArray(issues.status, [...CLOSED_STATUSES])
                    )
                  )
              )
            )
          )
        )
        .groupBy(machines.id, machines.name, machines.initials)
        .orderBy(sql`max(${issues.updatedAt}) DESC`)
        .limit(3);

      expect(recentlyFixedMachines).toHaveLength(0);
    });
  });

  describe("Dashboard Stats Calculation", () => {
    it("should correctly calculate total open issues", async () => {
      const db = await getTestDb();

      // Create machine
      const testMachine = createTestMachine({ initials: "DS" });
      const [machine] = await db
        .insert(machines)
        .values(testMachine)
        .returning();

      // Create 3 open issues, 2 fixed
      await db.insert(issues).values([
        createTestIssue(machine.initials, { issueNumber: 1, status: "new" }),
        createTestIssue(machine.initials, {
          issueNumber: 2,
          status: "in_progress",
        }),
        createTestIssue(machine.initials, { issueNumber: 3, status: "new" }),
        createTestIssue(machine.initials, {
          issueNumber: 4,
          status: "fixed",
        }),
        createTestIssue(machine.initials, {
          issueNumber: 5,
          status: "fixed",
        }),
      ]);

      // Query total open issues (dashboard stat pattern)
      const totalOpenIssuesResult = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(issues)
        .where(ne(issues.status, "fixed"));

      const totalOpenIssues = totalOpenIssuesResult[0]?.count ?? 0;

      expect(totalOpenIssues).toBe(3);
    });

    it("should correctly calculate machines needing service", async () => {
      const db = await getTestDb();

      // Create 5 machines
      const [machine1, machine2, machine3, _machine4, machine5] = await db
        .insert(machines)
        .values([
          createTestMachine({ name: "Machine 1", initials: "M1" }),
          createTestMachine({ name: "Machine 2", initials: "M2" }),
          createTestMachine({ name: "Machine 3", initials: "M3" }),
          createTestMachine({ name: "Machine 4", initials: "M4" }),
          createTestMachine({ name: "Machine 5", initials: "M5" }),
        ])
        .returning();

      // Machine 1: open major issue (needs service)
      await db.insert(issues).values(
        createTestIssue(machine1.initials, {
          issueNumber: 1,
          status: "new",
          severity: "major",
        })
      );

      // Machine 2: open unplayable issue (needs service)
      await db.insert(issues).values(
        createTestIssue(machine2.initials, {
          issueNumber: 1,
          status: "in_progress",
          severity: "unplayable",
        })
      );

      // Machine 3: only fixed issues (operational)
      await db.insert(issues).values(
        createTestIssue(machine3.initials, {
          issueNumber: 1,
          status: "fixed",
        })
      );

      // Machine 4: no issues (operational)

      // Machine 5: only minor/cosmetic open issues (operational)
      await db.insert(issues).values([
        createTestIssue(machine5.initials, {
          issueNumber: 1,
          status: "new",
          severity: "minor",
        }),
        createTestIssue(machine5.initials, {
          issueNumber: 2,
          status: "new",
          severity: "cosmetic",
        }),
      ]);

      // Query all machines with issues (dashboard query pattern)
      const allMachines = await db.query.machines.findMany({
        with: {
          issues: {
            columns: {
              status: true,
              severity: true,
            },
          },
        },
      });

      // Calculate machines needing service
      const machinesNeedingService = allMachines.filter((machine) => {
        const status = deriveMachineStatus(machine.issues);
        return status !== "operational";
      }).length;

      expect(machinesNeedingService).toBe(2); // machine1 and machine2
    });

    it("should correctly count issues assigned to user", async () => {
      const db = await getTestDb();

      // Create user
      const testUser = createTestUser();
      const [user] = await db.insert(userProfiles).values(testUser).returning();

      // Create machine
      const testMachine = createTestMachine({ initials: "AI" });
      const [machine] = await db
        .insert(machines)
        .values(testMachine)
        .returning();

      // Create 2 open assigned issues, 1 fixed assigned issue
      await db.insert(issues).values([
        createTestIssue(machine.initials, {
          issueNumber: 1,
          assignedTo: user.id,
          status: "new",
        }),
        createTestIssue(machine.initials, {
          issueNumber: 2,
          assignedTo: user.id,
          status: "in_progress",
        }),
        createTestIssue(machine.initials, {
          issueNumber: 3,
          assignedTo: user.id,
          status: "fixed",
        }),
      ]);

      // Query assigned issues count (dashboard pattern)
      const assignedIssues = await db.query.issues.findMany({
        where: and(eq(issues.assignedTo, user.id), ne(issues.status, "fixed")),
      });

      const myIssuesCount = assignedIssues.length;

      expect(myIssuesCount).toBe(2); // Only open issues
    });
  });
});

/**
 * The dashboard's own loader, run against PGlite: Removed machines and the
 * issues on them drop out of every list and count (PP-s363).
 */
describe("loadDashboardData: Removed machines", () => {
  setupTestDb();

  it("leaves Removed machines and their issues out of every list and count", async () => {
    const db = await getTestDb();
    const [me] = await db
      .insert(userProfiles)
      .values(createTestUser({ firstName: "Dee", lastName: "Shboard" }))
      .returning();
    if (!me) throw new Error("seed failed");

    const older = new Date("2026-01-01T00:00:00Z");
    const newer = new Date("2026-02-01T00:00:00Z");
    await db.insert(machines).values([
      createTestMachine({ initials: "LV", name: "Live", createdAt: older }),
      createTestMachine({
        initials: "RM",
        name: "Removed",
        presenceStatus: "removed",
        createdAt: newer,
      }),
    ]);
    await db.insert(issues).values(
      ["LV", "RM"].flatMap((initials) => [
        // Open minor issue assigned to me.
        createTestIssue(initials, {
          issueNumber: 1,
          title: `${initials} open`,
          severity: "minor",
          status: "new",
          assignedTo: me.id,
        }),
        // A closed unplayable issue and nothing major open: "recently fixed".
        createTestIssue(initials, {
          issueNumber: 2,
          title: `${initials} fixed`,
          severity: "unplayable",
          status: "fixed",
        }),
      ])
    );

    const data = await loadDashboardData(asDbOrTx(db), me.id);

    expect(data.newestMachines.map((m) => m.initials)).toEqual(["LV"]);
    expect(data.recentlyFixedMachines.map((m) => m.initials)).toEqual(["LV"]);
    expect(data.recentIssues.map((i) => i.machineInitials).sort()).toEqual([
      "LV",
      "LV",
    ]);
    expect(data.assignedIssues.map((i) => i.machineInitials)).toEqual(["LV"]);
    expect(data.myIssuesCount).toBe(1);
    expect(data.totalOpenIssues).toBe(1);
    expect(data.machinesNeedingService).toBe(0);
  });

  it("counts machines needing service without Removed ones", async () => {
    const db = await getTestDb();
    await db.insert(machines).values([
      createTestMachine({ initials: "LV", name: "Live" }),
      createTestMachine({
        initials: "RM",
        name: "Removed",
        presenceStatus: "removed",
      }),
    ]);
    await db
      .insert(issues)
      .values([
        createTestIssue("LV", { issueNumber: 1, severity: "major" }),
        createTestIssue("RM", { issueNumber: 1, severity: "unplayable" }),
      ]);

    const data = await loadDashboardData(asDbOrTx(db));

    expect(data.machinesNeedingService).toBe(1);
    expect(data.totalOpenIssues).toBe(1);
  });
});

describe("loadDashboardData: sections, limits, and anonymous mode", () => {
  setupTestDb();

  it("returns uncapped myIssuesCount while capping assignedIssues and recentIssues at 10", async () => {
    const db = await getTestDb();
    const [me, other] = await db
      .insert(userProfiles)
      .values([
        createTestUser({ firstName: "Dash", lastName: "Member" }),
        createTestUser({ firstName: "Other", lastName: "User" }),
      ])
      .returning();
    if (!me || !other) throw new Error("user seed failed");

    await db.insert(machines).values(createTestMachine({ initials: "DS" }));

    const base = new Date("2026-03-01T00:00:00Z").getTime();
    const assignedOpen = Array.from({ length: 12 }, (_, idx) =>
      createTestIssue("DS", {
        issueNumber: idx + 1,
        title: `Assigned ${String(idx + 1)}`,
        assignedTo: me.id,
        reportedBy: other.id,
        status: idx % 2 === 0 ? "new" : "in_progress",
        severity: "minor",
        createdAt: new Date(base + idx * 1000),
      })
    );
    const assignedClosed = createTestIssue("DS", {
      issueNumber: 13,
      title: "Assigned Closed",
      assignedTo: me.id,
      status: "fixed",
      severity: "minor",
      createdAt: new Date(base + 13_000),
    });
    const otherOpen = createTestIssue("DS", {
      issueNumber: 14,
      title: "Other Open",
      assignedTo: other.id,
      status: "confirmed",
      severity: "major",
      createdAt: new Date(base + 14_000),
    });
    await db
      .insert(issues)
      .values([...assignedOpen, assignedClosed, otherOpen]);

    const data = await loadDashboardData(asDbOrTx(db), me.id);

    expect(data.myIssuesCount).toBe(12);
    expect(data.assignedIssues).toHaveLength(10);
    expect(data.assignedIssues[0]?.title).toBe("Assigned 12");
    expect(data.assignedIssues[9]?.title).toBe("Assigned 3");
    expect(data.recentIssues).toHaveLength(10);
    expect(data.recentIssues[0]?.title).toBe("Other Open");
    expect(data.totalOpenIssues).toBe(13);
    expect(data.machinesNeedingService).toBe(1);
  });

  it("caps newestMachines and recentlyFixedMachines at 3 and excludes machines with open major issues", async () => {
    const db = await getTestDb();
    const base = new Date("2026-04-01T00:00:00Z").getTime();
    await db.insert(machines).values([
      createTestMachine({
        initials: "M1",
        name: "Machine 1",
        createdAt: new Date(base + 1000),
      }),
      createTestMachine({
        initials: "M2",
        name: "Machine 2",
        createdAt: new Date(base + 2000),
      }),
      createTestMachine({
        initials: "M3",
        name: "Machine 3",
        createdAt: new Date(base + 3000),
      }),
      createTestMachine({
        initials: "M4",
        name: "Machine 4",
        createdAt: new Date(base + 4000),
      }),
      createTestMachine({
        initials: "SB",
        name: "Still Broken",
        createdAt: new Date(base + 500),
      }),
    ]);

    await db.insert(issues).values([
      createTestIssue("M1", {
        issueNumber: 1,
        severity: "major",
        status: "fixed",
        updatedAt: new Date(base + 10_000),
      }),
      createTestIssue("M2", {
        issueNumber: 1,
        severity: "unplayable",
        status: "wont_fix",
        updatedAt: new Date(base + 20_000),
      }),
      createTestIssue("M3", {
        issueNumber: 1,
        severity: "major",
        status: "fixed",
        updatedAt: new Date(base + 30_000),
      }),
      createTestIssue("M4", {
        issueNumber: 1,
        severity: "major",
        status: "fixed",
        updatedAt: new Date(base + 40_000),
      }),
      // SB had a closed major issue more recently, plus an open unplayable issue.
      createTestIssue("SB", {
        issueNumber: 1,
        severity: "major",
        status: "fixed",
        updatedAt: new Date(base + 50_000),
      }),
      createTestIssue("SB", {
        issueNumber: 2,
        severity: "unplayable",
        status: "new",
        updatedAt: new Date(base + 60_000),
      }),
    ]);

    const data = await loadDashboardData(asDbOrTx(db));

    expect(data.assignedIssues).toEqual([]);
    expect(data.myIssuesCount).toBe(0);
    expect(data.newestMachines.map((m) => m.initials)).toEqual([
      "M4",
      "M3",
      "M2",
    ]);
    expect(data.recentlyFixedMachines.map((m) => m.initials)).toEqual([
      "M4",
      "M3",
      "M2",
    ]);
    expect(data.machinesNeedingService).toBe(1);
    expect(data.totalOpenIssues).toBe(1);
  });
});

/**
 * PP-90to2.7: the three stat counts come from one `count(...) filter` query.
 * The reference below is the three separate queries it replaced, run against
 * the same rows, so the merge cannot drift from the old numbers.
 */
describe("loadDashboardData: merged stat counts", () => {
  setupTestDb();

  it("returns the same three numbers as the separate count queries", async () => {
    const db = await getTestDb();
    const [me, other] = await db
      .insert(userProfiles)
      .values([
        createTestUser({ firstName: "Count", lastName: "Me" }),
        createTestUser({ firstName: "Count", lastName: "Other" }),
      ])
      .returning();
    if (!me || !other) throw new Error("user seed failed");

    await db
      .insert(machines)
      .values([
        createTestMachine({ initials: "AA" }),
        createTestMachine({ initials: "BB" }),
        createTestMachine({ initials: "CC" }),
        createTestMachine({ initials: "RM", presenceStatus: "removed" }),
      ]);
    await db.insert(issues).values([
      // AA: two open major/unplayable issues (one machine, counted once).
      createTestIssue("AA", {
        issueNumber: 1,
        severity: "major",
        status: "new",
        assignedTo: me.id,
      }),
      createTestIssue("AA", {
        issueNumber: 2,
        severity: "unplayable",
        status: "in_progress",
      }),
      // AA: closed major, assigned to me: in no count.
      createTestIssue("AA", {
        issueNumber: 3,
        severity: "major",
        status: "fixed",
        assignedTo: me.id,
      }),
      // BB: open minor, mine and someone else's.
      createTestIssue("BB", {
        issueNumber: 1,
        severity: "minor",
        status: "confirmed",
        assignedTo: me.id,
      }),
      createTestIssue("BB", {
        issueNumber: 2,
        severity: "minor",
        status: "new",
        assignedTo: other.id,
      }),
      // CC: open major, unassigned.
      createTestIssue("CC", {
        issueNumber: 1,
        severity: "major",
        status: "need_parts",
      }),
      // RM (Removed): open major assigned to me: in no count.
      createTestIssue("RM", {
        issueNumber: 1,
        severity: "major",
        status: "new",
        assignedTo: me.id,
      }),
    ]);

    const openOnLiveMachines = and(
      notInArray(issues.status, [...CLOSED_STATUSES]),
      issueMachineNotRemoved()
    );
    const [[totalRef], [serviceRef], [mineRef]] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(issues)
        .where(openOnLiveMachines),
      db
        .select({
          count: sql<number>`count(distinct ${issues.machineInitials})::int`,
        })
        .from(issues)
        .where(
          and(
            openOnLiveMachines,
            inArray(issues.severity, ["major", "unplayable"])
          )
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(issues)
        .where(and(openOnLiveMachines, eq(issues.assignedTo, me.id))),
    ]);

    // Guard the fixture: the three numbers differ from each other.
    expect([totalRef?.count, serviceRef?.count, mineRef?.count]).toEqual([
      5, 2, 2,
    ]);

    const data = await loadDashboardData(asDbOrTx(db), me.id);

    expect(data.totalOpenIssues).toBe(totalRef?.count);
    expect(data.machinesNeedingService).toBe(serviceRef?.count);
    expect(data.myIssuesCount).toBe(mineRef?.count);

    // Signed out: the same shared counts, and no assigned count.
    const anonymous = await loadDashboardData(asDbOrTx(db));
    expect(anonymous.totalOpenIssues).toBe(totalRef?.count);
    expect(anonymous.machinesNeedingService).toBe(serviceRef?.count);
    expect(anonymous.myIssuesCount).toBe(0);
  });
});
