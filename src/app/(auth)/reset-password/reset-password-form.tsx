"use client";

import type React from "react";
import { useActionState } from "react";
import { Button } from "~/components/ui/button";
import { Alert, AlertDescription } from "~/components/ui/alert";
import {
  resetPasswordAction,
  type ResetPasswordResult,
} from "~/app/(auth)/actions";
import { NewPasswordFields } from "../new-password-fields";

export function ResetPasswordForm(): React.JSX.Element {
  const [state, formAction, isPending] = useActionState<
    ResetPasswordResult | undefined,
    FormData
  >(resetPasswordAction, undefined);

  return (
    <form action={formAction} className="space-y-4">
      {/* Message */}
      {state && !state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}

      <NewPasswordFields label="New Password" />

      {/* Submit button */}
      <Button
        type="submit"
        className="w-full"
        size="lg"
        loading={isPending}
        disabled={isPending}
      >
        Update Password
      </Button>
    </form>
  );
}
