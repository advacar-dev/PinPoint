import { requireSiteUrl } from "~/lib/url";

/** The auth callback URL to put in an emailed link, landing on `next`. */
export function authCallbackUrl(action: string, next: string): string {
  const url = new URL("/auth/callback", requireSiteUrl(action));
  url.searchParams.set("next", next);
  return url.toString();
}
