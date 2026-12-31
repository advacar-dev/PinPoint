import type React from "react";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

/** First and last name, side by side. */
export function NameFields({
  firstName,
  lastName,
}: {
  firstName?: string | undefined;
  lastName?: string | undefined;
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-2 gap-4">
      {/* First Name */}
      <div className="space-y-2">
        <Label htmlFor="firstName">
          First Name{" "}
          <span aria-hidden="true" className="text-destructive-text">
            *
          </span>
        </Label>
        <Input
          id="firstName"
          name="firstName"
          type="text"
          autoComplete="given-name"
          required
          enterKeyHint="next"
          maxLength={50}
          className="bg-surface-variant"
          defaultValue={firstName}
        />
      </div>

      {/* Last Name — not required: only a first name is (PP-if48). */}
      <div className="space-y-2">
        <Label htmlFor="lastName">Last Name</Label>
        <Input
          id="lastName"
          name="lastName"
          type="text"
          autoComplete="family-name"
          enterKeyHint="next"
          maxLength={50}
          className="bg-surface-variant"
          defaultValue={lastName}
        />
      </div>
    </div>
  );
}
