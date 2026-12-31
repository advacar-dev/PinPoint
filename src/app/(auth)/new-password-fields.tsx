"use client";

import type React from "react";
import { useState } from "react";
import { Label } from "~/components/ui/label";
import { PasswordInput } from "~/components/ui/password-input";
import { PasswordMismatch } from "~/components/password-mismatch";
import { PasswordStrength } from "~/components/password-strength";

/** A new password and its confirmation, with the strength and match hints. */
export function NewPasswordFields({
  label,
}: {
  label: string;
}): React.JSX.Element {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="password">
          {label}{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          required
          enterKeyHint="next"
          minLength={8}
          maxLength={128}
          className="bg-surface-variant"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Must be at least 8 characters
        </p>
        <PasswordStrength password={password} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="confirmPassword">
          Confirm Password{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
        <PasswordInput
          id="confirmPassword"
          name="confirmPassword"
          autoComplete="off"
          required
          enterKeyHint="done"
          minLength={8}
          maxLength={128}
          className="bg-surface-variant"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
        <PasswordMismatch
          password={password}
          confirmPassword={confirmPassword}
        />
      </div>
    </>
  );
}
