import * as Sentry from "@sentry/nextjs";

import {
  SENTRY_PRIVACY_OPTIONS,
  sentryEnvironmentOption,
} from "~/lib/observability/sentry-policy";

// Browser Sentry. Next.js runs this file after the HTML loads and before React
// hydrates, so errors thrown during hydration and the first render are
// captured. `withSentryConfig` also injects its build-time values (the
// `/monitoring` tunnel route, the route manifest) into this file only.
Sentry.init({
  ...(process.env["NEXT_PUBLIC_SENTRY_DSN"] && {
    dsn: process.env["NEXT_PUBLIC_SENTRY_DSN"],
  }),
  tracesSampleRate: 0.1, // Sample 10% of transactions in production
  ...sentryEnvironmentOption(process.env["NEXT_PUBLIC_VERCEL_ENV"]),
  ...SENTRY_PRIVACY_OPTIONS,
  integrations: [
    // The header's Feedback menu (FeedbackWidget) opens this integration's
    // form through Sentry.getFeedback(); autoInject: false keeps Sentry's own
    // floating button off the page.
    Sentry.feedbackIntegration({
      colorScheme: "system",
      autoInject: false,
    }),
  ],
});

// Starts a navigation span for each App Router transition.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
