import { describe, expect, it } from "vitest";
import { countedGroupHref, ownerMachinesHref } from "./links";
import { parseMachineViewState } from "./view/state";
import { VALID_MACHINE_PRESENCE_STATUSES } from "./presence";

describe("ownerMachinesHref", () => {
  it("opens the Machines list filtered to the owner and every presence except Removed", () => {
    const url = new URL(ownerMachinesHref("user-1"), "http://localhost");
    expect(url.pathname).toBe("/m");

    const state = parseMachineViewState(url.searchParams, "machines");
    expect(state.owner).toEqual(["user-1"]);
    expect(state.presence).toEqual(
      VALID_MACHINE_PRESENCE_STATUSES.filter((status) => status !== "removed")
    );
  });

  it("keeps the `me` sentinel as the owner", () => {
    const url = new URL(ownerMachinesHref("me"), "http://localhost");
    expect(parseMachineViewState(url.searchParams, "machines").owner).toEqual([
      "me",
    ]);
  });
});

describe("countedGroupHref", () => {
  it("opens the group's page with every presence except Removed", () => {
    const url = new URL(countedGroupHref("/c/abc"), "http://localhost");
    expect(url.pathname).toBe("/c/abc");

    const state = parseMachineViewState(url.searchParams, "collection");
    expect(state.presence).toEqual(
      VALID_MACHINE_PRESENCE_STATUSES.filter((status) => status !== "removed")
    );
  });

  it("keeps an existing query string and fragment", () => {
    const url = new URL(
      countedGroupHref("/c/abc?foo=1#top"),
      "http://localhost"
    );
    expect(url.searchParams.get("foo")).toBe("1");
    expect(url.searchParams.get("presence")).not.toBeNull();
    expect(url.hash).toBe("#top");
  });
});
