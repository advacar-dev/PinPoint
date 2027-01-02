"use client";

import type React from "react";
import { KeyRound } from "lucide-react";

import { ConfirmIdentityDialog } from "~/components/auth/confirm-identity-dialog";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { useAddPasskey } from "~/hooks/use-add-passkey";
import { storePasskeyOfferAnswered } from "~/lib/cookies/client";

export function AddPasskeyCard({
  email,
  hasPasskeys,
  next,
}: {
  email: string;
  hasPasskeys: boolean;
  next: string;
}): React.JSX.Element {
  const leave = (): void => {
    window.location.assign(next);
  };
  const { add, pending, error, confirming, setConfirming, confirmed } =
    useAddPasskey(leave);

  return (
    <Card className="border-border/70 bg-card/90 shadow-lg">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-bold text-foreground">
          Add a Passkey
        </CardTitle>
        <p className="text-pretty text-sm text-muted-foreground">
          Sign in with your fingerprint, face, or device PIN instead of a
          password and code.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {error !== null && (
          <p role="alert" className="text-pretty text-sm text-destructive-text">
            {error}
          </p>
        )}
        <Button
          type="button"
          size="lg"
          className="w-full gap-2"
          loading={pending}
          onClick={add}
        >
          <KeyRound className="size-4" aria-hidden />
          Add passkey
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="w-full"
          disabled={pending}
          onClick={() => {
            storePasskeyOfferAnswered();
            leave();
          }}
        >
          Not now
        </Button>
      </CardContent>
      <ConfirmIdentityDialog
        open={confirming}
        onOpenChange={setConfirming}
        reason="Required to add a passkey"
        email={email}
        hasPasskeys={hasPasskeys}
        onConfirmed={confirmed}
      />
    </Card>
  );
}
