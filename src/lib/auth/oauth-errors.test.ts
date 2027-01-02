import { describe, expect, it } from "vitest";
import { oauthErrorFromCallback, oauthErrorMessage } from "./oauth-errors";

describe("oauthErrorFromCallback", () => {
  it.each([
    ["code=abc", null],
    ["error=access_denied&error_description=denied", "CANCELED"],
    ["error=server_error", "SERVER"],
    [
      "error=invalid_request&error_code=identity_already_exists",
      "ALREADY_LINKED",
    ],
    [
      "error=access_denied&error_code=provider_email_needs_verification",
      "EMAIL_UNVERIFIED",
    ],
    ["error=access_denied&error_code=email_exists", "EMAIL_UNVERIFIED"],
    ["error=access_denied&error_code=user_banned", "SERVER"],
    // An expired email link belongs to the page that offers a new one.
    ["error=access_denied&error_code=otp_expired", null],
  ])("reads %s as %s", (query, expected) => {
    expect(oauthErrorFromCallback(new URLSearchParams(query))).toBe(expected);
  });
});

describe("oauthErrorMessage", () => {
  it("shows nothing without a code", () => {
    expect(oauthErrorMessage(undefined)).toBeNull();
  });

  it.each(["Call 555-0100 to fix your account", "constructor"])(
    "never repeats unknown text from the URL (%s)",
    (code) => {
      expect(oauthErrorMessage(code)).toBe(
        "Something went wrong. Please try again."
      );
    }
  );
});
