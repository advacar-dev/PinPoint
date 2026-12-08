import { describe, expect, it } from "vitest";
import { buildMachineHubUrl } from "./hub-url";

describe("buildMachineHubUrl", () => {
  it("targets the canonical machine hub and marks apron scans", () => {
    expect(buildMachineHubUrl("https://pinpoint.dev", "AFM")).toBe(
      "https://pinpoint.dev/m/AFM/hub?source=apron"
    );
  });

  it("carries no source when none is given (coin-door-stickers §2.3)", () => {
    expect(buildMachineHubUrl("https://pinpoint.dev", "AFM", null)).toBe(
      "https://pinpoint.dev/m/AFM/hub"
    );
  });
});
