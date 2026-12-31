"use client";

import type React from "react";
import { useActionState } from "react";
import Link from "next/link";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  choosePasswordAction,
  type ChoosePasswordResult,
} from "~/app/(auth)/actions";
import { NameFields } from "../name-fields";
import { NewPasswordFields } from "../new-password-fields";

export function ChoosePasswordForm({
  email,
  firstName,
  lastName,
}: {
  email: string;
  firstName: string;
  lastName: string;
}): React.JSX.Element {
  const [state, formAction, isPending] = useActionState<
    ChoosePasswordResult | undefined,
    FormData
  >(choosePasswordAction, undefined);

  return (
    <form action={formAction} className="space-y-4">
      {state && !state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}

      {/* Lets password managers save the login under the right email. */}
      <input
        type="email"
        autoComplete="username"
        value={email}
        readOnly
        hidden
      />

      <NameFields firstName={firstName} lastName={lastName} />
      <NewPasswordFields label="Password" />

      <p className="text-pretty text-sm text-muted-foreground">
        By finishing, you agree to the{" "}
        <Link
          href="/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="text-link"
        >
          Terms of Service
        </Link>
        .
      </p>

      <Button
        type="submit"
        className="w-full"
        size="lg"
        loading={isPending}
        disabled={isPending}
      >
        Finish
      </Button>
    </form>
  );
}
