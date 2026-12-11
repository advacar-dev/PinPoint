import { beforeEach, describe, expect, it, vi } from "vitest";

const { findProfileMock } = vi.hoisted(() => ({ findProfileMock: vi.fn() }));

vi.mock("~/server/db", () => ({
  db: { query: { userProfiles: { findFirst: findProfileMock } } },
}));

import { getUserAccessLevel } from "~/lib/permissions/access";
import { DbResponseIntegrityError } from "~/server/db/response-integrity";

const USER_ID = "00000000-0000-0000-0000-0000000000a1";
const OTHER_ID = "00000000-0000-0000-0000-0000000000b2";

describe("getUserAccessLevel", () => {
  beforeEach(() => {
    findProfileMock.mockReset();
  });

  it("returns the role of the user's own profile row", async () => {
    findProfileMock.mockResolvedValue({ id: USER_ID, role: "member" });

    await expect(getUserAccessLevel(USER_ID)).resolves.toBe("member");
  });

  it("is unauthenticated when no profile row comes back", async () => {
    findProfileMock.mockResolvedValue(undefined);

    await expect(getUserAccessLevel(USER_ID)).resolves.toBe("unauthenticated");
  });

  it("fails closed instead of granting another user's role", async () => {
    findProfileMock.mockResolvedValue({ id: OTHER_ID, role: "admin" });

    await expect(getUserAccessLevel(USER_ID)).rejects.toThrow(
      DbResponseIntegrityError
    );
  });
});
