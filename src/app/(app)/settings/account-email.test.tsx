import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { AccountEmail } from "./account-email";

describe("AccountEmail", () => {
  it("shows the email read-only (CORE-SEC-007: own settings)", () => {
    render(<AccountEmail email="member@test.com" />);
    expect(screen.getByTestId("account-email")).toHaveTextContent(
      "member@test.com"
    );
  });
});
