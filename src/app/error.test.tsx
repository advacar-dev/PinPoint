import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as Sentry from "@sentry/nextjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ErrorPage from "./error";

// Mock Sentry to avoid side effects in tests
vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));

describe("ErrorPage", () => {
  const baseError = Object.assign(new Error("Test failure"), {
    digest: undefined as string | undefined,
  });

  beforeEach(() => {
    vi.mocked(Sentry.captureException).mockClear();
  });

  it("reports an error thrown in the browser to Sentry", () => {
    render(<ErrorPage error={baseError} reset={vi.fn()} />);

    expect(Sentry.captureException).toHaveBeenCalledOnce();
    expect(vi.mocked(Sentry.captureException).mock.calls[0]?.[0]).toBe(
      baseError
    );
  });

  // A digest means the server threw it and onRequestError already reported
  // it with the real message (PINPOINT-3C was the browser's duplicate).
  it("does not report a server error that carries a digest", () => {
    const serverError = Object.assign(new Error("Server error"), {
      digest: "abc123",
    });

    render(<ErrorPage error={serverError} reset={vi.fn()} />);

    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("renders 500 heading and description", () => {
    render(<ErrorPage error={baseError} reset={vi.fn()} />);

    expect(screen.getByText("500")).toBeInTheDocument();
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(
      screen.getByText(
        "An unexpected error occurred. Please try again or return to the home page."
      )
    ).toBeInTheDocument();
  });

  it("calls reset when Try Again is clicked", async () => {
    const reset = vi.fn();
    const user = userEvent.setup();

    render(<ErrorPage error={baseError} reset={reset} />);

    await user.click(screen.getByRole("button", { name: /try again/i }));

    expect(reset).toHaveBeenCalledOnce();
  });

  it("renders Go Home link", () => {
    render(<ErrorPage error={baseError} reset={vi.fn()} />);

    const homeLink = screen.getByRole("link", { name: /go home/i });
    expect(homeLink).toHaveAttribute("href", "/");
  });

  it("shows digest when provided", () => {
    const errorWithDigest = Object.assign(new Error("Server error"), {
      digest: "abc123",
    });

    render(<ErrorPage error={errorWithDigest} reset={vi.fn()} />);

    expect(screen.getByText("Error ID: abc123")).toBeInTheDocument();
  });

  it("does not show digest section when digest is absent", () => {
    render(<ErrorPage error={baseError} reset={vi.fn()} />);

    expect(screen.queryByText(/Error ID:/)).not.toBeInTheDocument();
  });
});
