import { describe, expect, it } from "vitest";
import { USER_VIEW_PRESET } from "./config";
import {
  hasUserViewConfiguration,
  normalizeUserViewSavedState,
  parseUserViewState,
  serializeUserViewState,
} from "./state";

describe("User View URL state (users-list §9)", () => {
  it("opens the Page Preset with no parameters: last name A to Z", () => {
    expect(parseUserViewState(new URLSearchParams())).toEqual(USER_VIEW_PRESET);
    expect(serializeUserViewState(USER_VIEW_PRESET).toString()).toBe("");
  });

  it("ignores invalid values and keeps valid ones in canonical order (list-views §9.3)", () => {
    const state = parseUserViewState(
      new URLSearchParams(
        "role=member,owner,admin&status=gone&machines=none&sort=email&page=-2&pageSize=7"
      )
    );
    expect(state).toMatchObject({
      role: ["admin", "member"],
      status: [],
      machines: ["none"],
      sort: "lastName",
      dir: "asc",
      page: 1,
      pageSize: USER_VIEW_PRESET.pageSize,
    });
  });

  it("gives a newly chosen sort its preferred direction (list-views §6.7)", () => {
    expect(
      parseUserViewState(new URLSearchParams("sort=machines"))
    ).toMatchObject({ sort: "machines", dir: "desc" });
  });

  it("round-trips a configured view", () => {
    const params = new URLSearchParams(
      "q=ada&role=admin,technician&status=invited&machines=some&sort=lastSeen&dir=asc&page=2&pageSize=50&view=staff"
    );
    const state = parseUserViewState(params);
    expect(serializeUserViewState(state, "staff").toString()).toBe(
      params.toString()
    );
  });

  it("treats only `page` as carrying no configuration (list-views §10.10)", () => {
    expect(hasUserViewConfiguration(new URLSearchParams("page=3"))).toBe(false);
    expect(hasUserViewConfiguration(new URLSearchParams("role=admin"))).toBe(
      true
    );
  });

  it("re-validates a stored configuration as it reads it (list-views §10.14)", () => {
    expect(
      normalizeUserViewSavedState({ role: ["guest", "nope"], sort: 5 })
    ).toMatchObject({ role: ["guest"], sort: "lastName" });
  });
});
