import { createServerClient } from "@supabase/ssr";
import {
  isAuthSessionMissingError,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { setSentryRequestUser } from "~/lib/observability/report-error";
import { getSupabaseEnv } from "~/lib/supabase/env";

/**
 * Creates a Supabase SSR client for Server Components and Server Actions
 *
 * IMPORTANT: Always call supabase.auth.getUser() immediately after creating the client
 * to prevent timing issues with token invalidation (CORE-SSR-002)
 *
 * @example
 * ```ts
 * export default async function Page() {
 *   const supabase = await createClient();
 *   const { data: { user } } = await supabase.auth.getUser();
 *
 *   if (!user) {
 *     redirect('/login');
 *   }
 *
 *   // ... rest of component
 * }
 * ```
 */
export async function createClient(): Promise<SupabaseClient> {
  const cookieStore = await cookies();

  const { url: supabaseUrl, publishableKey: supabaseKey } = getSupabaseEnv();

  const client = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // The `setAll` method was called from a Server Component.
          // This can be ignored if you have middleware refreshing
          // user sessions.
        }
      },
    },
  });

  // Every server-side `auth.getUser()` validation (CORE-SSR-002) goes through
  // this client, so this is the one place that sees each request's user. The
  // validated id tags the request's Sentry events. A failed validation other
  // than the normal no-session response (e.g. the auth service is down) leaves
  // the user as it was: it says nothing about who is signed in.
  const getUser = client.auth.getUser.bind(client.auth);
  client.auth.getUser = async (jwt?: string) => {
    const result = await getUser(jwt);
    const { user } = result.data;
    if (user) {
      setSentryRequestUser(user.id);
    } else if (!result.error || isAuthSessionMissingError(result.error)) {
      setSentryRequestUser(undefined);
    }
    return result;
  };

  return client;
}
