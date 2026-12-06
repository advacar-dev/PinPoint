import { describe, expect, it } from "vitest";
import type { ProseMirrorDoc, ProseMirrorNode } from "~/lib/tiptap/types";
import { MAX_PRINT_DESCRIPTION, printDescription } from "./description";

const paragraph = (text?: string): ProseMirrorNode =>
  text === undefined
    ? { type: "paragraph" }
    : { type: "paragraph", content: [{ type: "text", text }] };

describe("printDescription (issues-list 9.29)", () => {
  it("prints every paragraph, past a leading empty one", () => {
    const doc: ProseMirrorDoc = {
      type: "doc",
      content: [
        paragraph(),
        paragraph("Left flipper is weak."),
        paragraph(),
        paragraph("Coil sleeve looks worn."),
      ],
    };
    expect(printDescription(doc)).toBe(
      "Left flipper is weak.\nCoil sleeve looks worn."
    );
  });

  it("puts each list item on its own line", () => {
    const doc: ProseMirrorDoc = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph("Check the EOS switch")] },
            { type: "listItem", content: [paragraph("Replace the sleeve")] },
          ],
        },
      ],
    };
    expect(printDescription(doc)).toBe(
      "Check the EOS switch\nReplace the sleeve"
    );
  });

  it("names mentions by their labels", () => {
    const doc: ProseMirrorDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Ask " },
            { type: "mention", attrs: { id: "u1", label: "Tim" } },
          ],
        },
      ],
    };
    expect(printDescription(doc)).toBe("Ask @Tim");
  });

  it("prints nothing for an empty or missing description", () => {
    expect(printDescription({ type: "doc", content: [paragraph()] })).toBe("");
    expect(printDescription(null)).toBe("");
    expect(printDescription("  Plain text  ")).toBe("Plain text");
  });
  it("sends only the three lines the sheet shows, marking the cut", () => {
    const doc: ProseMirrorDoc = {
      type: "doc",
      content: ["One", "Two", "Three", "Four"].map((text) => paragraph(text)),
    };
    expect(printDescription(doc)).toBe("One\nTwo\nThree…");
  });

  it("caps a long description's length, marking the cut", () => {
    const doc: ProseMirrorDoc = {
      type: "doc",
      content: [paragraph("x".repeat(MAX_PRINT_DESCRIPTION * 3))],
    };
    const printed = printDescription(doc);
    expect(printed).toHaveLength(MAX_PRINT_DESCRIPTION + 1);
    expect(printed.endsWith("…")).toBe(true);
  });
});
