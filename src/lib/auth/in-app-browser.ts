/**
 * Browsers built into other apps (Facebook, Instagram, mail clients). Google
 * refuses to sign anyone in from one, so PinPoint says so instead of sending
 * them to Google's error page (accounts spec 3.11).
 */
const IN_APP_MARKERS = [
  /; wv\)/, // Android WebView
  /\bFB(?:AN|AV)\b/, // Facebook and Messenger
  /\b(?:Instagram|Line|Snapchat|Pinterest|LinkedInApp|Twitter for iPhone)\b/,
];

/** iOS web views name WebKit but leave out the "Safari/" every browser sends. */
const IOS_WEB_VIEW = /\b(?:iPhone|iPad|iPod)\b(?!.*Safari\/).*AppleWebKit/;

export function isInAppBrowser(userAgent: string | null): boolean {
  if (userAgent === null) return false;
  return (
    IOS_WEB_VIEW.test(userAgent) ||
    IN_APP_MARKERS.some((marker) => marker.test(userAgent))
  );
}
