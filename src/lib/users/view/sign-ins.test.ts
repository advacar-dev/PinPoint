import { beforeEach, describe, expect, it, vi } from "vitest";

const { listUsers } = vi.hoisted(() => ({ listUsers: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("~/lib/supabase/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { listUsers } } }),
}));
vi.mock("~/lib/logger", () => ({ log: { error: vi.fn() } }));

import { loadLastSignIns } from "./sign-ins";

function page(users: { id: string; last_sign_in_at?: string }[]) {
  return { data: { users }, error: null };
}

/** Last sign-in is all or nothing (users-list §3.8). */
describe("loadLastSignIns", () => {
  beforeEach(() => {
    listUsers.mockReset();
  });

  it("reads every page until an empty one", async () => {
    listUsers
      .mockResolvedValueOnce(
        page([
          { id: "a", last_sign_in_at: "2026-12-01T10:00:00Z" },
          { id: "b" },
        ])
      )
      .mockResolvedValueOnce(
        page([{ id: "c", last_sign_in_at: "2026-11-01T10:00:00Z" }])
      )
      .mockResolvedValueOnce(page([]));

    const signIns = await loadLastSignIns();

    expect([...signIns.keys()]).toEqual(["a", "c"]);
  });

  it("returns nothing when a later page fails, never a partial map", async () => {
    listUsers
      .mockResolvedValueOnce(
        page([{ id: "a", last_sign_in_at: "2026-12-01T10:00:00Z" }])
      )
      .mockResolvedValueOnce({ data: { users: [] }, error: new Error("500") });

    expect((await loadLastSignIns()).size).toBe(0);
  });
});
