"use server";

import { redirect } from "next/navigation";
import {
  isAuthRetryableFetchError,
  type AuthError,
} from "@supabase/supabase-js";
import { createClient } from "~/lib/supabase/server";
import { type Result, ok, err } from "~/lib/result";
import {
  loginSchema,
  signupSchema,
  choosePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "./schemas";
import { log } from "~/lib/logger";
import { rethrowIfRedirect } from "~/lib/actions/redirect";
import { maskEmail } from "~/lib/logging/mask";
import {
  serverActionError,
  reportError,
} from "~/lib/observability/report-error";
import {
  checkLoginIpLimit,
  checkLoginAccountLimit,
  checkSignupLimit,
  checkForgotPasswordLimit,
  getClientIp,
  formatResetTime,
} from "~/lib/rate-limit";
import { getSafeRedirect, requireSiteUrl } from "~/lib/url";
import { usernameToInternalEmail } from "~/lib/auth/internal-accounts";
import { db } from "~/server/db";
import { userProfiles } from "~/server/db/schema";
import { eq } from "drizzle-orm";
import {
  authErrorLogContext,
  getUserMessageForAuthError,
} from "~/lib/auth/errors";

/**
 * Result Types
 */

export type LoginResult = Result<
  { userId: string },
  "VALIDATION" | "AUTH" | "SERVER" | "RATE_LIMIT",
  { submittedEmail: string }
>;

export type SignupResult = Result<void, "VALIDATION" | "SERVER" | "RATE_LIMIT">;

export type ChoosePasswordResult = Result<
  void,
  "VALIDATION" | "WEAK_PASSWORD" | "SAME_PASSWORD" | "SERVER"
>;

export type LogoutResult = Result<void, "SERVER">;

export type ForgotPasswordResult = Result<void, "VALIDATION" | "SERVER">;

export type ResetPasswordResult = Result<
  void,
  "VALIDATION" | "WEAK_PASSWORD" | "SAME_PASSWORD" | "SERVER"
>;

/** The auth callback URL to put in an emailed link, landing on `next`. */
function authCallbackUrl(action: string, next: string): string {
  const url = new URL("/auth/callback", requireSiteUrl(action));
  url.searchParams.set("next", next);
  return url.toString();
}

/** What the person sees when Supabase refuses a new password. */
function passwordUpdateError(
  error: AuthError
): Result<never, "VALIDATION" | "WEAK_PASSWORD" | "SAME_PASSWORD" | "SERVER"> {
  const mapped = getUserMessageForAuthError(error);
  if (
    mapped?.code === "WEAK_PASSWORD" ||
    mapped?.code === "SAME_PASSWORD" ||
    mapped?.code === "SERVER" ||
    mapped?.code === "VALIDATION"
  ) {
    return err(mapped.code, mapped.message);
  }
  return err("SERVER", "Failed to update password");
}

/**
 * Login Action
 *
 * Authenticates user with email and password.
 * Supports "Remember Me" for persistent sessions.
 *
 * @param _prevState - The previous state of the form
 * @param formData - Form data containing email, password, and optional rememberMe
 * @returns LoginResult with user ID or error
 */
export async function loginAction(
  _prevState: LoginResult | undefined,
  formData: FormData
): Promise<LoginResult> {
  // Validate input
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    rememberMe: formData.get("rememberMe") === "on",
  });

  const emailEntry = formData.get("email");
  const submittedEmail = typeof emailEntry === "string" ? emailEntry : "";

  if (!parsed.success) {
    log.warn(
      { errors: parsed.error.issues, action: "login" },
      "Login validation failed"
    );

    return err("VALIDATION", "Invalid input", { submittedEmail });
  }

  const { email, password } = parsed.data;
  // If input has no @, treat it as a username and convert to internal email
  const authEmail = email.includes("@")
    ? email
    : usernameToInternalEmail(email);
  // Note: rememberMe is validated but not used currently
  // SSR sessions persist via cookies regardless of this setting

  try {
    // Rate limiting: Check IP-based limit first
    const ip = await getClientIp();
    const ipLimit = await checkLoginIpLimit(ip);

    if (!ipLimit.success) {
      log.warn(
        { ip, action: "login", resetIn: formatResetTime(ipLimit.reset) },
        "Login IP rate limit exceeded"
      );
      return err(
        "RATE_LIMIT",
        `Too many login attempts. Please try again in ${formatResetTime(ipLimit.reset)}.`,
        { submittedEmail }
      );
    }

    // Rate limiting: Check account-based limit
    const accountLimit = await checkLoginAccountLimit(authEmail);

    if (!accountLimit.success) {
      log.warn(
        {
          email: maskEmail(email),
          action: "login",
          resetIn: formatResetTime(accountLimit.reset),
        },
        "Login account rate limit exceeded"
      );
      return err(
        "RATE_LIMIT",
        `Too many login attempts for this account. Please try again in ${formatResetTime(accountLimit.reset)}.`,
        { submittedEmail }
      );
    }

    const supabase = await createClient();

    // Sign in with Supabase Auth
    // Note: Remember Me is for UX only - SSR sessions persist via cookies
    // The rememberMe value could be used to adjust cookie expiry if needed
    const { data, error } = await supabase.auth.signInWithPassword({
      email: authEmail,
      password,
    });

    // Defensive check - Supabase types guarantee user exists if no error,
    // but we check both for safety
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Supabase types guarantee user exists if no error, but defensive check remains
    if (error || !data.user) {
      if (error) {
        log.warn(
          authErrorLogContext(error, "login"),
          "Login authentication failed"
        );

        const mapped = getUserMessageForAuthError(error);
        if (mapped?.code === "RATE_LIMIT") {
          return err("RATE_LIMIT", mapped.message, {
            submittedEmail,
          });
        }

        if (isAuthRetryableFetchError(error)) {
          return err(
            "SERVER",
            "Something went wrong. Please try again later.",
            { submittedEmail }
          );
        }

        if (error.status !== undefined && error.status >= 500) {
          return err(
            "SERVER",
            "Something went wrong. Please try again later.",
            { submittedEmail }
          );
        }
      } else {
        log.warn(
          { action: "login" },
          "Login failed: no user returned without error"
        );
      }

      return err("AUTH", "Invalid email or password", {
        submittedEmail,
      });
    }

    log.info(
      { userId: data.user.id, action: "login" },
      "User logged in successfully"
    );

    // Get redirect destination from form data and ensure it's safe
    const nextParam = formData.get("next");
    const next = getSafeRedirect(
      typeof nextParam === "string" ? nextParam : undefined
    );

    redirect(next);
  } catch (error) {
    rethrowIfRedirect(error);

    reportError(error, { action: "login" });
    return err("SERVER", "An unexpected error occurred", {
      submittedEmail,
    });
  }
}

