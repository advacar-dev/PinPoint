import type React from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PasskeyDeviceCheck } from "~/components/auth/passkey-device-check";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { isInAppBrowser } from "~/lib/auth/in-app-browser";
import { arePasskeysEnabled } from "~/lib/auth/passkey-availability";
import { createClient } from "~/lib/supabase/server";
import { OAuthButtonList } from "../oauth-button-list";
import { SignupForm } from "./signup-form";

/**
 * Signup Page
 *
 * Name and email only: the person chooses a password after opening the emailed
 * link. Invite emails and the report success page link here with fields filled
 * in from the URL alone.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{
    email?: string;
    firstName?: string;
    lastName?: string;
  }>;
}): Promise<React.JSX.Element> {
  // Check if already logged in
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    redirect("/dashboard");
  }

  const { email, firstName, lastName } = await searchParams;
  const initialData = {
    ...(email && { email }),
    ...(firstName && { firstName }),
    ...(lastName && { lastName }),
  };

  const userAgent = (await headers()).get("user-agent");
  const passkeysEnabled = await arePasskeysEnabled();

  return (
    <Card className="border-outline-variant bg-surface shadow-xl">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-bold text-foreground">
          Create Account
        </CardTitle>
        <p className="text-pretty text-sm text-muted-foreground">
          Join PinPoint to report and track issues
        </p>
      </CardHeader>

      <CardContent className="space-y-4">
        <OAuthButtonList inAppBrowser={isInAppBrowser(userAgent)} />
        {passkeysEnabled && <PasskeyDeviceCheck />}

        <SignupForm initialData={initialData} />

        {/* Login link */}
        <div className="text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="text-link font-medium">
            Sign in
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
