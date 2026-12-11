/**
 * Integration Test: the header bell's notification read (PP-90to2.4)
 *
 * MainLayout runs this read on every signed-in page, so its shape is the
 * contract: one query (one database round trip) that returns each
 * notification with the link to its issue or machine. Counting queries
 * on the real PGlite instance catches a regression back to the
 * notifications -> issues -> machines chain.
 */

import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  asDbOrTx,
  countDbQueries,
  getTestDb,
  setupTestDb,
} from "~/test/setup/pglite";
import {
  issues,
  machines,
  notifications,
  userProfiles,
} from "~/server/db/schema";
import {
  createTestIssue,
  createTestMachine,
  createTestUser,
} from "~/test/helpers/factories";
import { loadHeaderNotifications } from "~/lib/notifications/queries";

describe("loadHeaderNotifications (PGlite)", () => {
  setupTestDb();

  async function seedUser(): Promise<string> {
    const db = await getTestDb();
    const [user] = await db
      .insert(userProfiles)
      .values(createTestUser())
      .returning();
    return user.id;
  }

  it("reads issue, machine and orphaned notifications in one query", async () => {
    const db = await getTestDb();
    const userId = await seedUser();
    const otherUserId = await seedUser();

    const [machine] = await db
      .insert(machines)
      .values(createTestMachine({ initials: "AB" }))
      .returning();
    const [issue] = await db
      .insert(issues)
      .values(createTestIssue("AB", { issueNumber: 7 }))
      .returning();

    const t = (minutesAgo: number): Date =>
      new Date(Date.now() - minutesAgo * 60_000);
    const [issueNotif, machineNotif, pbmNotif, orphanNotif] = await db
      .insert(notifications)
      .values([
        {
          userId,
          type: "issue_assigned",
          resourceId: issue.id,
          resourceType: "issue",
          createdAt: t(1),
        },
        {
          userId,
          type: "machine_ownership_changed",
          resourceId: machine.id,
          resourceType: "machine",
          createdAt: t(2),
        },
        {
          userId,
          type: "pinballmap_comment",
          resourceId: machine.id,
          resourceType: "machine",
          createdAt: t(3),
        },
        {
          userId,
          type: "issue_assigned",
          resourceId: randomUUID(),
          resourceType: "issue",
          createdAt: t(4),
        },
        // Another user's notification never appears.
        {
          userId: otherUserId,
          type: "issue_assigned",
          resourceId: issue.id,
          resourceType: "issue",
          createdAt: t(0),
        },
      ])
      .returning();

    const { result, queries } = await countDbQueries(() =>
      loadHeaderNotifications(asDbOrTx(db), userId)
    );

    expect(queries).toBe(1);
    expect(result).toEqual([
      {
        id: issueNotif.id,
        type: "issue_assigned",
        createdAt: issueNotif.createdAt,
        link: "/m/AB/i/7",
        machineInitials: "AB",
        issueNumber: 7,
      },
      {
        id: machineNotif.id,
        type: "machine_ownership_changed",
        createdAt: machineNotif.createdAt,
        link: "/m/AB",
        machineInitials: "AB",
        issueNumber: undefined,
      },
      {
        id: pbmNotif.id,
        type: "pinballmap_comment",
        createdAt: pbmNotif.createdAt,
        link: "/m/AB/timeline",
        machineInitials: "AB",
        issueNumber: undefined,
      },
      {
        id: orphanNotif.id,
        type: "issue_assigned",
        createdAt: orphanNotif.createdAt,
        link: "/dashboard",
        machineInitials: undefined,
        issueNumber: undefined,
      },
    ]);
  });

  it("returns the 20 newest, newest first", async () => {
    const db = await getTestDb();
    const userId = await seedUser();
    await db.insert(machines).values(createTestMachine({ initials: "CD" }));
    const [issue] = await db
      .insert(issues)
      .values(createTestIssue("CD", { issueNumber: 1 }))
      .returning();

    await db.insert(notifications).values(
      Array.from({ length: 25 }, (_, i) => ({
        userId,
        type: "issue_assigned" as const,
        resourceId: issue.id,
        resourceType: "issue" as const,
        createdAt: new Date(Date.now() - i * 60_000),
      }))
    );

    const result = await loadHeaderNotifications(asDbOrTx(db), userId);

    expect(result).toHaveLength(20);
    const times = result.map((n) => n.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("returns nothing for a user with no notifications", async () => {
    const db = await getTestDb();
    const userId = await seedUser();

    expect(await loadHeaderNotifications(asDbOrTx(db), userId)).toEqual([]);
  });
});
