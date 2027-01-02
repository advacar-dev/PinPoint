"use client";

import type React from "react";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { KeyRound, Mail } from "lucide-react";

import {
  confirmWithCodeAction,
  confirmWithPasskeyAction,
  sendConfirmationCodeAction,
  startPasskeyPromptAction,
} from "~/app/(auth)/passkey-actions";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { usePasskeySupport } from "~/hooks/use-passkey-support";
import { promptToUsePasskey } from "~/lib/auth/passkey-browser";

interface ConfirmIdentityProps {
  /** Why it's asked, as a label: "Required to add a passkey". */
  reason: string;
  /** The person's own address, where a code goes. */
  email: string;
  hasPasskeys: boolean;
  onConfirmed: () => void;
}

/** Asks for a passkey or an emailed code (accounts spec 5.9). */
export function ConfirmIdentityDialog({
  open,
  onOpenChange,
  ...props
}: ConfirmIdentityProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  return (
    // A half-typed code is not worth a "Discard changes?" question.
    <Dialog open={open} onOpenChange={onOpenChange} dirty={false}>
      <DialogContent className="sm:max-w-md">
        {/* Mounted with the dialog, so every open starts clean. */}
        <ConfirmIdentity {...props} />
      </DialogContent>
    </Dialog>
  );
}

function ConfirmIdentity({
  reason,
  email,
  hasPasskeys,
  onConfirmed,
}: ConfirmIdentityProps): React.JSX.Element {
  const id = useId();
  const passkeySupport = usePasskeySupport();
  const canUsePasskey = hasPasskeys && passkeySupport;
  const [step, setStep] = useState<"choose" | "code">("choose");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [usingPasskey, startPasskey] = useTransition();
  const [sending, startSending] = useTransition();
  const [checking, startChecking] = useTransition();
  const codeInput = useRef<HTMLInputElement>(null);
  const busy = usingPasskey || sending || checking;

  useEffect(() => {
    if (step === "code") codeInput.current?.focus();
  }, [step]);

  function confirmWithPasskey(): void {
    setError(null);
    setNotice(null);
    startPasskey(async () => {
      const started = await startPasskeyPromptAction();
      if (!started.ok) {
        setError(started.message);
        return;
      }
      const prompted = await promptToUsePasskey(started.value.options);
      if (!prompted.ok) {
        if (prompted.reason !== "cancelled") {
          setError("That passkey didn't work.");
        }
        return;
      }
      const result = await confirmWithPasskeyAction({
        challengeId: started.value.challengeId,
        credential: prompted.credential,
      });
      if (result.ok) onConfirmed();
      else setError(result.message);
    });
  }

  function sendCode(): void {
    const again = step === "code";
    setError(null);
    setNotice(null);
    startSending(async () => {
      const result = await sendConfirmationCodeAction();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCode("");
      setStep("code");
      if (again) setNotice("New code sent");
    });
  }

  function checkCode(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // The dialog can sit inside another form in the React tree.
    event.stopPropagation();
    setError(null);
    setNotice(null);
    startChecking(async () => {
      const result = await confirmWithCodeAction({ code });
      if (result.ok) onConfirmed();
      else setError(result.message);
    });
  }

  const errorText =
    error === null ? null : (
      <p
        id={`${id}-error`}
        role="alert"
        className="text-pretty text-sm text-destructive-text"
      >
        {error}
      </p>
    );

  if (step === "choose") {
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Confirm It&apos;s You</DialogTitle>
          <DialogDescription>{reason}</DialogDescription>
        </DialogHeader>
        {errorText}
        <div className="flex flex-col gap-3">
          {canUsePasskey && (
            <Button
              type="button"
              className="gap-2 max-md:h-11"
              loading={usingPasskey}
              disabled={busy}
              onClick={confirmWithPasskey}
            >
              <KeyRound className="size-4" aria-hidden />
              Use your passkey
            </Button>
          )}
          <Button
            type="button"
            variant={canUsePasskey ? "outline" : "default"}
            className="gap-2 max-md:h-11"
            loading={sending}
            disabled={busy}
            onClick={sendCode}
          >
            <Mail className="size-4" aria-hidden />
            Email me a code
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={checkCode}>
      <DialogHeader>
        <DialogTitle>Enter Your Code</DialogTitle>
        <DialogDescription className="break-words">
          Sent to {email}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-code`}>
          Code{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
        <Input
          ref={codeInput}
          id={`${id}-code`}
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setError(null);
          }}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          enterKeyHint="done"
          required
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-error`}
          className="max-md:h-11"
        />
        {errorText}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {notice}
        </p>
      </div>
      <Button
        type="submit"
        className="max-md:h-11"
        loading={checking}
        disabled={busy || code.trim() === ""}
      >
        Continue
      </Button>
      <div className="flex flex-col items-center gap-1">
        <Button
          type="button"
          variant="link"
          loading={sending}
          disabled={busy}
          onClick={sendCode}
        >
          Send a new code
        </Button>
        {canUsePasskey && (
          <Button
            type="button"
            variant="link"
            loading={usingPasskey}
            disabled={busy}
            onClick={confirmWithPasskey}
          >
            Use your passkey
          </Button>
        )}
      </div>
    </form>
  );
}
