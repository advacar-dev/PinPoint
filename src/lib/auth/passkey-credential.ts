import type { SupabaseClient } from "@supabase/supabase-js";

type PasskeyApi = SupabaseClient["auth"]["passkey"];

/** Supabase's limit on a passkey's name. */
export const PASSKEY_NAME_MAX = 120;

/** What a browser returns after adding or using a passkey, as JSON. */
export type PasskeyCredential = Parameters<
  PasskeyApi["verifyAuthentication"]
>[0]["credential"];

type StartResult<TMethod extends (...args: never[]) => Promise<unknown>> =
  Extract<Awaited<ReturnType<TMethod>>, { error: null }> extends {
    data: infer TData;
  }
    ? TData
    : never;

/** What the browser needs to add a passkey, as Supabase sends it. */
export type PasskeyCreationOptions = StartResult<
  PasskeyApi["startRegistration"]
>["options"];

/** What the browser needs to use a passkey, as Supabase sends it. */
export type PasskeyRequestOptions = StartResult<
  PasskeyApi["startAuthentication"]
>["options"];

/** The outline only: Supabase checks the signature and every field. */
export function isPasskeyCredential(
  value: unknown
): value is PasskeyCredential {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "type" in value &&
    value.type === "public-key" &&
    "response" in value &&
    typeof value.response === "object" &&
    value.response !== null
  );
}
