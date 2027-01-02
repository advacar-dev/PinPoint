import type React from "react";
import { PasskeySignInButton } from "~/components/auth/passkey-sign-in-button";
import { Button } from "~/components/ui/button";
import { Separator } from "~/components/ui/separator";
import { getAvailableProviders } from "~/lib/auth/providers";
import { signInWithProviderAction } from "~/app/(auth)/oauth-actions";

/**
 * Every way to sign in other than a password: a passkey where the page offers
 * one, then one `<form action>` per available provider.
 *
 * Server Component — iterates the provider registry at render time and reads
 * the providers' env vars (server-only). Submitting through the
 * wrapping `<form>` rather than an onClick handler is what keeps the providers
 * out of the client bundle; only the passkey button needs the browser.
 *
 * With nothing to offer, renders `null` (no stray separator).
 */
export function OAuthButtonList({
  inAppBrowser,
  passkey,
}: {
  /** The visitor's browser is built into another app (`isInAppBrowser`). */
  inAppBrowser: boolean;
  /** Set to offer signing in with a passkey, landing on `next`. */
  passkey?: { next: string | undefined } | undefined;
}): React.JSX.Element | null {
  const available = getAvailableProviders();

  if (available.length === 0 && !passkey) {
    return null;
  }

  const refused = inAppBrowser
    ? available.filter((provider) => provider.refusesInAppBrowsers)
    : [];
  const shown = available.filter((provider) => !refused.includes(provider));
  const unavailable = [
    ...(inAppBrowser && passkey ? ["Passkey"] : []),
    ...refused.map((provider) => provider.displayName),
  ];

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        {unavailable.length > 0 && (
          <p className="text-pretty text-center text-sm text-muted-foreground">
            {unavailable.join(" and ")} sign-in is unavailable in this
            app&apos;s browser. Open PinPoint in your regular browser to use it.
          </p>
        )}
        {passkey && !inAppBrowser && (
          <PasskeySignInButton next={passkey.next} />
        )}
        {shown.map((provider) => {
          const Icon = provider.iconComponent;
          const action = signInWithProviderAction.bind(null, provider.key);

          return (
            <form key={provider.key} action={action}>
              <Button
                type="submit"
                variant="outline"
                size="lg"
                className="w-full gap-2"
              >
                <Icon className="size-4" aria-hidden />
                <span>Continue with {provider.displayName}</span>
              </Button>
            </form>
          );
        })}
      </div>

      <div className="relative">
        <Separator />
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="bg-background px-2 text-xs uppercase text-muted-foreground">
            or
          </span>
        </span>
      </div>
    </div>
  );
}
