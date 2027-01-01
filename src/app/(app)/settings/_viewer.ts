import "server-only";

import { notFound, redirect } from "next/navigation";

import { getViewer, type Viewer } from "~/lib/auth/viewer";
import { reportError } from "~/lib/observability/report-error";
import { getLoginUrl } from "~/lib/url";
import { getSettingsAccount } from "./_data";

interface SettingsViewer {
  userId: string;
  profile: NonNullable<Viewer["profile"]>;
  account: NonNullable<Awaited<ReturnType<typeof getSettingsAccount>>>;
}

/**
 * The signed-in person's profile and account for a page under Settings. Sends
 * a signed-out visitor to login and back to `path`.
 */
export async function requireSettingsViewer(
  path: string
): Promise<SettingsViewer> {
  const { userId, profile } = await getViewer();

  if (!userId) {
    redirect(getLoginUrl(path));
  }

  // The viewer carries role and report modes; these pages alone also need the
  // account's email and Discord link. Email stays out of the shared viewer
  // (CORE-SEC-007).
  const account = await getSettingsAccount(userId);

  if (!profile || !account) {
    // Data-integrity anomaly: auth.users row exists but handle_new_user trigger
    // did not create the user_profiles row. Redirecting to login would send the
    // authenticated user into an infinite loop (login → already-authed → /settings
    // → no profile → login again). Report to Sentry so the gap is visible, then
    // render a 404 rather than looping.
    reportError(new Error("Authenticated user has no user_profiles row"), {
      action: "settings-page.missing-profile",
      userId,
    });
    notFound();
  }

  return { userId, profile, account };
}
