import * as Sentry from "@sentry/nextjs";

/**
 * Reports an error that reached an App Router error boundary (error.tsx,
 * global-error.tsx) to Sentry, unless the server already did.
 *
 * Next.js gives an error a `digest` when it was thrown on the server (a Server
 * Component render, a Server Action) and forwarded to the browser with its
 * message removed. The server reported the original error through
 * `onRequestError` in `src/instrumentation.ts`, with its real message and
 * stack, so a second report from the browser only adds a duplicate issue that
 * says "An error occurred in the Server Components render" (PINPOINT-3C).
 * Errors thrown in the browser have no digest and are reported here.
 */
export function captureBoundaryError(
  error: Error & { digest?: string },
  segment?: string
): void {
  if (error.digest) return;

  Sentry.captureException(
    error,
    segment === undefined ? undefined : { contexts: { pinpoint: { segment } } }
  );
}
