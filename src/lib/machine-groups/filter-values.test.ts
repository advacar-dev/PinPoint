import { describe, expect, it } from "vitest";
import {
  automaticTagFilterValue,
  canonicalCollectionFilterValues,
  canonicalTagFilterValues,
  parseTagFilterValue,
} from "./filter-values";

describe("Tag filter values (collections-and-tags §12; machine-views §4.1)", () => {
  it("reads a hand-applied tag by slug and an automatic tag by type and slug", () => {
    expect(parseTagFilterValue("front-room")).toEqual({
      kind: "hand",
      slug: "front-room",
    });
    expect(parseTagFilterValue("type:solid-state")).toEqual({
      kind: "automatic",
      type: "type",
      slug: "solid-state",
    });
  });

  it("names nothing for a malformed slug, an unknown tag type, or no slug", () => {
    expect(parseTagFilterValue("Front Room")).toBeNull();
    expect(parseTagFilterValue("colour:red")).toBeNull();
    expect(parseTagFilterValue("manufacturer:")).toBeNull();
    expect(parseTagFilterValue("manufacturer:a%41b")).toBeNull();
  });

  it("round-trips a manufacturer whose name holds a comma through a URL list", () => {
    const value = automaticTagFilterValue(
      "manufacturer",
      "williams, inc. 100%"
    );
    const list = [value, "front-room"].join(",");
    const parsed = list.split(",").map(parseTagFilterValue);
    expect(parsed).toEqual([
      { kind: "automatic", type: "manufacturer", slug: "williams, inc. 100%" },
      { kind: "hand", slug: "front-room" },
    ]);
  });

  it("puts a selection in one order however it was made, once each", () => {
    expect(
      canonicalTagFilterValues([
        "type:solid-state",
        "front-room",
        "bad value",
        "front-room",
      ])
    ).toEqual(["front-room", "type:solid-state"]);
  });
});

describe("Collection filter values (collections-and-tags 12.4)", () => {
  it("keeps Collection ids only, lower-cased and sorted", () => {
    expect(
      canonicalCollectionFilterValues([
        "BBBBBBBB-2222-4222-8222-222222222222",
        "not-an-id",
        "aaaaaaaa-1111-4111-8111-111111111111",
      ])
    ).toEqual([
      "aaaaaaaa-1111-4111-8111-111111111111",
      "bbbbbbbb-2222-4222-8222-222222222222",
    ]);
  });

  it("reads an empty parameter as no selection", () => {
    expect(canonicalTagFilterValues([""])).toEqual([]);
    expect(canonicalCollectionFilterValues([""])).toEqual([]);
  });
});
