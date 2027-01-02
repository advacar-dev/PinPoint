import type React from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { isInAppBrowser } from "~/lib/auth/in-app-browser";
import { arePasskeysEnabled } from "~/lib/auth/passkey-availability";
import { getLoginUrl } from "~/lib/login-url";
import { createClient } from "~/lib/supabase/server";
import { getSafeRedirect } from "~/lib/url";
import { AddPasskeyCard } from "./add-passkey-card";

/**
 * Add a Passkey
 *
 * The offer after signing in without one (accounts spec 5.4). Sign-in only
 * sends devices here that can hold a passkey and have not answered yet.
 */
export default async function AddPasskeyPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<React.JSX.Element> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const next = getSafeRedirect((await searchParams).next);

  if (!user) redirect(getLoginUrl(next));

  const userAgent = (await headers()).get("user-agent");
  if (isInAppBrowser(userAgent) || !(await arePasskeysEnabled())) {
    redirect(next);
  }

  const { data: passkeys } = await supabase.auth.passkey.list();

  return (
    <AddPasskeyCard
      email={user.email ?? ""}
      hasPasskeys={(passkeys?.length ?? 0) > 0}
      next={next}
    />
  );
}
