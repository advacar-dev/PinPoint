/**
 * Organization account write path (users-list §1, §4.6; PP-t64an): an admin
 * marks or unmarks one account, Active or Invited, and marking moves the mark.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { setOrganizationAccount } from "~/app/(app)/admin/users/actions";
import { invitedUsers, userProfiles } from "~/server/db/schema";
import { createTestUser } from "~/test/helpers/factories";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
}));

const mockGetUser = vi.fn();
vi.mock("~/lib/supabase/server", () => ({
  createClient: () => Promise.resolve({ auth: { getUser: mockGetUser } }),
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Map([["host", "localhost:3000"]])),
}));

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  const db = await getTestDb();
  return { db };
});

async function marks(): Promise<{ active: string[]; invited: string[] }> {
  const db = await getTestDb();
  const active = await db.query.userProfiles.findMany({
    where: eq(userProfiles.isOrganizationAccount, true),
    columns: { id: true },
  });
  const invited = await db.query.invitedUsers.findMany({
    where: eq(invitedUsers.isOrganizationAccount, true),
    columns: { id: true },
  });
  return {
    active: active.map((row) => row.id),
    invited: invited.map((row) => row.id),
  };
}

describe("setOrganizationAccount (users-list §4.6)", () => {
  setupTestDb();

  const adminId = randomUUID();
  const memberId = randomUUID();
  let invitedId: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const db = await getTestDb();
    await db
      .insert(userProfiles)
      .values([
        createTestUser({ id: adminId, firstName: "Ada", role: "admin" }),
        createTestUser({ id: memberId, firstName: "Max", role: "member" }),
      ]);
    const [invited] = await db
      .insert(invitedUsers)
      .values({
        firstName: "APC",
        lastName: "",
        email: `org-${Date.now()}@example.com`,
      })
      .returning({ id: invitedUsers.id });
    if (!invited) throw new Error("invited user not created");
    invitedId = invited.id;
    mockGetUser.mockResolvedValue({
      data: { user: { id: adminId, email: "admin@example.com" } },
    });
  });

  it("marks an Active account, then moves the mark to an Invited one", async () => {
    expect(
      await setOrganizationAccount(memberId, "active", true)
    ).toMatchObject({ ok: true });
    expect(await marks()).toEqual({ active: [memberId], invited: [] });

    expect(
      await setOrganizationAccount(invitedId, "invited", true)
    ).toMatchObject({ ok: true });
    expect(await marks()).toEqual({ active: [], invited: [invitedId] });
  });

  it("unchecking leaves no Organization account", async () => {
    await setOrganizationAccount(invitedId, "invited", true);
    expect(
      await setOrganizationAccount(invitedId, "invited", false)
    ).toMatchObject({ ok: true });
    expect(await marks()).toEqual({ active: [], invited: [] });
  });

  it("an unknown account changes nothing", async () => {
    await setOrganizationAccount(memberId, "active", true);
    expect(
      await setOrganizationAccount(randomUUID(), "invited", true)
    ).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await marks()).toEqual({ active: [memberId], invited: [] });
  });

  it("only admins may change it", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: { id: memberId, email: "max@example.com" } },
    });
    expect(
      await setOrganizationAccount(memberId, "active", true)
    ).toMatchObject({ ok: false });
    expect(await marks()).toEqual({ active: [], invited: [] });
  });
});
