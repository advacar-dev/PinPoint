import type React from "react";

/**
 * Read-only display of the signed-in user's email in the Authentication
 * section. CORE-SEC-007 permits showing the owner their own email on their
 * own settings page (the email is not editable — it is the auth identity).
 */
export function AccountEmail({ email }: { email: string }): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">Email</p>
      <p className="text-sm text-foreground" data-testid="account-email">
        {email}
      </p>
    </div>
  );
}
