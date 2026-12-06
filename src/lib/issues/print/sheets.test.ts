import { describe, expect, it } from "vitest";
import { PRINT_DEFAULTS, type PrintSettings } from "./settings";
import {
  ageBucket,
  buildPrintSplits,
  orderParts,
  previewPages,
  shortDay,
  showsCreatedDate,
  statusMark,
  type PrintIssue,
  type PrintTagType,
} from "./sheets";

const NOW = new Date("2026-12-05T18:00:00Z");
const LOCATION: PrintTagType = { key: "hand-location", name: "Location" };

function issue(id: string, overrides: Partial<PrintIssue> = {}): PrintIssue {
  const [initials = "XX", number = "1"] = id.split("-");
  return {
    id,
    initials,
    number: Number(number),
    title: `Issue ${id}`,
    description: "",
    machine: initials,
    status: "new",
    severity: "minor",
    priority: "medium",
    frequency: "intermittent",
    createdAt: "2026-12-01T18:00:00Z",
    updatedAt: "2026-12-04T18:00:00Z",
    assignee: null,
    reporter: "Alex",
    owner: null,
    presence: "on_the_floor",
    tags: {},
    ...overrides,
  };
}

function settings(patch: Partial<PrintSettings>): PrintSettings {
  return { ...PRINT_DEFAULTS, ...patch };
}

function ids(splits: ReturnType<typeof buildPrintSplits>): string[][][] {
  return splits.map((split) =>
    split.sections.map((section) => section.issues.map((item) => item.id))
  );
}

describe("buildPrintSplits (issues-list 9.10–9.13)", () => {
  it("groups by machine in name order and sorts newest first within each", () => {
    const splits = buildPrintSplits(
      [
        issue("MM-1", {
          machine: "Medieval Madness",
          createdAt: "2026-11-01T18:00:00Z",
        }),
        issue("AFM-1", { machine: "Attack from Mars" }),
        issue("MM-2", {
          machine: "Medieval Madness",
          createdAt: "2026-12-03T18:00:00Z",
        }),
      ],
      PRINT_DEFAULTS,
      [],
      NOW
    );
    expect(splits).toHaveLength(1);
    expect(splits[0]?.title).toBeNull();
    expect(splits[0]?.sections.map((section) => section.heading)).toEqual([
      "Attack from Mars",
      "Medieval Madness",
    ]);
    expect(ids(splits)).toEqual([[["AFM-1"], ["MM-2", "MM-1"]]]);
  });

  it("orders severity groups most severe first, and reverses on request", () => {
    const list = [
      issue("A-1", { severity: "minor" }),
      issue("A-2", { severity: "unplayable" }),
      issue("A-3", { severity: "major" }),
    ];
    const forward = buildPrintSplits(
      list,
      settings({ groupBy: null, sortBy: "severity" }),
      [],
      NOW
    );
    expect(ids(forward)).toEqual([[["A-2", "A-3", "A-1"]]]);
    const reverse = buildPrintSplits(
      list,
      settings({ groupBy: null, sortBy: "severity", reverse: true }),
      [],
      NOW
    );
    expect(ids(reverse)).toEqual([[["A-1", "A-3", "A-2"]]]);
  });

  it("sorts by Issue ID by initials, then number", () => {
    const splits = buildPrintSplits(
      [issue("B-10"), issue("B-2"), issue("A-7")],
      settings({ groupBy: null, sortBy: "id" }),
      [],
      NOW
    );
    expect(ids(splits)).toEqual([[["A-7", "B-2", "B-10"]]]);
  });

  it("groups by a single-choice tag type, machines without a tag last (9.8)", () => {
    const splits = buildPrintSplits(
      [
        issue("A-1", { tags: { [LOCATION.key]: "Front room" } }),
        issue("B-1"),
        issue("C-1", { tags: { [LOCATION.key]: "Back room" } }),
      ],
      settings({ groupBy: "tag", groupTag: LOCATION.key }),
      [LOCATION],
      NOW
    );
    expect(splits[0]?.sections.map((section) => section.heading)).toEqual([
      "Back room",
      "Front room",
      "No Location tag",
    ]);
  });

  it("splits pages by a field, each split titled and counted (9.13, 9.23)", () => {
    const splits = buildPrintSplits(
      [
        issue("A-1", { status: "in_progress" }),
        issue("A-2", { status: "new" }),
        issue("A-3", { status: "new" }),
      ],
      settings({ splitBy: "status", groupBy: null }),
      [],
      NOW
    );
    expect(splits.map((split) => [split.title, split.count])).toEqual([
      ["New", 2],
      ["In Progress", 1],
    ]);
  });

  it("drops the grouping when it repeats the split", () => {
    const splits = buildPrintSplits(
      [issue("A-1"), issue("B-1")],
      settings({ splitBy: "machine", groupBy: "machine" }),
      [],
      NOW
    );
    expect(splits.every((split) => split.sections[0]?.heading === null)).toBe(
      true
    );
  });

  it("keeps one empty split, so an empty list still prints its header (9.18)", () => {
    const splits = buildPrintSplits(
      [],
      settings({ splitBy: "status" }),
      [],
      NOW
    );
    expect(splits).toHaveLength(1);
    expect(splits[0]?.title).toBeNull();
    expect(splits[0]?.count).toBe(0);
  });
});

