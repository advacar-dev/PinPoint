import type { ComponentType, SVGProps } from "react";
import { DiscordIcon } from "~/components/icons/discord-icon";
import { GoogleIcon } from "~/components/icons/google-icon";

/**
 * OAuth providers supported by the login/signup flow and the Connected
 * Accounts settings section.
 *
 * Each provider is a plain object so adding a new provider (GitHub, etc.)
 * requires only a new entry here + an inline SVG icon component.
 */
/**
 * Registered OAuth provider keys. Widen this union when adding a new
 * provider (GitHub, etc.); the entry in `providers` below and
 * `Provider.key` both derive from it so nothing else needs editing.
 */
export type ProviderKey = "google" | "discord";

export interface Provider {
  /** Stable key — matches Supabase's provider string (`discord`, `google`). */
  readonly key: ProviderKey;
  readonly displayName: string;
  /** Space-separated OAuth scopes passed to `signInWithOAuth`. */
  readonly scopes: string;
  /** Icon component; size/className may be overridden by the caller. */
  readonly iconComponent: ComponentType<SVGProps<SVGSVGElement>>;
  /**
   * Returns true when the provider is usable in the current environment.
   * Typically checks that OAuth credentials are present in env vars.
   *
   * Must be a function (not a boolean) so env mutations in tests and
   * worktree-specific `.env.local` files take effect at call time.
   */
  readonly isAvailable: () => boolean;
  /** True when the provider refuses browsers built into other apps. */
  readonly refusesInAppBrowsers: boolean;
}

/** Buttons and rows appear in this order. */
export const providers = {
  google: {
    key: "google",
    displayName: "Google",
    // Name, email address, and profile picture only (accounts spec 5.7).
    scopes: "email profile",
    iconComponent: GoogleIcon,
    // The client ID is public. The secret lives only in Supabase, so the app
    // never holds it.
    isAvailable: () => Boolean(process.env["GOOGLE_CLIENT_ID"]?.trim()),
    refusesInAppBrowsers: true,
  } satisfies Provider,
  discord: {
    key: "discord",
    displayName: "Discord",
    scopes: "identify email",
    iconComponent: DiscordIcon,
    isAvailable: () => {
      const id = process.env["DISCORD_CLIENT_ID"]?.trim();
      const secret = process.env["DISCORD_CLIENT_SECRET"]?.trim();
      return Boolean(id) && Boolean(secret);
    },
    refusesInAppBrowsers: false,
  } satisfies Provider,
} as const;

export function getAvailableProviders(): readonly Provider[] {
  return Object.values(providers).filter((p) => p.isAvailable());
}

export function getProvider(key: ProviderKey): Provider {
  return providers[key];
}
