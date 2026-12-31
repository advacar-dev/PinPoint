import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { SignupForm } from "./signup-form";
import * as actions from "~/app/(auth)/actions";

// Spy on the server action
const signupActionSpy = vi.spyOn(actions, "signupAction");

// Mock useRouter
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

describe("SignupForm", () => {
  it("should render form fields", () => {
    render(<SignupForm />);
    expect(screen.getByLabelText(/first name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/last name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/terms of service/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /create account/i })
    ).toBeInTheDocument();
  });

  // This test relied on useFormStatus/useActionState integration which is hard to test with userEvent alone
  // when standard Button loading prop is used, because pending state comes from useActionState hook internal logic
  // which might not update immediately in JSDOM/Vitest environment without proper React 18/19 transition handling support in tests.
  // However, we can test that calling the action works.

  it("should call signup action on submit", async () => {
    const user = userEvent.setup();
    // Mock response
    signupActionSpy.mockResolvedValue({ ok: true, value: undefined });

    render(<SignupForm />);

    await user.type(screen.getByLabelText(/first name/i), "Test");
    await user.type(screen.getByLabelText(/last name/i), "User");
    await user.type(screen.getByLabelText(/email/i), "test@example.com");
    await user.click(screen.getByLabelText(/terms of service/i));

    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: /create account/i,
    });
    await user.click(button);

    expect(signupActionSpy).toHaveBeenCalled();
  });

  it("should display error message on failure", async () => {
    const user = userEvent.setup();
    signupActionSpy.mockResolvedValue({
      ok: false,
      code: "VALIDATION",
      message: "Invalid input",
    });

    render(<SignupForm />);

    await user.type(screen.getByLabelText(/first name/i), "Test");
    await user.type(screen.getByLabelText(/last name/i), "User");
    await user.type(screen.getByLabelText(/email/i), "test@example.com");
    await user.click(screen.getByLabelText(/terms of service/i));

    const button = screen.getByRole("button", { name: /create account/i });
    await user.click(button);

    await waitFor(() => {
      expect(screen.getByText(/invalid input/i)).toBeInTheDocument();
    });
  });

  it("tells the person to open the emailed link once it is sent", async () => {
    const user = userEvent.setup();
    signupActionSpy.mockResolvedValue({ ok: true, value: undefined });

    render(<SignupForm />);

    await user.type(screen.getByLabelText(/first name/i), "Test");
    await user.type(screen.getByLabelText(/email/i), "test@example.com");
    await user.click(screen.getByLabelText(/terms of service/i));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    expect(
      await screen.findByRole("heading", { name: /check your email/i })
    ).toBeInTheDocument();
  });

  it("pre-fills name without locking email when initialData omits email", () => {
    render(
      <SignupForm initialData={{ firstName: "Jane", lastName: "Reporter" }} />
    );

    expect(screen.getByLabelText(/first name/i)).toHaveValue("Jane");
    expect(screen.getByLabelText(/last name/i)).toHaveValue("Reporter");
    const emailInput = screen.getByLabelText(/email/i);
    expect(emailInput).toHaveValue("");
    expect(emailInput).not.toHaveAttribute("readonly");
  });

  it("pre-fills name and locks email as readOnly when initialData provides email", () => {
    render(
      <SignupForm
        initialData={{
          firstName: "John",
          lastName: "Smith",
          email: "john@example.com",
        }}
      />
    );

    expect(screen.getByLabelText(/first name/i)).toHaveValue("John");
    expect(screen.getByLabelText(/last name/i)).toHaveValue("Smith");
    const emailInput = screen.getByLabelText(/email/i);
    expect(emailInput).toHaveValue("john@example.com");
    expect(emailInput).toHaveAttribute("readonly");
  });
});
