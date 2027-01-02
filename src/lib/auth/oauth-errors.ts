/**
 * What `?oauth_error=<code>` says on the login and Authentication & Accounts
 * pages. The URL carries only a code, so a crafted link cannot put its own
 * words on the page.
 */
const OAUTH_ERROR_MESSAGES = {
  ALREADY_LINKED: "That account is connected to a different PinPoint account.",
  CANCELED: "Canceled before it finished.",
  EMAIL_UNVERIFIED:
    "Verify your email address with Google or Discord, then try again.",
  NOT_AUTHENTICATED: "Sign in to manage connected accounts.",
  NOT_LINKED: "That account is already disconnected.",
  ONLY_IDENTITY:
    "Add a password or another provider before disconnecting this one.",
  PROVIDER_UNAVAILABLE: "That way to sign in is unavailable.",
  SERVER: "Something went wrong. Please try again.",
} as const;

export type OAuthErrorCode = keyof typeof OAUTH_ERROR_MESSAGES;

function isOAuthErrorCode(code: string): code is OAuthErrorCode {
  return Object.hasOwn(OAUTH_ERROR_MESSAGES, code);
}

/** Null when there is no error to show. */
export function oauthErrorMessage(
  code: string | string[] | undefined
): string | null {
  if (typeof code !== "string") return null;
  return OAUTH_ERROR_MESSAGES[isOAuthErrorCode(code) ? code : "SERVER"];
}

/**
 * Reads the error Supabase adds to the callback URL when Google or Discord
 * sign-in fails. Null when the callback carries none, or when it came from an
 * expired email link, which has its own page.
 */
export function oauthErrorFromCallback(
  params: URLSearchParams
): OAuthErrorCode | null {
  const error = params.get("error");
  const errorCode = params.get("error_code");
  if (error === null || errorCode === "otp_expired") return null;

  switch (errorCode) {
    case "identity_already_exists":
      return "ALREADY_LINKED";
    case "provider_email_needs_verification":
    case "email_exists":
      return "EMAIL_UNVERIFIED";
    case null:
      // The provider's own refusal, passed through without a Supabase code.
      return error === "access_denied" ? "CANCELED" : "SERVER";
    default:
      return "SERVER";
  }
}
