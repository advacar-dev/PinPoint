"use client";

import { useSyncExternalStore } from "react";

import { browserSupportsPasskeys } from "~/lib/auth/passkey-browser";

const subscribe = (): (() => void) => () => undefined;

/**
 * Whether to show passkey controls. True while the server renders, since almost
 * every browser has passkeys and hiding a button later moves less than adding
 * one would.
 */
export function usePasskeySupport(): boolean {
  return useSyncExternalStore(subscribe, browserSupportsPasskeys, () => true);
}
