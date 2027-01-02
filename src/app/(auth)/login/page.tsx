import type React from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { OAuthErrorAlert } from "~/components/auth/oauth-error-alert";
import { PasskeyDeviceCheck } from "~/components/auth/passkey-device-check";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { isInAppBrowser } from "~/lib/auth/in-app-browser";
import { arePasskeysEnabled } from "~/lib/auth/passkey-availability";
import { isLocalDevelopment } from "~/lib/runtime-env";
import { createClient } from "~/lib/supabase/server";
import { getSafeRedirect } from "~/lib/url";
import { OAuthButtonList } from "../oauth-button-list";
import { LoginForm } from "./login-form";

/**
 * Login Page
 *
 * A passkey, Google, Discord, or email and password.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; oauth_error?: string | string[] }>;
}): Promise<React.JSX.Element> {
  // Check if already logged in
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { next, oauth_error: oauthError } = await searchParams;

  if (user) {
    redirect(getSafeRedirect(next));
  }

  const userAgent = (await headers()).get("user-agent");
  const passkeysEnabled = await arePasskeysEnabled();

  return (
    <Card className="border-border/70 bg-card/90 shadow-lg">
      <CardHeader>
        <CardTitle className="text-2xl font-bold text-foreground">
          Sign In
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-6">
        <OAuthErrorAlert code={oauthError} />

        <OAuthButtonList
          inAppBrowser={isInAppBrowser(userAgent)}
          passkey={passkeysEnabled ? { next } : undefined}
        />
        {passkeysEnabled && <PasskeyDeviceCheck />}

        {/* Preview users have random passwords; the fixed test login is local-only. */}
        <LoginForm enableTestAdmin={isLocalDevelopment()} next={next} />
      </CardContent>
    </Card>
  );
}
