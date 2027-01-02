import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SupabaseModule from "@supabase/supabase-js";

const mocks = vi.hoisted(() => {
  const passkey = {
    startAuthentication: vi.fn(),
    verifyAuthentication: vi.fn(),
    startRegistration: vi.fn(),
    verifyRegistration: vi.fn(),
    list: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  return {
    passkey,
    getUser: vi.fn(),
    getClaims: vi.fn(),
    getSession: vi.fn(),
    setSession: vi.fn(),
    endSession: vi.fn(),
    detached: {
      passkey: { verifyAuthentication: vi.fn() },
      signInWithOtp: vi.fn(),
      verifyOtp: vi.fn(),
      signOut: vi.fn(),
    },
    sendPasskeyChangeEmail: vi.fn(),
    revalidatePath: vi.fn(),
    codeTryLimit: vi.fn(),
    codeSendLimit: vi.fn(),
  };
});

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/server", () => ({
  after: (task: () => Promise<void>) => void task(),
}));
vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<typeof SupabaseModule>()),
  createClient: () => ({ auth: mocks.detached }),
}));
vi.mock("~/lib/supabase/server", () => ({
  createClient: () =>
    Promise.resolve({
      auth: {
        getUser: mocks.getUser,
        getClaims: mocks.getClaims,
        getSession: mocks.getSession,
        setSession: mocks.setSession,
        passkey: mocks.passkey,
        admin: { signOut: mocks.endSession },
      },
    }),
}));
vi.mock("~/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "http://supabase.test", publishableKey: "k" }),
}));
vi.mock("~/lib/permissions/access", () => ({
  getUserAccessLevel: () => Promise.resolve("member"),
}));
vi.mock("~/lib/email/passkey-change", () => ({
  sendPasskeyChangeEmail: mocks.sendPasskeyChangeEmail,
}));
vi.mock("~/lib/rate-limit", () => ({
  checkPasskeyPromptLimit: () => Promise.resolve({ success: true }),
  checkConfirmationCodeTryLimit: mocks.codeTryLimit,
  checkConfirmationCodeSendLimit: mocks.codeSendLimit,
  getClientIp: () => Promise.resolve("1.2.3.4"),
  formatResetTime: () => "5 minutes",
}));
vi.mock("~/lib/observability/report-error", () => ({
  reportError: vi.fn(),
  serverActionError: (_error: unknown, code: string, message: string) => ({
    ok: false,
    code,
    message,
  }),
}));

import { AuthApiError } from "@supabase/supabase-js";
import {
  confirmWithCodeAction,
  confirmWithPasskeyAction,
  passkeySignInAction,
  removePasskeyAction,
  finishAddPasskeyAction,
  sendConfirmationCodeAction,
  startAddPasskeyAction,
} from "./passkey-actions";

const USER = { id: "user-1", email: "someone@example.com" };
const CHALLENGE = "0b6f6d3c-9d57-4b2b-8a53-0d1f2f3a4b5c";
const PASSKEY_ID = "5a0c2f7e-52a1-4f4e-9a51-7f2f0f6c1a11";
const SESSION = { access_token: "new-access", refresh_token: "new-refresh" };

const credential = {
  id: "cred",
  rawId: "cred",
  type: "public-key",
  clientExtensionResults: {},
  response: { clientDataJSON: "", authenticatorData: "", signature: "" },
} as const;

function signedInWith(method: string, secondsAgo: number): void {
  mocks.getClaims.mockResolvedValue({
    data: {
      claims: {
        amr: [{ method, timestamp: Date.now() / 1000 - secondsAgo }],
      },
    },
    error: null,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
  mocks.getUser.mockResolvedValue({ data: { user: USER }, error: null });
  mocks.getSession.mockResolvedValue({
    data: { session: { access_token: "old-access" } },
  });
  mocks.setSession.mockResolvedValue({ error: null });
  mocks.endSession.mockResolvedValue({ error: null });
  mocks.sendPasskeyChangeEmail.mockResolvedValue({ success: true });
  mocks.codeTryLimit.mockResolvedValue({ success: true });
  mocks.codeSendLimit.mockResolvedValue({ success: true });
  mocks.passkey.startRegistration.mockResolvedValue({
    data: { challenge_id: CHALLENGE, options: {} },
    error: null,
  });
});

describe("passkeySignInAction", () => {
  const input = { challengeId: CHALLENGE, credential };

  it.each([
    ["/m/AFM", "/m/AFM"],
    ["https://evil.example", "/dashboard"],
  ])("returns a safe page for next=%s", async (next, redirectTo) => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    mocks.passkey.verifyAuthentication.mockResolvedValue({
      data: { user: USER, session: SESSION },
      error: null,
    });
    await expect(passkeySignInAction({ ...input, next })).resolves.toEqual({
      ok: true,
      value: { redirectTo },
    });
  });

  it("says so when Supabase refuses the passkey", async () => {
    mocks.passkey.verifyAuthentication.mockResolvedValue({
      data: null,
      error: new AuthApiError("no", 400, "webauthn_verification_failed"),
    });
    await expect(passkeySignInAction(input)).resolves.toMatchObject({
      ok: false,
      code: "AUTH",
      message: "That passkey didn't work.",
    });
  });
});

