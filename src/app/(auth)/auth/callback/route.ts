/**
 * Auth callback route requires direct use of createServerClient with custom cookie handling
 * to properly set cookies in the response. Standard SSR wrapper cannot be used here.
 * The `any` types from createServerClient are unavoidable in this context.
 */

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { after, NextResponse } from "next/server";
import { type NextRequest } from "next/server";
import type { EmailOtpType, SupabaseClient } from "@supabase/supabase-js";
import { ACCOUNTS_HREF } from "~/lib/accounts-href";
import { oauthErrorFromCallback } from "~/lib/auth/oauth-errors";
import { passkeyOfferHref } from "~/lib/auth/passkey-offer";
import { PASSKEY_OFFER_KEY } from "~/lib/cookies/constants";
import { getSupabaseEnv } from "~/lib/supabase/env";
import { getSiteUrl, isInternalUrl } from "~/lib/url";
import { reportError } from "~/lib/observability/report-error";
import {
  sendDiscordWelcome,
  syncDiscordIdentityAndClaimOnboarding,
} from "~/lib/discord/onboarding";

export function resolveRedirectPath(nextParam: string | null): string {
  const fallback = "/";

  if (!nextParam) {
    return fallback;
  }

  if (isInternalUrl(nextParam)) {
    return nextParam;
  }

  // Allow absolute URLs that point to the configured site URL only.
  try {
    const siteUrl = getSiteUrl();
    const siteHost = new URL(siteUrl).host;
    const parsed = new URL(nextParam);

    if (parsed.host === siteHost) {
      const normalizedPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (isInternalUrl(normalizedPath)) {
        return normalizedPath;
      }
    }
  } catch {
    // swallow parse errors and fall through to fallback
  }

  return fallback;
}

