import {
  isPasskeyCredential,
  type PasskeyCreationOptions,
  type PasskeyCredential,
  type PasskeyRequestOptions,
} from "~/lib/auth/passkey-credential";

/**
 * The browser's half of passkeys: showing the prompt. Talking to Supabase stays
 * on the server, in `src/app/(auth)/passkey-actions.ts`.
 */

export type PasskeyPromptFailure = "cancelled" | "exists" | "failed";

export type PasskeyPromptResult =
  | { ok: true; credential: PasskeyCredential }
  | { ok: false; reason: PasskeyPromptFailure };

/** Whether this browser can use passkeys at all (accounts spec 3.10). */
export function browserSupportsPasskeys(): boolean {
  return (
    typeof PublicKeyCredential === "function" &&
    "parseCreationOptionsFromJSON" in PublicKeyCredential &&
    "parseRequestOptionsFromJSON" in PublicKeyCredential
  );
}

/** Whether this device itself can hold one, with a fingerprint, face, or PIN. */
export async function deviceHoldsPasskeys(): Promise<boolean> {
  if (!browserSupportsPasskeys()) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function failureReason(error: unknown): PasskeyPromptFailure {
  if (!(error instanceof DOMException)) return "failed";
  // Closing the prompt and letting it time out look the same to a page.
  if (error.name === "NotAllowedError" || error.name === "AbortError") {
    return "cancelled";
  }
  // This device already holds one of the account's passkeys.
  return error.name === "InvalidStateError" ? "exists" : "failed";
}

async function prompt(
  show: () => Promise<Credential | null>
): Promise<PasskeyPromptResult> {
  try {
    const credential = await show();
    if (!(credential instanceof PublicKeyCredential)) {
      return { ok: false, reason: "failed" };
    }
    const json: unknown = credential.toJSON();
    return isPasskeyCredential(json)
      ? { ok: true, credential: json }
      : { ok: false, reason: "failed" };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}

/**
 * Supabase asks for no extensions, and its type for them is not the one
 * browsers take, so they are left out.
 */
function withoutExtensions<TOptions extends { extensions?: unknown }>({
  extensions: _extensions,
  ...options
}: TOptions): Omit<TOptions, "extensions"> {
  return options;
}

/** Ask the device to make a passkey. */
export function promptToAddPasskey(
  options: PasskeyCreationOptions
): Promise<PasskeyPromptResult> {
  return prompt(() =>
    navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
        withoutExtensions(options)
      ),
    })
  );
}

/** Ask the person to use a passkey they have. */
export function promptToUsePasskey(
  options: PasskeyRequestOptions
): Promise<PasskeyPromptResult> {
  return prompt(() =>
    navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
        withoutExtensions(options)
      ),
    })
  );
}
