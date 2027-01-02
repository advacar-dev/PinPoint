import type React from "react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { oauthErrorMessage } from "~/lib/auth/oauth-errors";

/** Why Google or Discord sign-in, connecting, or disconnecting failed. */
export function OAuthErrorAlert({
  code,
}: {
  /** The page's `oauth_error` search param. */
  code: string | string[] | undefined;
}): React.JSX.Element | null {
  const message = oauthErrorMessage(code);
  if (message === null) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
