import type React from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { requireLinkSession } from "../link-session";
import { ResetPasswordForm } from "./reset-password-form";

/**
 * Reset Password Page
 *
 * Set a new password after clicking the reset link from email.
 * User must be authenticated via the reset link token.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ retry?: string }>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  await requireLinkSession("/reset-password", params.retry);

  return (
    <Card className="border-outline-variant bg-surface shadow-xl">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-bold text-foreground">
          Set New Password
        </CardTitle>
        <p className="text-pretty text-sm text-muted-foreground">
          Enter your new password below
        </p>
      </CardHeader>

      <CardContent className="space-y-4">
        <ResetPasswordForm />

        {/* Back to login link */}
        <div className="text-center text-sm text-muted-foreground">
          Remember your password?{" "}
          <Link
            href="/login"
            className="text-sm text-link flex items-center justify-center gap-2"
          >
            Sign in
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
