import { describe, expect, it, vi } from "vitest";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";
import { seedMachine, seedUser } from "~/test/helpers/seed";
import { invitedUsers } from "~/server/db/schema";
import { loadUserRows, loadUserView } from "~/lib/users/view/queries";

// Last sign-ins come from the Supabase Auth Admin API, which PinPoint does
// not own; it is mocked at that boundary (CORE-TEST-006).
const { signIns } = vi.hoisted(() => ({ signIns: new Map<string, Date>() }));
vi.mock("~/lib/users/view/sign-ins", () => ({
  loadLastSignIns: () => Promise.resolve(signIns),
}));

/** User View's rows over real Postgres (users-list §2.2, §3.6, §3.8). */
describe("loadUserRows", () => {
  setupTestDb();

  it("lists Active and Invited people, counting each one's machines but not Removed ones", async () => {
    const db = await getTestDb();
    const owner = await seedUser({ firstName: "Ada", lastName: "Owner" });
    const idle = await seedUser({ firstName: "Bea", lastName: "Idle" });
    const [invited] = await db
      .insert(invitedUsers)
      .values({
        firstName: "Cy",
        lastName: "Invited",
        email: "cy@example.com",
        role: "guest",
      })
      .returning();
    if (!invited) throw new Error("invited user not inserted");
    await seedMachine({ ownerId: owner.id });
    await seedMachine({ ownerId: owner.id, presenceStatus: "off_the_floor" });
    await seedMachine({ ownerId: owner.id, presenceStatus: "removed" });
    await seedMachine({ invitedOwnerId: invited.id });
    const seen = new Date("2026-12-01T12:00:00Z");
    signIns.set(owner.id, seen);

    const rows = await loadUserRows();
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get(owner.id)).toMatchObject({
      status: "active",
      machineCount: 2,
      lastSignInAt: seen,
    });
    expect(byId.get(idle.id)).toMatchObject({
      status: "active",
      machineCount: 0,
      lastSignInAt: null,
    });
    expect(byId.get(invited.id)).toMatchObject({
      status: "invited",
      role: "guest",
      machineCount: 1,
      joinedAt: null,
      lastSignInAt: null,
    });
  });

  it("shows the last page for a page past the end, and summarizes everyone whatever the filters", async () => {
    await seedUser({ firstName: "Ada", lastName: "Admin", role: "admin" });
    await seedUser({ firstName: "Bea", lastName: "Member", role: "member" });

    const view = await loadUserView({
      searchParams: new URLSearchParams("role=admin&page=9"),
      viewerId: "viewer",
    });

    expect(view.state.page).toBe(1);
    expect(view.totalCount).toBe(1);
    expect(view.rows.map((row) => row.lastName)).toEqual(["Admin"]);
    expect(view.summary.byRole.member).toBeGreaterThanOrEqual(1);
  });
});