/**
 * Signup Action
 *
 * Emails the address a link that activates the account. The person chooses a
 * password after opening it (`choosePasswordAction`); the profile comes from a
 * database trigger (drizzle/0118).
 *
 * @param _prevState - The previous state of the form
 * @param formData - Form data containing name, email, and terms acceptance
 * @returns SignupResult; success means the link was sent
 */
export async function signupAction(
  _prevState: SignupResult | undefined,
  formData: FormData
): Promise<SignupResult> {
  // Validate input
  const parsed = signupSchema.safeParse({
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    email: formData.get("email"),
    termsAccepted: formData.get("termsAccepted") === "on",
  });

  if (!parsed.success) {
    log.warn(
      { errors: parsed.error.issues, action: "signup" },
      "Signup validation failed"
    );

    // If the error is specifically about terms, return a more specific message
    const termsError = parsed.error.issues.find(
      (issue) => issue.path[0] === "termsAccepted"
    );
    if (termsError) {
      return err("VALIDATION", termsError.message);
    }

    return err("VALIDATION", "Invalid input");
  }

  const { firstName, lastName, email } = parsed.data;

  try {
    // Rate limiting: Check IP-based limit
    const ip = await getClientIp();
    const ipLimit = await checkSignupLimit(ip);

    if (!ipLimit.success) {
      log.warn(
        { ip, action: "signup", resetIn: formatResetTime(ipLimit.reset) },
        "Signup rate limit exceeded"
      );
      return err(
        "RATE_LIMIT",
        `Too many signup attempts. Please try again in ${formatResetTime(ipLimit.reset)}.`
      );
    }

    const supabase = await createClient();

    // An address that already has an account gets a sign-in link instead, and
    // the page says the same thing either way.
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: authCallbackUrl("signup", "/choose-password"),
        data: {
          first_name: firstName,
          last_name: lastName,
        },
      },
    });

    if (error) {
      log.warn(
        authErrorLogContext(error, "signup"),
        "Signup failed: Supabase error"
      );

      const mapped = getUserMessageForAuthError(error);
      if (
        mapped?.code === "RATE_LIMIT" ||
        mapped?.code === "SERVER" ||
        mapped?.code === "VALIDATION"
      ) {
        return err(mapped.code, mapped.message);
      }

      return err("SERVER", "An unexpected error occurred during signup");
    }

    log.info({ action: "signup" }, "Signup link sent");
    return ok(undefined);
  } catch (error) {
    rethrowIfRedirect(error);

    return serverActionError(error, "SERVER", "An unexpected error occurred", {
      action: "signup",
    });
  }
}