describe("dates and marks", () => {
  it("buckets ages on the site's calendar (9.9)", () => {
    expect(ageBucket("2026-12-05T15:00:00Z", NOW)).toBe("Today");
    expect(ageBucket("2026-12-04T15:00:00Z", NOW)).toBe("Yesterday");
    expect(ageBucket("2026-11-30T15:00:00Z", NOW)).toBe("This week");
    expect(ageBucket("2026-11-10T15:00:00Z", NOW)).toBe("This month");
    expect(ageBucket("2026-09-01T15:00:00Z", NOW)).toBe("Over a month ago");
  });

  it("shows the year only outside the current one", () => {
    expect(shortDay("2026-12-03T18:00:00Z", NOW)).toBe("Dec 3");
    expect(shortDay("2025-06-03T18:00:00Z", NOW)).toBe("Jun 3, 2025");
  });

  it("marks each status group (9.27)", () => {
    expect(statusMark("confirmed")).toBe("new");
    expect(statusMark("in_progress")).toBe("in_progress");
    expect(statusMark("fixed")).toBe("closed");
  });

  it("shows the Created date only when the order uses it (9.26)", () => {
    expect(showsCreatedDate(PRINT_DEFAULTS)).toBe(true);
    expect(
      showsCreatedDate(settings({ sortBy: "severity", groupBy: "machine" }))
    ).toBe(false);
  });
});

describe("orderParts (9.22)", () => {
  it("names the grouping, the sort with its direction, and the split", () => {
    expect(
      orderParts(settings({ splitBy: "status", reverse: true }), [])
    ).toEqual([
      { name: "Grouped by", value: "Machine" },
      { name: "Sorted by", value: "Created, oldest first" },
      { name: "Pages split by", value: "Status" },
    ]);
  });
});

describe("previewPages (9.19)", () => {
  it("starts each split on its own page and repeats group headings", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      issue(`A-${index + 1}`, { machine: "Alpha" })
    );
    const splits = buildPrintSplits(many, PRINT_DEFAULTS, [], NOW);
    const pages = previewPages(splits, PRINT_DEFAULTS);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]?.isStart).toBe(true);
    expect(pages.slice(1).every((page) => !page.isStart)).toBe(true);
    expect(pages.every((page) => page.sections[0]?.heading === "Alpha")).toBe(
      true
    );
    expect(
      pages.flatMap((page) => page.sections.flatMap((s) => s.issues)).length
    ).toBe(30);
  });
});
