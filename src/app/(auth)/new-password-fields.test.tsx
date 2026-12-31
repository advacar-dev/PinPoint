import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { NewPasswordFields } from "./new-password-fields";

describe("NewPasswordFields", () => {
  it.each([
    ["Password123!", /passwords match/i],
    ["Different!", /passwords do not match/i],
  ])("says whether the confirmation %s matches", async (confirmation, hint) => {
    const user = userEvent.setup();
    render(<NewPasswordFields label="Password" />);

    await user.type(screen.getByLabelText(/^password\b/i), "Password123!");
    await user.type(screen.getByLabelText(/confirm password/i), confirmation);

    expect(screen.getByText(hint)).toBeInTheDocument();
  });
});
