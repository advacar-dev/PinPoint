import { describe, expect, it } from "vitest";
import { isInAppBrowser } from "./in-app-browser";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9";

describe("isInAppBrowser", () => {
  it.each([
    ["iOS web view", `${IPHONE} Mobile/15E148`],
    ["Facebook on iOS", `${IPHONE} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]`],
    [
      "Instagram on iOS",
      `${IPHONE} Mobile/15E148 Safari/604.1 Instagram 380.0 (iPhone16,1)`,
    ],
    [
      "Android web view",
      `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36`,
    ],
  ])("is true for %s", (_name, userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(true);
  });

  it.each([
    ["Safari on iPhone", `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`],
    ["Chrome on iPhone", `${IPHONE} CriOS/140.0 Mobile/15E148 Safari/604.1`],
    [
      "Chrome on Android",
      `${ANDROID}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36`,
    ],
    [
      "Safari on a Mac",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
    ],
    ["a missing user agent", null],
  ])("is false for %s", (_name, userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(false);
  });
});
