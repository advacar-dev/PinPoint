import { describe, expect, it } from "vitest";

import { passkeyOfferHref } from "./passkey-offer";

describe("passkeyOfferHref", () => {
  it("sends a device that can hold a passkey to the offer, keeping its page", () => {
    expect(passkeyOfferHref("/m/AFM?tab=issues", "available")).toBe(
      "/add-passkey?next=%2Fm%2FAFM%3Ftab%3Dissues"
    );
  });

  it.each([undefined, "answered"])(
    "skips the offer when it is %s",
    (answer) => {
      expect(passkeyOfferHref("/dashboard", answer)).toBe("/dashboard");
    }
  );

  it("never interrupts approving an app's connection", () => {
    const consent = "/oauth/consent?authorization_id=abc";
    expect(passkeyOfferHref(consent, "available")).toBe(consent);
  });
});
