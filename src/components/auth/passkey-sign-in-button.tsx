"use client";

import type React from "react";
import { useState, useTransition } from "react";
import { KeyRound } from "lucide-react";

import {
  passkeySignInAction,
  startPasskeyPromptAction,
} from "~/app/(auth)/passkey-actions";
import { Button } from "~/components/ui/button";
import { usePasskeySupport } from "~/hooks/use-passkey-support";
import { promptToUsePasskey } from "~/lib/auth/passkey-browser";

/** "Sign in with a passkey" on the login page (accounts spec 3.2, 3.10). */
export function PasskeySignInButton({
  next,
}: {
  next?: string | undefined;
}): React.JSX.Element | null {
  const supported = usePasskeySupport();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!supported) return null;

  function signIn(): void {
    setError(null);
    startTransition(async () => {
      const started = await startPasskeyPromptAction();
      if (!started.ok) {
        setError(started.message);
        return;
      }
      const prompted = await promptToUsePasskey(started.value.options);
      if (!prompted.ok) {
        // Closing the prompt needs no message: the other ways are right here.
        if (prompted.reason !== "cancelled") {
          setError("That passkey didn't work.");
        }
        return;
      }
      const result = await passkeySignInAction({
        challengeId: started.value.challengeId,
        credential: prompted.credential,
        next,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      window.location.assign(result.value.redirectTo);
      // Stay busy until the next page replaces this one.
      await new Promise(() => undefined);
    });
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="w-full gap-2"
        loading={pending}
        onClick={signIn}
      >
        <KeyRound className="size-4" aria-hidden />
        <span>Sign in with a passkey</span>
      </Button>
      {error !== null && (
        <p
          role="alert"
          className="text-pretty text-center text-sm text-destructive-text"
        >
          {error}
        </p>
      )}
    </div>
  );
}