describe("startAddPasskeyAction (accounts spec 5.9)", () => {
  it.each([
    ["passkey", 60],
    ["otp", 9 * 60],
  ])("starts after a %s used %i seconds ago", async (method, secondsAgo) => {
    signedInWith(method, secondsAgo);
    await expect(startAddPasskeyAction()).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ["password", 5],
    ["oauth", 5],
    ["otp", 11 * 60],
    ["passkey", 11 * 60],
  ])(
    "asks first after a %s used %i seconds ago",
    async (method, secondsAgo) => {
      signedInWith(method, secondsAgo);
      await expect(startAddPasskeyAction()).resolves.toMatchObject({
        ok: false,
        code: "CONFIRM_FIRST",
      });
      expect(mocks.passkey.startRegistration).not.toHaveBeenCalled();
    }
  );
});

describe("confirmWithPasskeyAction", () => {
  const input = { challengeId: CHALLENGE, credential };

  it("replaces the session and ends the old one", async () => {
    mocks.detached.passkey.verifyAuthentication.mockResolvedValue({
      data: { user: USER, session: SESSION },
      error: null,
    });
    await expect(confirmWithPasskeyAction(input)).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.setSession).toHaveBeenCalledWith(SESSION);
    expect(mocks.endSession).toHaveBeenCalledWith("old-access", "local");
  });

  it("refuses someone else's passkey and leaves the person signed in as they were", async () => {
    mocks.detached.passkey.verifyAuthentication.mockResolvedValue({
      data: { user: { id: "user-2" }, session: SESSION },
      error: null,
    });
    await expect(confirmWithPasskeyAction(input)).resolves.toMatchObject({
      ok: false,
      message: "That passkey belongs to a different account.",
    });
    expect(mocks.setSession).not.toHaveBeenCalled();
    expect(mocks.detached.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});

describe("confirming with an emailed code", () => {
  it("sends it only to the signed-in person's own address", async () => {
    mocks.detached.signInWithOtp.mockResolvedValue({ error: null });
    await expect(sendConfirmationCodeAction()).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.detached.signInWithOtp).toHaveBeenCalledWith({
      email: USER.email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo:
          "http://localhost:3000/auth/callback?next=%2Fsettings%2Faccounts",
      },
    });
  });

  it("accepts a code typed with a space", async () => {
    mocks.detached.verifyOtp.mockResolvedValue({
      data: { user: USER, session: SESSION },
      error: null,
    });
    await expect(
      confirmWithCodeAction({ code: " 482 913" })
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.detached.verifyOtp).toHaveBeenCalledWith({
      email: USER.email,
      token: "482913",
      type: "email",
    });
    expect(mocks.setSession).toHaveBeenCalledWith(SESSION);
  });

  it("refuses a wrong code without changing the session", async () => {
    mocks.detached.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError("expired", 403, "otp_expired"),
    });
    await expect(
      confirmWithCodeAction({ code: "000000" })
    ).resolves.toMatchObject({
      ok: false,
      message: "That code is wrong or has expired.",
    });
    expect(mocks.setSession).not.toHaveBeenCalled();
  });

  it("stops checking codes and sending them at the limits (spec 4.5)", async () => {
    mocks.codeTryLimit.mockResolvedValue({ success: false, reset: 0 });
    mocks.codeSendLimit.mockResolvedValue({ success: false, reset: 0 });
    await expect(
      confirmWithCodeAction({ code: "482913" })
    ).resolves.toMatchObject({ ok: false, code: "RATE_LIMIT" });
    await expect(sendConfirmationCodeAction()).resolves.toMatchObject({
      ok: false,
      code: "RATE_LIMIT",
    });
    expect(mocks.detached.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.detached.signInWithOtp).not.toHaveBeenCalled();
  });
});

describe("telling the person about a change (accounts spec 5.5)", () => {
  it("emails them when a passkey is added", async () => {
    mocks.passkey.verifyRegistration.mockResolvedValue({
      data: { id: PASSKEY_ID, friendly_name: "iCloud Keychain" },
      error: null,
    });
    await finishAddPasskeyAction({ challengeId: CHALLENGE, credential });
    expect(mocks.sendPasskeyChangeEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: USER.email,
        change: "added",
        passkeyName: "iCloud Keychain",
      })
    );
  });

  it("emails them when one is removed, by the name it had", async () => {
    mocks.passkey.list.mockResolvedValue({
      data: [{ id: PASSKEY_ID, friendly_name: "Old phone" }],
      error: null,
    });
    mocks.passkey.delete.mockResolvedValue({ data: null, error: null });
    await removePasskeyAction({ passkeyId: PASSKEY_ID });
    expect(mocks.sendPasskeyChangeEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "removed", passkeyName: "Old phone" })
    );
  });

  it("sends nothing when the removal is refused", async () => {
    mocks.passkey.list.mockResolvedValue({ data: [], error: null });
    mocks.passkey.delete.mockResolvedValue({
      data: null,
      error: new AuthApiError("gone", 404, "validation_failed"),
    });
    await expect(
      removePasskeyAction({ passkeyId: PASSKEY_ID })
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.sendPasskeyChangeEmail).not.toHaveBeenCalled();
  });
});
