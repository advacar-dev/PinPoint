import { describe, expect, it } from "vitest";
import type { UserViewRow, UserViewSavedState } from "~/lib/types";
import { USER_VIEW_PRESET } from "./config";
import { filterAndSortUsers, summarizeUsers } from "./filter";

function person(overrides: Partial<UserViewRow> & { id: string }): UserViewRow {
  const firstName = overrides.firstName ?? "Pat";
  const lastName = overrides.lastName ?? "Doe";
  return {
    firstName,
    lastName,
    name: `${firstName} ${lastName}`.trim(),
    email: `${overrides.id}@example.com`,
    role: "member",
    status: "active",
    avatarUrl: null,
    inviteSentAt: null,
    machineCount: 0,
    lastSignInAt: null,
    joinedAt: new Date("2025-01-01T00:00:00Z"),
    ...overrides,
  };
}

const { page: _page, ...PRESET } = USER_VIEW_PRESET;
function view(overrides: Partial<UserViewSavedState>): UserViewSavedState {
  return { ...PRESET, ...overrides };
}
const ids = (rows: UserViewRow[]): string[] => rows.map((row) => row.id);

const ADA = person({
  id: "ada",
  firstName: "Ada",
  lastName: "Lovelace",
  role: "admin",
  machineCount: 3,
  lastSignInAt: new Date("2026-12-01T00:00:00Z"),
});
const BEA = person({
  id: "bea",
  firstName: "Bea",
  lastName: "Adams",
  role: "guest",
  lastSignInAt: new Date("2026-11-01T00:00:00Z"),
});
const CY = person({
  id: "cy",
  firstName: "Cy",
  lastName: "Adams",
  role: "technician",
  machineCount: 1,
});
const DEE = person({
  id: "dee",
  firstName: "Dee",
  lastName: "",
  status: "invited",
  joinedAt: null,
  machineCount: 2,
});
const EVERYONE = [ADA, BEA, CY, DEE];

describe("filterAndSortUsers", () => {
  it("sorts by last name, first name breaking ties, and a one-name person by that name (users-list §6.1, §6.5)", () => {
    expect(ids(filterAndSortUsers(EVERYONE, view({})))).toEqual([
      "bea",
      "cy",
      "dee",
      "ada",
    ]);
    expect(ids(filterAndSortUsers(EVERYONE, view({ dir: "desc" })))).toEqual([
      "ada",
      "dee",
      "cy",
      "bea",
    ]);
  });

  it("searches first and last names only, never emails (users-list §5.1)", () => {
    expect(ids(filterAndSortUsers(EVERYONE, view({ q: "ada lov" })))).toEqual([
      "ada",
    ]);
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ q: "example.com" })))
    ).toEqual([]);
  });

  it("filters by role, status, and machines together (users-list §5.2, §5.3)", () => {
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ machines: ["some"] })))
    ).toEqual(["cy", "dee", "ada"]);
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ machines: ["none"] })))
    ).toEqual(["bea"]);
    expect(
      ids(
        filterAndSortUsers(
          EVERYONE,
          view({ role: ["admin", "member"], status: ["active"] })
        )
      )
    ).toEqual(["ada"]);
  });

  it("orders roles Admin first, ties by name (users-list §6.3)", () => {
    expect(ids(filterAndSortUsers(EVERYONE, view({ sort: "role" })))).toEqual([
      "ada",
      "cy",
      "dee",
      "bea",
    ]);
  });

  it("puts people never seen last in either direction (users-list §6.4)", () => {
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ sort: "lastSeen", dir: "desc" })))
    ).toEqual(["ada", "bea", "cy", "dee"]);
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ sort: "lastSeen", dir: "asc" })))
    ).toEqual(["bea", "ada", "cy", "dee"]);
  });

  it("sorts by machine count, ties by name", () => {
    expect(
      ids(filterAndSortUsers(EVERYONE, view({ sort: "machines", dir: "desc" })))
    ).toEqual(["ada", "dee", "cy", "bea"]);
  });
});

describe("summarizeUsers", () => {
  it("counts every person by role and by status (users-list §7.1)", () => {
    expect(summarizeUsers(EVERYONE)).toEqual({
      byRole: { admin: 1, technician: 1, member: 1, guest: 1 },
      byStatus: { active: 3, invited: 1 },
    });
  });
});
