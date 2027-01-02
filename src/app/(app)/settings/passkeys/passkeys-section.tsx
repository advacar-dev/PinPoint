import type React from "react";
import { headers } from "next/headers";

import { isInAppBrowser } from "~/lib/auth/in-app-browser";
import { arePasskeysEnabled } from "~/lib/auth/passkey-availability";
import { formatDate, isSiteToday } from "~/lib/dates";
import { log } from "~/lib/logger";
import { createClient } from "~/lib/supabase/server";
import { PasskeyList, type PasskeyListEntry } from "./passkey-list";

/** The person's own passkeys on Authentication & Accounts (spec 5.1). */
export async function PasskeysSection({
  userId,
  email,
}: {
  userId: string;
  email: string;
}): Promise<React.JSX.Element | null> {
  if (!(await arePasskeysEnabled())) return null;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.passkey.list();
  if (error) {
    log.error(
      { userId, action: "passkey.list", err: error.message },
      "Failed to load passkeys"
    );
  }

  const passkeys = data?.map((passkey): PasskeyListEntry => ({
    id: passkey.id,
    name: passkey.friendly_name ?? "Passkey",
    added: formatDate(passkey.created_at),
    lastUsed:
      passkey.last_used_at === undefined
        ? null
        : isSiteToday(passkey.last_used_at)
          ? "today"
          : formatDate(passkey.last_used_at),
  }));

  return (
    <PasskeyList
      passkeys={passkeys ?? null}
      email={email}
      inAppBrowser={isInAppBrowser((await headers()).get("user-agent"))}
    />
  );
}
