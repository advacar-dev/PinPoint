/**
 * The production deployment's addresses. Kept free of imports because
 * next.config.ts loads it before the tsconfig path aliases exist.
 */

/**
 * The production deployment's address, for what must reach the live site
 * from any deployment: a coin door sticker printed from a preview or a local
 * build still scans to production (coin-door-stickers §2.3).
 */
export const PRODUCTION_SITE_URL =
  "https://pinpoint.austinpinballcollective.org";

/**
 * The project's original Vercel address. It still points at production, so
 * next.config.ts redirects it to PRODUCTION_SITE_URL; otherwise crawlers fetch
 * the whole site a second time under this name.
 */
export const LEGACY_PRODUCTION_HOST = "pinpoint-tracker.vercel.app";
