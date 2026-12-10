import { describe, expect, it } from "vitest";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import { parseIssueViewState } from "~/lib/issues/view/state";
import {
  issuePrintQuery,
  NO_PRINT_FILTERS,
  parseIssuePrintQuery,
  printFiltersQuery,
} from "./query";
import { PRINT_DEFAULTS } from "./settings";

function parse(query: string): ReturnType<typeof parseIssuePrintQuery> {
  return parseIssuePrintQuery(new URLSearchParams(query));
}

describe("Print issues' address (issues-list 9.2–9.5)", () => {
  it("9.3: opens with the list's own search and filters as the print filters, sort and paging left out", () => {
    const query = parse("q=ramp&severity=major&sort=created&dir=asc&page=2");
    expect(query.filtersQuery).toBeNull();
    expect(query.filterParams.toString()).toBe("q=ramp&severity=major");
    expect(query.settings).toBeNull();
  });

  it("9.2: keeps the list's own query for Cancel, page and view included", () => {
    const query = parse(
      `severity=major&page=2&view=v1&filters=status%3Dall&print=${encodeURIComponent(JSON.stringify(PRINT_DEFAULTS))}`
    );
    expect(query.listQuery).toBe("severity=major&page=2&view=v1");
    expect(query.settings).toEqual(PRINT_DEFAULTS);
  });

  it("9.5: print filters, once changed, replace the list's rather than narrowing them", () => {
    const query = parse("severity=major&filters=status%3Dall");
    expect(query.filtersQuery).toBe("status=all");
    expect(parseIssueViewState(query.filterParams)).toMatchObject({
      severity: [],
      status: [],
    });
  });

  it("encodes print filters as the list encodes its own, every filter removed included", () => {
    expect(printFiltersQuery({ ...ISSUE_VIEW_PRESET, page: 3 })).toBe("");
    const none = printFiltersQuery(NO_PRINT_FILTERS);
    expect(none).toBe("status=all&presence=all");
    expect(parseIssueViewState(new URLSearchParams(none))).toEqual(
      NO_PRINT_FILTERS
    );
  });

  it("writes the list's query first, then the print filters and settings", () => {
    const address = new URLSearchParams(
      issuePrintQuery({
        listQuery: "severity=major&page=2",
        filtersQuery: "",
        settings: PRINT_DEFAULTS,
      })
    );
    expect([...address.keys()]).toEqual([
      "severity",
      "page",
      "filters",
      "print",
    ]);
    // An empty print filters query still says they changed: the Page Preset.
    expect(parse(address.toString()).filtersQuery).toBe("");
  });
});