/**
 * Choose Password Action
 *
 * The last step of signup: the person arrives signed in from the emailed link,
 * checks their name, and chooses a password.
 *
 * @param _prevState - The previous state of the form
 * @param formData - Form data containing name, password and confirmation
 * @returns ChoosePasswordResult, or redirects to the dashboard
 */
export async function choosePasswordAction(
  _prevState: ChoosePasswordResult | undefined,
  formData: FormData
): Promise<ChoosePasswordResult> {
  const parsed = choosePasswordSchema.safeParse({
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });

  if (!parsed.success) {
    log.warn(
      { errors: parsed.error.issues, action: "choose-password" },
      "Choose password validation failed"
    );

    return err("VALIDATION", "Invalid input");
  }

  const { firstName, lastName, password } = parsed.data;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      log.warn({ action: "choose-password" }, "User not authenticated");
      return err("SERVER", "Not authenticated");
    }

    // Before the password, so a failure here leaves the step repeatable: the
    // same password again would be refused as unchanged.
    await db
      .update(userProfiles)
      .set({ firstName, lastName, termsAcceptedAt: new Date() })
      .where(eq(userProfiles.id, user.id));

    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      log.warn(
        authErrorLogContext(error, "choose-password"),
        "Choosing a password failed"
      );
      return passwordUpdateError(error);
    }

    log.info(
      { userId: user.id, action: "choose-password" },
      "Password chosen; signup complete"
    );
    redirect("/dashboard");
  } catch (error) {
    rethrowIfRedirect(error);

    return serverActionError(error, "SERVER", "An unexpected error occurred", {
      action: "choose-password",
    });
  }
}

/**
 * Logout Action
 *
 * Signs out the current device's session only (local scope). Other devices
 * remain signed in until they sign out themselves or their JWT expires
 * naturally. Account deletion (deleteAccountAction) does a global revocation
 * separately so a deleted account can't outlive its row.
 */
export async function logoutAction(): Promise<void> {
  try {
    const supabase = await createClient();

    // Get user before signing out for logging
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const { error } = await supabase.auth.signOut({ scope: "local" });

    if (error) {
      // supabase-js filters the expected no-session/expired-JWT responses, so
      // an error here is unexpected.
      reportError(error, { action: "logout", userId: user?.id });

      return; // Early exit without redirect
    }

    log.info(
      { userId: user?.id, action: "logout" },
      "User logged out successfully"
    );
  } catch (cause) {
    reportError(cause, { action: "logout" });
  }

  // Redirect after a successful logout or a thrown failure. A returned signOut
  // error exits early above without redirecting.
  redirect("/dashboard");
}

