"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { isAuthError, type AuthError, type User } from "@supabase/supabase-js";
import { z } from "zod";

import { ACCOUNTS_HREF } from "~/lib/accounts-href";
import {
  createProtectedAction,
  createPublicAction,
  type ProtectedActionResult,
  type PublicActionResult,
} from "~/lib/actions";
import { authCallbackUrl } from "~/lib/auth/callback-url";
import {
  authErrorLogContext,
  getUserMessageForAuthError,
} from "~/lib/auth/errors";
import {
  isPasskeyCredential,
  PASSKEY_NAME_MAX,
  type PasskeyCreationOptions,
  type PasskeyCredential,
  type PasskeyRequestOptions,
} from "~/lib/auth/passkey-credential";
import {
  createDetachedClient,
  hasRecentConfirmation,
  replaceSession,
} from "~/lib/auth/recent-confirmation";
import { sendPasskeyChangeEmail } from "~/lib/email/passkey-change";
import { log } from "~/lib/logger";
import { reportError } from "~/lib/observability/report-error";
import {
  checkConfirmationCodeSendLimit,
  checkConfirmationCodeTryLimit,
  checkPasskeyPromptLimit,
  formatResetTime,
  getClientIp,
  type RateLimitResult,
} from "~/lib/rate-limit";
import { err, ok, type Result } from "~/lib/result";
import { createClient } from "~/lib/supabase/server";
import { getSafeRedirect, requireSiteUrl } from "~/lib/url";

/**
 * Signing in with a passkey, managing passkeys, and confirming it's you
 * (accounts spec 3.2, 5.1, 5.5, 5.9). Every call to Supabase is made here; the
 * browser only shows the passkey prompt (`~/lib/auth/passkey-browser`).
 */

type PasskeyError = "AUTH" | "RATE_LIMIT" | "SERVER";

const PROMPT_EXPIRED = "That took too long. Try again.";
const PASSKEY_REFUSED = "That passkey didn't work.";

const credentialSchema = z.custom<PasskeyCredential>(isPasskeyCredential, {
  error: PASSKEY_REFUSED,
});

const finishSchema = z.object({
  challengeId: z.uuid(PASSKEY_REFUSED),
  credential: credentialSchema,
});

const passkeyIdSchema = z.uuid("Passkey not found.");

/** What the person sees when Supabase refuses; `fallback` when it's not known. */
function refusal(
  error: AuthError | Error,
  action: string,
  fallback: string
): Result<never, PasskeyError> {
  // Anything else is not an answer from Supabase; the action reports it.
  if (!isAuthError(error)) throw error;
  log.warn(authErrorLogContext(error, action), "Passkey request refused");
  switch (error.code) {
    case "webauthn_challenge_expired":
    case "webauthn_challenge_not_found":
      return err("AUTH", PROMPT_EXPIRED);
    case "webauthn_verification_failed":
      return err("AUTH", PASSKEY_REFUSED);
    case "webauthn_credential_exists":
      return err("AUTH", "This device already has a passkey for your account.");
    case "too_many_passkeys":
      return err("AUTH", "Passkey limit reached. Remove one to add another.");
    default: {
      const mapped = getUserMessageForAuthError(error);
      return mapped?.code === "RATE_LIMIT"
        ? err("RATE_LIMIT", mapped.message)
        : err("SERVER", fallback);
    }
  }
}

function overLimit(
  limit: RateLimitResult,
  what: string
): Result<never, "RATE_LIMIT"> {
  return err(
    "RATE_LIMIT",
    `Too many ${what}. Try again in ${formatResetTime(limit.reset)}.`
  );
}

// ── Using a passkey ─────────────────────────────────────────────────────────

export type StartPasskeyPromptResult = PublicActionResult<
  { challengeId: string; options: PasskeyRequestOptions },
  PasskeyError
>;

const startPasskeyPrompt = createPublicAction({
  actionName: "startPasskeyPromptAction",
  handler: async (): Promise<
    Result<
      { challengeId: string; options: PasskeyRequestOptions },
      PasskeyError
    >
  > => {
    const limit = await checkPasskeyPromptLimit(await getClientIp());
    if (!limit.success) return overLimit(limit, "passkey attempts");

    const supabase = await createClient();
    const { data, error } = await supabase.auth.passkey.startAuthentication();
    if (error) {
      return refusal(error, "passkey.start", "Passkeys are unavailable.");
    }
    return ok({ challengeId: data.challenge_id, options: data.options });
  },
});

/** Start using a passkey, to sign in or to confirm it's you. */
export async function startPasskeyPromptAction(): Promise<StartPasskeyPromptResult> {
  return await startPasskeyPrompt(undefined);
}

