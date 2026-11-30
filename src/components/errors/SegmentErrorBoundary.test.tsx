/**
 * RTL tests for the shared route-segment error boundary UI (PP-hie).
 *
 * Per Tim's 2026-05-15 re-scope of PP-hie, the "Try Again" (reset) and
 * recovery-link interactions on route-segment error boundaries are a class-H
 * (UI-state) concern whose cheapest layer is RTL, not E2E. Next.js `error.tsx`
 * components are not React catching boundaries themselves — the framework
 * passes the caught `error` and the `reset` callback in as props — so the
 * faithful RTL trigger is a synthetic `Error` prop, matching the existing
 * precedent in src/app/error.test.tsx and src/app/(app)/report/error.test.tsx.
 *
 * Two layers are covered:
 *  1. SegmentErrorBoundary — the shared presentational component: heading,
 *     custom messaging, Try Again → reset, recovery link, digest display, and
 *     per-segment Sentry capture (the only asserted effect of `segment`).
 *  2. The 7 segment `error.tsx` wrappers — each must wire its own context,
 *     recovery label, and recovery href, and keep both clickable elements
 *     working. A parameterized sweep catches a mis-wired backHref/label in any
 *     one of them.
 */

import type React from "react";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

import * as Sentry from "@sentry/nextjs";

import { SegmentErrorBoundary } from "./SegmentErrorBoundary";

import AppErrorPage from "~/app/(app)/error";
import AdminErrorPage from "~/app/(app)/admin/error";
import IssuesErrorPage from "~/app/(app)/issues/error";
import MachinesErrorPage from "~/app/(app)/m/error";
import SettingsErrorPage from "~/app/(app)/settings/error";
import AuthErrorPage from "~/app/(auth)/error";
import SiteErrorPage from "~/app/(site)/error";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const captureException = vi.mocked(Sentry.captureException);

/** Error without a digest (the common client-side case). */
function errorWithoutDigest(): Error & { digest?: string } {
  return Object.assign(new Error("Boom"), {
    digest: undefined as string | undefined,
  });
}

/** Error carrying a Next.js production digest. */
function errorWithDigest(digest: string): Error & { digest?: string } {
  return Object.assign(new Error("Boom"), { digest });
}

let consoleErrorSpy: MockInstance;

beforeEach(() => {
  vi.clearAllMocks();
  // The boundary logs via console.error in its capture effect; silence it so
  // test output stays clean. The logging itself is an implementation detail and
  // is intentionally not asserted.
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
});

describe("SegmentErrorBoundary", () => {
  function renderBoundary(
    overrides: Partial<React.ComponentProps<typeof SegmentErrorBoundary>> = {}
  ): void {
    render(
      <SegmentErrorBoundary
        error={overrides.error ?? errorWithoutDigest()}
        reset={overrides.reset ?? vi.fn()}
        segment={overrides.segment ?? "machines"}
        context={overrides.context ?? "loading machines"}
        backLabel={overrides.backLabel ?? "Back to Machines"}
        backHref={overrides.backHref ?? "/m"}
      />
    );
  }

  it("renders the heading with the segment context", () => {
    renderBoundary({ context: "loading machines" });

    expect(
      screen.getByRole("heading", {
        name: "Something went wrong while loading machines",
      })
    ).toBeInTheDocument();
  });

  it("renders the generic recovery messaging", () => {
    renderBoundary();

    expect(
      screen.getByText(
        "An unexpected error occurred. You can try again or navigate away to recover."
      )
    ).toBeInTheDocument();
  });

  it("calls reset when Try Again is clicked", async () => {
    const reset = vi.fn();
    const user = userEvent.setup();

    renderBoundary({ reset });
    await user.click(screen.getByRole("button", { name: /try again/i }));

    expect(reset).toHaveBeenCalledOnce();
  });

  it("renders the recovery link with the given label and href", () => {
    renderBoundary({ backLabel: "Back to Machines", backHref: "/m" });

    const link = screen.getByRole("link", { name: "Back to Machines" });
    expect(link).toHaveAttribute("href", "/m");
  });

  it("shows the Error ID when a digest is present", () => {
    renderBoundary({ error: errorWithDigest("abc123") });

    expect(screen.getByText("Error ID: abc123")).toBeInTheDocument();
  });

  it("omits the Error ID when no digest is present", () => {
    renderBoundary({ error: errorWithoutDigest() });

    expect(screen.queryByText(/Error ID:/)).not.toBeInTheDocument();
  });

  it("captures the error to Sentry tagged with the segment and digest", () => {
    const error = errorWithDigest("deadbeef");
    renderBoundary({ error, segment: "issues" });

    expect(captureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        contexts: {
          pinpoint: { segment: "issues", digest: "deadbeef" },
        },
      })
    );
  });
});

describe("route-segment error.tsx wrappers", () => {
  const wrappers: readonly {
    name: string;
    Component: React.ComponentType<{
      error: Error & { digest?: string };
      reset: () => void;
    }>;
    segment: string;
    context: string;
    backLabel: string;
    backHref: string;
  }[] = [
    {
      name: "app",
      Component: AppErrorPage,
      segment: "app",
      context: "loading the page",
      backLabel: "Back to Dashboard",
      backHref: "/dashboard",
    },
    {
      name: "auth",
      Component: AuthErrorPage,
      segment: "auth",
      context: "signing you in",
      backLabel: "Back to Login",
      backHref: "/login",
    },
    {
      name: "site",
      Component: SiteErrorPage,
      segment: "site",
      context: "loading this page",
      backLabel: "Back to Home",
      backHref: "/",
    },
    {
      name: "admin",
      Component: AdminErrorPage,
      segment: "admin",
      context: "loading the admin section",
      backLabel: "Back to Admin",
      backHref: "/admin",
    },
    {
      name: "issues",
      Component: IssuesErrorPage,
      segment: "issues",
      context: "loading issues",
      backLabel: "Back to Issues",
      backHref: "/issues",
    },
    {
      name: "machines",
      Component: MachinesErrorPage,
      segment: "machines",
      context: "loading machines",
      backLabel: "Back to Machines",
      backHref: "/m",
    },
    {
      name: "settings",
      Component: SettingsErrorPage,
      segment: "settings",
      context: "loading settings",
      backLabel: "Back to Settings",
      backHref: "/settings",
    },
  ];

  it.each(wrappers)(
    "$name wires its segment, context, recovery link, and Try Again",
    async ({ Component, segment, context, backLabel, backHref }) => {
      const reset = vi.fn();
      const user = userEvent.setup();

      render(<Component error={errorWithoutDigest()} reset={reset} />);

      expect(
        screen.getByRole("heading", {
          name: `Something went wrong while ${context}`,
        })
      ).toBeInTheDocument();

      const link = screen.getByRole("link", { name: backLabel });
      expect(link).toHaveAttribute("href", backHref);

      // `segment` is not rendered — its only observable effect is the Sentry
      // tag, so assert the wrapper forwards its own segment constant. Guards the
      // copy-paste slip of one wrapper carrying another's segment.
      expect(captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          contexts: expect.objectContaining({
            pinpoint: expect.objectContaining({ segment }),
          }),
        })
      );

      await user.click(screen.getByRole("button", { name: /try again/i }));
      expect(reset).toHaveBeenCalledOnce();
    }
  );
});
