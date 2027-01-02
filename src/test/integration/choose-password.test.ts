import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthWeakPasswordError } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";

import { choosePasswordAction } from "~/app/(auth)/actions";
import { userProfiles } from "~/server/db/schema";
import { seedUser } from "~/test/helpers/seed";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";

const { getUser, updateUser, redirect } = vi.hoisted(() => ({
  getUser: vi.fn(),
  updateUser: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("~/lib/supabase/server", () => ({
  createClient: () => Promise.resolve({ auth: { getUser, updateUser } }),
}));
vi.mock("next/navigation", () => ({ redirect }));
const device = vi.hoisted(() => ({
  passkeyOffer: undefined as string | undefined,
}));
vi.mock("~/lib/cookies/preferences", () => ({
  getPasskeyOfferAnswer: () => Promise.resolve(device.passkeyOffer),
}));

function form(): FormData {
  const data = new FormData();
  data.set("firstName", "Robin");
  data.set("lastName", "Example");
  data.set("password", "Long-enough-pass-7");
  data.set("confirmPassword", "Long-enough-pass-7");
  return data;
}

describe("choosePasswordAction", () => {
  setupTestDb();

  beforeEach(() => {
    vi.clearAllMocks();
    device.passkeyOffer = undefined;
  });

  it("saves the name and terms acceptance, then opens the dashboard", async () => {
    const user = await seedUser({ firstName: "Placeholder" });
    getUser.mockResolvedValue({ data: { user: { id: user.id } } });
    updateUser.mockResolvedValue({ error: null });

    await choosePasswordAction(undefined, form());

    const db = await getTestDb();
    const profile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, user.id),
    });
    expect(profile?.name).toBe("Robin Example");
    expect(profile?.termsAcceptedAt).toBeInstanceOf(Date);
    expect(updateUser).toHaveBeenCalledWith({ password: "Long-enough-pass-7" });
    expect(redirect).toHaveBeenCalledWith("/dashboard");
  });

  it("offers a passkey on a device that can hold one", async () => {
    device.passkeyOffer = "available";
    const user = await seedUser();
    getUser.mockResolvedValue({ data: { user: { id: user.id } } });
    updateUser.mockResolvedValue({ error: null });

    await choosePasswordAction(undefined, form());

    expect(redirect).toHaveBeenCalledWith("/add-passkey?next=%2Fdashboard");
  });

  it("stays on the page when the password is refused", async () => {
    const user = await seedUser();
    getUser.mockResolvedValue({ data: { user: { id: user.id } } });
    updateUser.mockResolvedValue({
      error: new AuthWeakPasswordError("weak", 422, ["pwned"]),
    });

    const result = await choosePasswordAction(undefined, form());

    expect(result).toMatchObject({ ok: false, code: "WEAK_PASSWORD" });
    expect(redirect).not.toHaveBeenCalled();
  });
});
