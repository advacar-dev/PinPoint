import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";

import { createClient } from "~/lib/supabase/server";

/**
 * The signed-in user on a page reached from an emailed link. The session cookie
 * can land a moment after the redirect, so a visit that has the cookie but no
 * user yet goes through the loading screen once; after that, or without a
 * cookie, the person is sent to request a new link.
 */
export async function requireLinkSession(
  path: "/reset-password" | "/choose-password",
  retry: string | undefined
): Promise<User> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) return user;

  const cookieStore = await cookies();
  const hasAuthCookie = cookieStore
    .getAll()
    .some(
      (cookie) =>
        cookie.name.startsWith("sb-") && cookie.name.includes("auth-token")
    );

  if (hasAuthCookie && retry !== "1") {
    redirect(`/auth/callback-loading?next=${path}?retry=1`);
  }

  redirect("/forgot-password");
}
