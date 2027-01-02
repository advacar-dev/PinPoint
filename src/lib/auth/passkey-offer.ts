/** Approving an app, and the wait before choosing or resetting a password. */
const MID_FLOW = ["/oauth/", "/auth/"] as const;

/**
 * Offering a passkey after a sign-in without one (accounts spec 5.4).
 *
 * The browser records in a cookie whether this device can hold a passkey, and
 * that it was declined or added, so a device that can't use one never sees the
 * offer and one that answered is not asked again.
 */
export function passkeyOfferHref(
  next: string,
  deviceAnswer: string | undefined
): string {
  if (deviceAnswer !== "available") return next;
  if (MID_FLOW.some((prefix) => next.startsWith(prefix))) return next;
  return `/add-passkey?next=${encodeURIComponent(next)}`;
}
