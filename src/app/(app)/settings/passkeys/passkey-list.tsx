"use client";

import type React from "react";
import { useRouter } from "next/navigation";
import { KeyRound } from "lucide-react";

import { ConfirmIdentityDialog } from "~/components/auth/confirm-identity-dialog";
import { Button } from "~/components/ui/button";
import { useAddPasskey } from "~/hooks/use-add-passkey";
import { usePasskeySupport } from "~/hooks/use-passkey-support";
import { RemovePasskeyButton } from "./remove-passkey-button";
import { RenamePasskeyButton } from "./rename-passkey-button";

/** One passkey, with its dates already written on the site's calendar. */
export interface PasskeyListEntry {
  id: string;
  name: string;
  added: string;
  /** Null when it has never been used. */
  lastUsed: string | null;
}

export function PasskeyList({
  passkeys,
  email,
  inAppBrowser,
}: {
  /** Null when they could not be loaded. */
  passkeys: PasskeyListEntry[] | null;
  email: string;
  inAppBrowser: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const supported = usePasskeySupport();
  const { add, pending, error, confirming, setConfirming, confirmed } =
    useAddPasskey(() => {
      router.refresh();
    });
  const unavailable = inAppBrowser
    ? "Unavailable in this app's browser"
    : supported
      ? null
      : "Unavailable in this browser";

  return (
    <section aria-labelledby="passkeys-heading">
      <div className="mb-2 flex items-center justify-between gap-4">
        <h3
          id="passkeys-heading"
          className="text-sm font-medium text-muted-foreground uppercase tracking-wide"
        >
          Passkeys
        </h3>
        {unavailable === null ? (
          <Button
            type="button"
            variant="outline"
            className="gap-2 max-md:h-11"
            loading={pending}
            onClick={add}
          >
            <KeyRound className="size-4" aria-hidden />
            Add passkey
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">{unavailable}</p>
        )}
      </div>
      {error !== null && (
        <p
          role="alert"
          className="mb-2 text-pretty text-sm text-destructive-text"
        >
          {error}
        </p>
      )}
      {passkeys === null ? (
        <p className="text-sm text-destructive-text">
          Passkeys could not be loaded
        </p>
      ) : passkeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No passkeys</p>
      ) : (
        <ul className="divide-y">
          {passkeys.map((passkey) => (
            <li
              key={passkey.id}
              className="flex items-center justify-between gap-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <KeyRound className="size-5 shrink-0" aria-hidden />
                <div className="min-w-0">
                  <div className="break-words font-medium">{passkey.name}</div>
                  <div className="text-sm text-muted-foreground">
                    Added {passkey.added} ·{" "}
                    {passkey.lastUsed === null
                      ? "Never used"
                      : `Last used ${passkey.lastUsed}`}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <RenamePasskeyButton passkey={passkey} />
                <RemovePasskeyButton passkey={passkey} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmIdentityDialog
        open={confirming}
        onOpenChange={setConfirming}
        reason="Required to add a passkey"
        email={email}
        hasPasskeys={passkeys !== null && passkeys.length > 0}
        onConfirmed={confirmed}
      />
    </section>
  );
}
