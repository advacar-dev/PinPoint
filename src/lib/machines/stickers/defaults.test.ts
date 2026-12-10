import { describe, expect, it } from "vitest";
import {
  parseStickerOptions,
  sameStickerOptions,
  STICKER_DEFAULTS,
} from "./defaults";

describe("parseStickerOptions (coin-door-stickers §4.15)", () => {
  it("reads saved Options", () => {
    expect(parseStickerOptions({ spares: false, showOwner: true })).toEqual({
      spares: false,
      showOwner: true,
    });
  });

  it("falls back to §4.11's default for an Option missing or of the wrong type", () => {
    expect(parseStickerOptions({ spares: false })).toEqual({
      spares: false,
      showOwner: true,
    });
    expect(
      parseStickerOptions({ spares: "no", showOwner: false, retired: 1 })
    ).toEqual({ spares: true, showOwner: false });
  });

  it("holds no defaults for a value that is not an object", () => {
    for (const value of [null, "spares", 3, true, [false, false]]) {
      expect(parseStickerOptions(value)).toBeNull();
    }
  });
});

describe("sameStickerOptions", () => {
  it("compares every Option", () => {
    expect(sameStickerOptions(STICKER_DEFAULTS, { ...STICKER_DEFAULTS })).toBe(
      true
    );
    expect(
      sameStickerOptions(STICKER_DEFAULTS, {
        ...STICKER_DEFAULTS,
        showOwner: false,
      })
    ).toBe(false);
  });
});
