"use client";

import { useState, useTransition } from "react";

import {
  finishAddPasskeyAction,
  startAddPasskeyAction,
} from "~/app/(auth)/passkey-actions";
import {
  promptToAddPasskey,
  type PasskeyPromptFailure,
} from "~/lib/auth/passkey-browser";
import { storePasskeyOfferAnswered } from "~/lib/cookies/client";

const PROMPT_FAILED: Record<PasskeyPromptFailure, string> = {
  cancelled: "Passkey not added.",
  exists: "This device already has a passkey for your account.",
  failed: "This device could not add a passkey.",
};

interface AddPasskey {
  add: () => void;
  pending: boolean;
  error: string | null;
  /** True while the person has to confirm it's them first. */
  confirming: boolean;
  setConfirming: (confirming: boolean) => void;
  /** Carry on after they have. */
  confirmed: () => void;
}

/** Adding a passkey, for the accounts page and the offer after signing in. */
export function useAddPasskey(onAdded: () => void): AddPasskey {
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  function add(): void {
    setError(null);
    startTransition(async () => {
      const started = await startAddPasskeyAction();
      if (!started.ok) {
        if (started.code === "CONFIRM_FIRST") setConfirming(true);
        else setError(started.message);
        return;
      }
      const prompted = await promptToAddPasskey(started.value.options);
      if (!prompted.ok) {
        setError(PROMPT_FAILED[prompted.reason]);
        return;
      }
      const result = await finishAddPasskeyAction({
        challengeId: started.value.challengeId,
        credential: prompted.credential,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      storePasskeyOfferAnswered();
      onAdded();
    });
  }

  function confirmed(): void {
    setConfirming(false);
    add();
  }

  return { add, pending, error, confirming, setConfirming, confirmed };
}