/**
 * Forgot Password Action
 *
 * Sends a password reset email to the user.
 * The email contains a link to reset the password.
 *
 * @param formData - Form data containing email
 * @returns ForgotPasswordResult
 */
export async function forgotPasswordAction(
  _prevState: ForgotPasswordResult | undefined,
  formData: FormData
): Promise<ForgotPasswordResult> {
  // Validate input
  const parsed = forgotPasswordSchema.safeParse({
    email: formData.get("email"),
  });

  if (!parsed.success) {
    log.warn(
      { errors: parsed.error.issues, action: "forgot-password" },
      "Forgot password validation failed"
    );

    return err("VALIDATION", "Invalid input");
  }

  const { email } = parsed.data;

  try {
    // Rate limiting: Check email-based limit
    // Note: We check rate limit AFTER validation but BEFORE sending email
    // We still return success to prevent email enumeration
    const emailLimit = await checkForgotPasswordLimit(email);

    if (!emailLimit.success) {
      log.warn(
        {
          email: maskEmail(email),
          action: "forgot-password",
          resetIn: formatResetTime(emailLimit.reset),
        },
        "Forgot password rate limit exceeded"
      );
      // Return success to prevent email enumeration
      // The rate limit is enforced but not revealed to the user
      return ok(undefined);
    }

    const supabase = await createClient();

    const redirectTo = authCallbackUrl("forgot-password", "/reset-password");

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo,
    });

    if (error) {
      log.warn(
        authErrorLogContext(error, "forgot-password"),
        "Password reset email failed"
      );

      return ok(undefined);
    }

    log.info(
      { action: "forgot-password" },
      "Password reset email sent successfully"
    );

    // Always show success message even if email doesn't exist
    // This prevents email enumeration attacks
    return ok(undefined);
  } catch (error) {
    return serverActionError(error, "SERVER", "An unexpected error occurred", {
      action: "forgot-password",
    });
  }
}

/**
 * Reset Password Action
 *
 * Updates the user's password after they click the reset link.
 * User must be authenticated via the reset link token.
 *
 * @param _prevState - The previous state of the form
 * @param formData - Form data containing new password and confirmation
 * @returns ResetPasswordResult
 */
export async function resetPasswordAction(
  _prevState: ResetPasswordResult | undefined,
  formData: FormData
): Promise<ResetPasswordResult> {
  // Validate input
  const parsed = resetPasswordSchema.safeParse({
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });

  if (!parsed.success) {
    log.warn(
      { errors: parsed.error.issues, action: "reset-password" },
      "Reset password validation failed"
    );

    return err("VALIDATION", "Invalid input");
  }

  const { password } = parsed.data;

  try {
    const supabase = await createClient();

    // Verify user is authenticated (should be authenticated via reset link)
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      log.warn({ action: "reset-password" }, "User not authenticated");

      return err("SERVER", "Not authenticated");
    }

    // Update password
    const { error } = await supabase.auth.updateUser({
      password,
    });

    if (error) {
      log.warn(
        authErrorLogContext(error, "reset-password"),
        "Password update failed"
      );

      return passwordUpdateError(error);
    }

    log.info(
      { userId: user.id, action: "reset-password" },
      "Password updated successfully"
    );
    // Best-effort: GoTrue already revoked the user's other sessions when the
    // password changed, so this only ends the current one, and a failure must
    // not turn into an "unexpected error" response. supabase-js filters the
    // expected no-session responses, so a returned error is unexpected.
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
    } catch (signOutError) {
      reportError(signOutError, {
        action: "reset-password.signOut",
        bestEffort: true,
        userId: user.id,
      });
    }
    redirect("/login");
  } catch (error) {
    rethrowIfRedirect(error);

    return serverActionError(error, "SERVER", "An unexpected error occurred", {
      action: "reset-password",
    });
  }
}
