/**
 * Sticker print defaults (coin-door-stickers §4.11, §4.15–§4.17): the
 * Options a signed-in person saves, and the page opens with. Only the
 * Options are saved, never filters, machines, or owner line choices.
 */

import { z } from "zod";

export interface StickerOptions {
  /** Fill empty positions with spares. */
  spares: boolean;
  /** Show owner. */
  showOwner: boolean;
}

/** The Options before a person saves any (§4.11): both on. */
export const STICKER_DEFAULTS: StickerOptions = {
  spares: true,
  showOwner: true,
};

export const stickerOptionsSchema = z.object({
  spares: z.boolean(),
  showOwner: z.boolean(),
});

/**
 * Sticker Options from a stored default. Each Option that is missing or not
 * a boolean, as in a value saved before an Option existed, falls back to
 * §4.11's default; a value that is not an object holds no defaults.
 */
export function parseStickerOptions(value: unknown): StickerOptions | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const option = (key: keyof StickerOptions): boolean => {
    const stored: unknown = Reflect.get(value, key);
    return typeof stored === "boolean" ? stored : STICKER_DEFAULTS[key];
  };
  return { spares: option("spares"), showOwner: option("showOwner") };
}

export function sameStickerOptions(
  a: StickerOptions,
  b: StickerOptions
): boolean {
  return a.spares === b.spares && a.showOwner === b.showOwner;
}
