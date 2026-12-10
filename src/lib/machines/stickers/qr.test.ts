import { describe, expect, it } from "vitest";
import { PRODUCTION_SITE_URL } from "~/lib/url";
import { stickerQr } from "./qr";

describe("stickerQr (coin-door-stickers §2.2, §2.3)", () => {
  it("encodes the machine's scan hub at production with no scan source", () => {
    expect(stickerQr(PRODUCTION_SITE_URL, "GZ").url).toBe(
      "https://pinpoint.austinpinballcollective.org/m/GZ/hub"
    );
  });

  it("keeps version 6 (41 modules) for the longest initials", () => {
    const qr = stickerQr(PRODUCTION_SITE_URL, "TMNT99");
    expect(qr.size).toBe(41);
    expect(qr.path.length).toBeGreaterThan(0);
  });
});