export type PasskeySignInResult = PublicActionResult<
  { redirectTo: string },
  PasskeyError
>;

const passkeySignIn = createPublicAction({
  actionName: "passkeySignInAction",
  schema: finishSchema.extend({ next: z.string().optional() }),
  handler: async ({
    challengeId,
    credential,
    next,
  }): Promise<Result<{ redirectTo: string }, PasskeyError>> => {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.passkey.verifyAuthentication({
      challengeId,
      credential,
    });
    if (error) {
      return refusal(error, "passkey.signIn", PASSKEY_REFUSED);
    }
    log.info(
      { userId: data.user?.id, action: "passkey.signIn" },
      "User signed in with a passkey"
    );
    return ok({ redirectTo: getSafeRedirect(next) });
  },
});

export async function passkeySignInAction(input: {
  challengeId: string;
  credential: PasskeyCredential;
  next?: string | undefined;
}): Promise<PasskeySignInResult> {
  return await passkeySignIn(input);
}

// ── Confirming it's you ─────────────────────────────────────────────────────

export type ConfirmResult = ProtectedActionResult<void, PasskeyError>;

const confirmWithPasskey = createProtectedAction({
  actionName: "confirmWithPasskeyAction",
  schema: finishSchema,
  handler: async (
    { challengeId, credential },
    { user }
  ): Promise<Result<void, PasskeyError>> => {
    const detached = createDetachedClient();
    const { data, error } = await detached.auth.passkey.verifyAuthentication({
      challengeId,
      credential,
    });
    if (error) {
      return refusal(error, "passkey.confirm", PASSKEY_REFUSED);
    }
    if (!data.session) return err("AUTH", PASSKEY_REFUSED);
    if (data.user?.id !== user.id) {
      await detached.auth.signOut({ scope: "local" });
      return err("AUTH", "That passkey belongs to a different account.");
    }
    await replaceSession(await createClient(), data.session, user.id);
    return ok(undefined);
  },
});

export async function confirmWithPasskeyAction(input: {
  challengeId: string;
  credential: PasskeyCredential;
}): Promise<ConfirmResult> {
  return await confirmWithPasskey(input);
}

const sendConfirmationCode = createProtectedAction({
  actionName: "sendConfirmationCodeAction",
  handler: async (
    _input: undefined,
    { user }
  ): Promise<Result<void, PasskeyError>> => {
    if (!user.email) return err("SERVER", "The code could not be sent.");

    const limit = await checkConfirmationCodeSendLimit(user.id);
    if (!limit.success) return overLimit(limit, "codes requested");

    const { error } = await createDetachedClient().auth.signInWithOtp({
      email: user.email,
      options: {
        shouldCreateUser: false,
        // The same email carries a link, which lands back on this page.
        emailRedirectTo: authCallbackUrl("confirmation-code", ACCOUNTS_HREF),
      },
    });
    if (error?.code === "over_email_send_rate_limit") {
      return err("RATE_LIMIT", "Wait a minute before asking for a new code.");
    }
    if (error) {
      return refusal(error, "code.send", "The code could not be sent.");
    }
    return ok(undefined);
  },
});

/** Email the signed-in person a code. A new one cancels the last. */
export async function sendConfirmationCodeAction(): Promise<ConfirmResult> {
  return await sendConfirmationCode(undefined);
}

const confirmWithCode = createProtectedAction({
  actionName: "confirmWithCodeAction",
  schema: z.object({
    code: z
      .string()
      .transform((code) => code.replace(/\s/g, ""))
      .pipe(z.string().regex(/^\d{6,10}$/, "Enter the code from the email.")),
  }),
  handler: async ({ code }, { user }): Promise<Result<void, PasskeyError>> => {
    if (!user.email) return err("SERVER", "The code could not be checked.");

    const limit = await checkConfirmationCodeTryLimit(user.id);
    if (!limit.success) return overLimit(limit, "codes entered");

    const { data, error } = await createDetachedClient().auth.verifyOtp({
      email: user.email,
      token: code,
      type: "email",
    });
    if (error?.code === "otp_expired") {
      // Supabase gives a wrong code and an old one the same answer.
      return err("AUTH", "That code is wrong or has expired.");
    }
    if (error) {
      return refusal(error, "code.confirm", "The code could not be checked.");
    }
    if (!data.session) return err("AUTH", "That code is wrong or has expired.");
    await replaceSession(await createClient(), data.session, user.id);
    return ok(undefined);
  },
});

export async function confirmWithCodeAction(input: {
  code: string;
}): Promise<ConfirmResult> {
  return await confirmWithCode(input);
}

// ── Managing passkeys ───────────────────────────────────────────────────────

