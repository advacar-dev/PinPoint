import { qrSvgPath } from "~/lib/machines/apron-qr";
import { buildMachineHubUrl } from "~/lib/machines/hub-url";

/**
 * The sticker's QR code (coin-door-stickers §2.2, §2.3): high error
 * correction, so the APC logo can cover its middle, at a fixed version 6
 * (41 modules), so the logo's knockout is always the same share of it.
 */
export const STICKER_QR_VERSION = 6;
/** White modules around the code, inside the sticker's white square. */
export const STICKER_QR_QUIET_ZONE = 3;
/**
 * The white knockout under the logo, in modules. Larger hurt decoding in
 * print tests.
 */
export const STICKER_QR_LOGO_MODULES = 15;

export interface StickerQr {
  /** The machine's scan hub at the production address, with no source. */
  url: string;
  /** Modules per side, quiet zone not included. */
  size: number;
  path: string;
}

export function stickerQr(siteUrl: string, initials: string): StickerQr {
  const url = buildMachineHubUrl(siteUrl, initials, null);
  const { size, path } = qrSvgPath(url, {
    errorCorrectionLevel: "H",
    version: STICKER_QR_VERSION,
  });
  return { url, size, path };
}
