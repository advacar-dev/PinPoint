"use client";

import { useEffect } from "react";

import { deviceHoldsPasskeys } from "~/lib/auth/passkey-browser";
import { storePasskeyOfferAvailable } from "~/lib/cookies/client";

/**
 * Renders nothing. On the pages that end in a sign-in, notes whether this
 * device can hold a passkey, so the server knows to offer one (spec 5.4).
 */
export function PasskeyDeviceCheck(): null {
  useEffect(() => {
    void deviceHoldsPasskeys().then((holds) => {
      if (holds) storePasskeyOfferAvailable();
    });
  }, []);
  return null;
}