/** Email the person about the change once the response is sent (spec 5.5). */
function notifyPasskeyChange(
  user: User,
  change: "added" | "removed",
  passkeyName: string
): void {
  const { email } = user;
  if (!email) return;
  const changedAt = new Date();
  after(async () => {
    try {
      const sent = await sendPasskeyChangeEmail({
        to: email,
        change,
        passkeyName,
        changedAt,
        siteUrl: requireSiteUrl("passkey-change-email"),
      });
      if (!sent.success) throw new Error("Passkey change email not sent");
    } catch (error) {
      reportError(error, {
        action: "passkey.changeEmail",
        bestEffort: true,
        userId: user.id,
      });
    }
  });
}

export type StartAddPasskeyResult = ProtectedActionResult<
  { challengeId: string; options: PasskeyCreationOptions },
  PasskeyError | "CONFIRM_FIRST"
>;

const startAddPasskey = createProtectedAction({
  actionName: "startAddPasskeyAction",
  handler: async (): Promise<
    Result<
      { challengeId: string; options: PasskeyCreationOptions },
      PasskeyError | "CONFIRM_FIRST"
    >
  > => {
    const supabase = await createClient();
    // Finishing needs the challenge this starts, so checking here covers both.
    if (!(await hasRecentConfirmation(supabase))) {
      return err("CONFIRM_FIRST", "Confirm it's you first.");
    }
    const { data, error } = await supabase.auth.passkey.startRegistration();
    if (error) {
      return refusal(error, "passkey.add", "The passkey could not be added.");
    }
    return ok({ challengeId: data.challenge_id, options: data.options });
  },
});

/** Start adding a passkey; CONFIRM_FIRST asks for a passkey or code (5.9). */
export async function startAddPasskeyAction(): Promise<StartAddPasskeyResult> {
  return await startAddPasskey(undefined);
}

export type PasskeyChangeResult = ProtectedActionResult<void, PasskeyError>;

const finishAddPasskey = createProtectedAction({
  actionName: "finishAddPasskeyAction",
  schema: finishSchema,
  handler: async (
    { challengeId, credential },
    { user }
  ): Promise<Result<void, PasskeyError>> => {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.passkey.verifyRegistration({
      challengeId,
      credential,
    });
    if (error) {
      return refusal(error, "passkey.add", "The passkey could not be added.");
    }
    log.info({ userId: user.id, action: "passkey.add" }, "Passkey added");
    notifyPasskeyChange(user, "added", data.friendly_name ?? "Passkey");
    revalidatePath(ACCOUNTS_HREF);
    return ok(undefined);
  },
});

export async function finishAddPasskeyAction(input: {
  challengeId: string;
  credential: PasskeyCredential;
}): Promise<PasskeyChangeResult> {
  return await finishAddPasskey(input);
}

const renamePasskey = createProtectedAction({
  actionName: "renamePasskeyAction",
  schema: z.object({
    passkeyId: passkeyIdSchema,
    name: z
      .string()
      .trim()
      .min(1, "Enter a name.")
      .max(PASSKEY_NAME_MAX, "That name is too long."),
  }),
  handler: async ({ passkeyId, name }): Promise<Result<void, PasskeyError>> => {
    const supabase = await createClient();
    const { error } = await supabase.auth.passkey.update({
      passkeyId,
      friendlyName: name,
    });
    if (error) {
      return refusal(error, "passkey.rename", "The name could not be saved.");
    }
    revalidatePath(ACCOUNTS_HREF);
    return ok(undefined);
  },
});

export async function renamePasskeyAction(input: {
  passkeyId: string;
  name: string;
}): Promise<PasskeyChangeResult> {
  return await renamePasskey(input);
}

const removePasskey = createProtectedAction({
  actionName: "removePasskeyAction",
  schema: z.object({ passkeyId: passkeyIdSchema }),
  handler: async (
    { passkeyId },
    { user }
  ): Promise<Result<void, PasskeyError>> => {
    const supabase = await createClient();
    // For the email: the name is gone once the passkey is.
    const { data: passkeys } = await supabase.auth.passkey.list();
    const { error } = await supabase.auth.passkey.delete({ passkeyId });
    if (error) {
      return refusal(
        error,
        "passkey.remove",
        "The passkey could not be removed."
      );
    }
    log.info({ userId: user.id, action: "passkey.remove" }, "Passkey removed");
    const removed = passkeys?.find(({ id }) => id === passkeyId);
    notifyPasskeyChange(user, "removed", removed?.friendly_name ?? "Passkey");
    revalidatePath(ACCOUNTS_HREF);
    return ok(undefined);
  },
});

export async function removePasskeyAction(input: {
  passkeyId: string;
}): Promise<PasskeyChangeResult> {
  return await removePasskey(input);
}
