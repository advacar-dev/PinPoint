import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { RepairDocument } from "~/lib/repair-documents/types";
import { RepairDocuments } from "./RepairDocuments";

const documents = (count: number): RepairDocument[] =>
  Array.from({ length: count }, (_, i) => ({
    fileId: `fil_${String(i + 1)}`,
    name: `Document ${String(i + 1)}`,
    kind: "manual",
    format: "pdf",
    sizeBytes: 1_057_462,
  }));

const links = (): HTMLElement[] =>
  screen.getAllByRole("link", { name: /^Document/ });

describe("RepairDocuments", () => {
  it("renders nothing without documents (spec 3.5)", () => {
    const { container } = render(
      <RepairDocuments documents={[]} machineInitials="GDZ" />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows up to four with no control, each opening in a new tab (spec 3.4, 4.1)", () => {
    render(<RepairDocuments documents={documents(4)} machineInitials="GDZ" />);
    expect(links()).toHaveLength(4);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(links()[0]).toHaveAttribute("href", "/m/GDZ/documents/fil_1");
    expect(links()[0]).toHaveAttribute("target", "_blank");
  });

  it("shows the rest in place and moves focus to the first of them (spec 3.4)", async () => {
    render(<RepairDocuments documents={documents(6)} machineInitials="GDZ" />);
    expect(links()).toHaveLength(4);
    await userEvent.click(screen.getByRole("button", { name: "Show all 6" }));
    expect(links()).toHaveLength(6);
    expect(links()[4]).toHaveFocus();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
