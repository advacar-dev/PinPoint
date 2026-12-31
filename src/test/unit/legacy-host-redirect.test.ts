import {
  getRedirectUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { describe, expect, it } from "vitest";

// Relative: `~/` only reaches src/, and the config sits at the repo root.
import config from "../../../next.config";

const respond = (url: string) =>
  unstable_getResponseFromNextConfig({
    url,
    nextConfig: config(PHASE_PRODUCTION_SERVER),
  });

describe("old Vercel address", () => {
  it.each([
    ["/", "/"],
    ["/robots.txt", "/robots.txt"],
    ["/m/AFM/i/12?from=qr", "/m/AFM/i/12?from=qr"],
  ])("permanently redirects %s to the real domain", async (from, to) => {
    const response = await respond(
      `https://pinpoint-tracker.vercel.app${from}`
    );

    expect(response.status).toBe(308);
    expect(getRedirectUrl(response)).toBe(
      `https://pinpoint.austinpinballcollective.org${to}`
    );
  });

  it.each([
    "https://pinpoint.austinpinballcollective.org/m/AFM",
    "https://pin-point-abc123-advacar.vercel.app/api/cron/refresh-opdb",
    "http://localhost:3000/m/AFM",
  ])("leaves %s alone", async (url) => {
    expect(getRedirectUrl(await respond(url))).toBeNull();
  });
});
