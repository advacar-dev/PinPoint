import type React from "react";
import { PasskeyDeviceCheck } from "~/components/auth/passkey-device-check";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { arePasskeysEnabled } from "~/lib/auth/passkey-availability";
import { requireLinkSession } from "../link-session";
import { getProfileName } from "./_data";
import { ChoosePasswordForm } from "./choose-password-form";

/**
 * Choose Password Page
 *
 * The last step of signup, reached signed in from the emailed link.
 */
export default async function ChoosePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ retry?: string }>;
}): Promise<React.JSX.Element> {
  const { retry } = await searchParams;
  const user = await requireLinkSession("/choose-password", retry);
  const [profile, passkeysEnabled] = await Promise.all([
    getProfileName(user.id),
    arePasskeysEnabled(),
  ]);

  return (
    <Card className="border-outline-variant bg-surface shadow-xl">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-bold text-foreground">
          Choose a Password
        </CardTitle>
        <p className="text-pretty text-sm text-muted-foreground">
          Email confirmed. Check your name and choose a password to finish.
        </p>
      </CardHeader>

      <CardContent>
        {passkeysEnabled && <PasskeyDeviceCheck />}
        <ChoosePasswordForm
          email={user.email ?? ""}
          firstName={profile?.firstName ?? ""}
          lastName={profile?.lastName ?? ""}
        />
      </CardContent>
    </Card>
  );
}
