import { describe, it, expect, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("~/lib/logger", () => ({ log: { warn } }));

import { parseEventPeople } from "~/lib/timeline/event-people";

const person = {
  role: "to_owner",
  userId: "u1",
  invitedId: null,
  userName: "Tim Froehlich",
  invitedName: null,
};

describe("parseEventPeople", () => {
  it("reads a parsed list", () => {
    expect(parseEventPeople([person])).toEqual([person]);
  });

  it("reads the same list delivered as JSON text", () => {
    expect(parseEventPeople(JSON.stringify([person]))).toEqual([person]);
  });

  it("drops a malformed entry and keeps the rest", () => {
    expect(parseEventPeople([{ role: 1 }, person, null])).toEqual([person]);
  });

  it("returns nothing for a non-list", () => {
    expect(parseEventPeople(null)).toEqual([]);
    expect(parseEventPeople({ role: "to_owner" })).toEqual([]);
  });

  it("returns nothing and warns when the text is not valid JSON", () => {
    warn.mockClear();
    expect(parseEventPeople('[{"role":')).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