/**
 * Auth callback route for OAuth flows.
 *
 * Serves every provider in the registry, Google and Discord.
 *
 * Required for CORE-SSR-004 compliance.
 *
 * Flow:
 * 1. User initiates OAuth via signInWithProviderAction or linkProviderAction
 * 2. Supabase redirects through the provider → back to this route with a code
 * 3. exchangeCodeForSession resolves the code into a session cookie
 * 4. Redirect to `next` (defaults to `/`), by way of the passkey offer on a
 *    device that can hold one (accounts spec 5.4)
 *
 * When the provider refuses, Supabase sends an error instead of a code. The
 * person goes back to where they started, which says what happened.
 *
 * @see https://supabase.com/docs/guides/auth/server-side/nextjs
 * @see src/lib/auth/providers.ts for the provider registry
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const typeParam = searchParams.get("type");
  const nextParam = searchParams.get("next") ?? "/";

  // Security: Always use configured site URL for redirects, never trust Host header
  const next = resolveRedirectPath(nextParam);
  const siteUrl = getSiteUrl();

  const shouldUseLoadingScreen =
    next === "/reset-password" || next === "/choose-password";
  const redirectPath = shouldUseLoadingScreen
    ? `/auth/callback-loading?next=${encodeURIComponent(next)}`
    : next;

  // Ensure redirectPath starts with / to avoid double slashes if siteUrl has trailing slash
  // getSiteUrl() typically does not have trailing slash, but good to be safe.
  // Actually getSiteUrl implementation: return `...` (no trailing slash usually).
  // But redirectPath from resolveRedirectPath always starts with / due to isInternalUrl check.

  const targetUrl = `${siteUrl}${redirectPath}`;

  const redirectToTarget = (): NextResponse => {
    return NextResponse.redirect(targetUrl);
  };

  const oauthError = oauthErrorFromCallback(searchParams);
  if (oauthError) {
    const startedFrom = next === ACCOUNTS_HREF ? ACCOUNTS_HREF : "/login";
    return NextResponse.redirect(
      `${siteUrl}${startedFrom}?oauth_error=${oauthError}`
    );
  }

  const supabaseClient = createSupabaseClient(request);
  const { supabase, pendingCookies } = supabaseClient;

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      await syncDiscordIdentity(supabase);
      // Connecting a provider from the accounts page is not a sign-in.
      const afterSignIn =
        next === ACCOUNTS_HREF
          ? next
          : passkeyOfferHref(
              redirectPath,
              request.cookies.get(PASSKEY_OFFER_KEY)?.value
            );
      return applyCookies(
        NextResponse.redirect(`${siteUrl}${afterSignIn}`),
        pendingCookies
      );
    }

    reportError(error, {
      action: "auth.callback",
      step: "exchangeCodeForSession",
    });
  }

  const otpType = isValidEmailOtpType(typeParam);
  if (tokenHash && otpType) {
    const { error } = await supabase.auth.verifyOtp({
      type: typeParam,
      token_hash: tokenHash,
    });

    if (!error) {
      await syncDiscordIdentity(supabase);
      return applyCookies(redirectToTarget(), pendingCookies);
    }

    reportError(error, {
      action: "auth.callback",
      step: "verifyOtp",
      type: typeParam,
    });
  }

  // Auth failed or no code - redirect to error page
  // Use siteUrl for error page redirect too
  return applyCookies(
    NextResponse.redirect(`${siteUrl}/auth/auth-code-error`),
    pendingCookies
  );
}

function isValidEmailOtpType(value: string | null): value is EmailOtpType {
  if (!value) {
    return false;
  }

  return (
    value === "signup" ||
    value === "invite" ||
    value === "magiclink" ||
    value === "recovery" ||
    value === "email_change" ||
    value === "email"
  );
}

async function syncDiscordIdentity(supabase: SupabaseClient): Promise<void> {
  // Errors here are non-fatal for the OAuth callback (the user is signed in
  // either way) but they cause UI/runtime drift: the Connected Accounts
  // panel reads auth.identities while testDiscordDmAction reads
  // user_profiles.discord_user_id. A silent failure here means the badge
  // says "Connected" but DMs report "Link your Discord account first."
  // Wrap in try/catch + reportError so the divergence shows up in Sentry
  // instead of disappearing.
  try {
    const { data: userResponse } = await supabase.auth.getUser();
    const user = userResponse.user;
    if (!user) return;

    // getUserIdentities() makes a fresh query; user.identities from getUser()
    // can lag behind a just-completed link. We only mirror when a Discord
    // identity is actually present — a non-Discord sign-in (email/password,
    // password recovery, magic link) must NOT silently clear an existing
    // discord_user_id. Unlinking is handled in oauth-actions-core.ts.
    const { data: identitiesData, error: identitiesError } =
      await supabase.auth.getUserIdentities();
    if (identitiesError) {
      reportError(identitiesError, {
        action: "auth.callback.syncDiscordIdentity",
        step: "getUserIdentities",
        userId: user.id,
      });
      return;
    }

    const identities = identitiesData.identities as {
      provider: string;
      identity_data?: { provider_id?: string; sub?: string };
    }[];
    const discord = identities.find((i) => i.provider === "discord");
    if (!discord) return;

    const discordUserId =
      discord.identity_data?.provider_id ?? discord.identity_data?.sub ?? null;
    if (!discordUserId) return;

    const shouldSendWelcome = await syncDiscordIdentityAndClaimOnboarding(
      user.id,
      discordUserId
    );
    if (shouldSendWelcome) {
      after(async () => {
        try {
          await sendDiscordWelcome(discordUserId);
        } catch (error) {
          reportError(error, {
            action: "auth.callback.discordWelcome",
            bestEffort: true,
            userId: user.id,
          });
        }
      });
    }
  } catch (error) {
    reportError(error, {
      action: "auth.callback.syncDiscordIdentity",
    });
  }
}

function createSupabaseClient(request: NextRequest): {
  supabase: SupabaseClient;
  pendingCookies: { name: string; value: string; options?: CookieOptions }[];
} {
  const { url: supabaseUrl, publishableKey: supabaseKey } = getSupabaseEnv();

  const pendingCookies: {
    name: string;
    value: string;
    options?: CookieOptions;
  }[] = [];

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookies) {
        cookies.forEach(({ name, value, options }) => {
          pendingCookies.push({ name, value, options });
        });
      },
    },
  });

  return { supabase, pendingCookies };
}

function applyCookies(
  response: NextResponse,
  cookies: { name: string; value: string; options?: CookieOptions }[]
): NextResponse {
  cookies.forEach(({ name, value, options }) => {
    if (options) {
      response.cookies.set(name, value, options);
    } else {
      response.cookies.set(name, value);
    }
  });
  return response;
}
