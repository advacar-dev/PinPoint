import { beforeEach, describe, expect, it, vi } from "vitest";

const { findProfileMock } = vi.hoisted(() => ({ findProfileMock: vi.fn() }));

vi.mock("~/server/db", () => ({
  db: { query: { userProfiles: { findFirst: findProfileMock } } },
}));

import { getUserContext } from "~/lib/auth/context";
import { DbResponseIntegrityError } from "~/server/db/response-integrity";

const USER_ID = "00000000-0000-0000-0000-0000000000a1";
const OTHER_ID = "00000000-0000-0000-0000-0000000000b2";

describe("getUserContext", () => {
  beforeEach(() => {
    findProfileMock.mockReset();
  });

  it("returns the context when the profile row belongs to the user", async () => {
    findProfileMock.mockResolvedValue({ id: USER_ID, role: "member" });

    await expect(getUserContext(USER_ID)).resolves.toEqual({
      id: USER_ID,
      role: "member",
    });
  });

  it("returns null when no profile row comes back", async () => {
    findProfileMock.mockResolvedValue(undefined);

    await expect(getUserContext(USER_ID)).resolves.toBeNull();
  });

  it("fails closed when another user's profile row comes back", async () => {
    findProfileMock.mockResolvedValue({ id: OTHER_ID, role: "admin" });

    await expect(getUserContext(USER_ID)).rejects.toThrow(
      DbResponseIntegrityError
    );
  });
});
