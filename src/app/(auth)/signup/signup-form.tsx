"use client";

import type React from "react";
import { useActionState } from "react";
import Link from "next/link";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Checkbox } from "~/components/ui/checkbox";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { signupAction, type SignupResult } from "~/app/(auth)/actions";
import { NameFields } from "../name-fields";

interface SignupFormProps {
  initialData?:
    | {
        email?: string;
        firstName?: string;
        lastName?: string;
      }
    | undefined;
}

export function SignupForm({
  initialData,
}: SignupFormProps): React.JSX.Element {
  const [state, formAction, isPending] = useActionState<
    SignupResult | undefined,
    FormData
  >(signupAction, undefined);

  if (state?.ok) {
    return (
      <div className="flex flex-col items-center justify-center space-y-4 py-6 text-center">
        <div className="rounded-full bg-primary/10 p-3 text-primary">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
            className="h-8 w-8"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75"
            />
          </svg>
        </div>
        <div className="space-y-2">
          <h3 className="text-xl font-semibold text-foreground">
            Check your email
          </h3>
          <p className="text-muted-foreground text-sm text-balance">
            Open the link we sent you to choose a password and finish creating
            your account.
          </p>
        </div>
        <Button variant="outline" className="mt-4 w-full" asChild>
          <a href="/login">Go to Login</a>
        </Button>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-4">
      {/* Error Message */}
      {state && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}

      <NameFields
        firstName={initialData?.firstName}
        lastName={initialData?.lastName}
      />

      {/* Email */}
      <div className="space-y-2">
        <Label htmlFor="email">
          Email{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          enterKeyHint="done"
          className="bg-surface-variant"
          defaultValue={initialData?.email}
          readOnly={!!initialData?.email}
        />
      </div>

      {/* Terms Agreement */}
      <div className="flex items-start space-x-3">
        <Checkbox
          id="termsAccepted"
          name="termsAccepted"
          required
          className="mt-1"
        />
        <Label
          htmlFor="termsAccepted"
          className="text-sm text-muted-foreground leading-relaxed cursor-pointer"
        >
          I agree to the{" "}
          <Link
            href="/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="text-link"
          >
            Terms of Service
          </Link>{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
      </div>

      <Button
        type="submit"
        className="w-full"
        size="lg"
        loading={isPending}
        disabled={isPending}
      >
        Create Account
      </Button>
    </form>
  );
}
