import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ListTable, type ListTableColumn } from "./ListTable";
import type { ListSortModel } from "./types";

interface Row {
  id: string;
  name: string;
  count: number;
}

const ROWS: Row[] = [
  { id: "a", name: "Ada", count: 3 },
  { id: "b", name: "Bea", count: 0 },
];

const COLUMNS: ListTableColumn<Row>[] = [
  { key: "name", header: "Name", sortField: "name", cell: (row) => row.name },
  {
    key: "count",
    header: "Count",
    sortField: "count",
    dropBelow: 880,
    cell: (row) => row.count,
  },
  { key: "note", header: "Note", cell: () => "—" },
];

function sortModel(onChange: ListSortModel["onChange"]): ListSortModel {
  return {
    fields: [
      { value: "name", label: "Name" },
      { value: "count", label: "Count" },
    ],
    field: "name",
    dir: "asc",
    label: "Name, A–Z",
    directionLabels: () => ({ asc: "Ascending", desc: "Descending" }),
    preferredDirection: (field) => (field === "count" ? "desc" : "asc"),
    onChange,
  };
}

function renderTable(onChange = vi.fn()): ReturnType<typeof vi.fn> {
  render(
    <ListTable
      label="People"
      columns={COLUMNS}
      rows={ROWS}
      rowKey={(row) => row.id}
      sort={sortModel(onChange)}
      actions={(row) => <button type="button">{row.name} actions</button>}
      phoneRow={(row) => <li key={row.id}>{row.name} phone</li>}
    />
  );
  return onChange;
}

/** The Table Row Layout (list-views §6.5–§6.7, §8.25, §12.7). */
describe("ListTable", () => {
  it("is a table with column headers, an Actions column, and one line per record (§6.5, §6.6, §12.7)", () => {
    renderTable();
    const table = screen.getByRole("table", { name: "People" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent)
    ).toEqual(["Name", "Count", "Note", "Actions"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(
      within(table).getByRole("button", { name: "Bea actions" })
    ).toBeInTheDocument();
  });

  it("marks the sorted column and sorts from its header (§6.7)", async () => {
    const onChange = renderTable();
    expect(screen.getByRole("columnheader", { name: "Name" })).toHaveAttribute(
      "aria-sort",
      "ascending"
    );
    expect(
      screen.getByRole("columnheader", { name: "Count" })
    ).not.toHaveAttribute("aria-sort");
    expect(
      within(screen.getByRole("columnheader", { name: "Note" })).queryByRole(
        "button"
      )
    ).not.toBeInTheDocument();

    // The sorted column reverses; another starts in its preferred direction.
    await userEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(onChange).toHaveBeenLastCalledWith("name", "desc");
    await userEvent.click(screen.getByRole("button", { name: "Count" }));
    expect(onChange).toHaveBeenLastCalledWith("count", "desc");
  });

  it("drops a column below its width on the table's own container (§8.25)", () => {
    renderTable();
    const count = screen.getByRole("columnheader", { name: "Count" });
    expect(count).toHaveClass("@max-[880px]:hidden");
    expect(count.closest(".\\@container")).not.toBeNull();
  });

  it("lists the host's phone rows for below md (§7.13)", () => {
    renderTable();
    const list = screen.getByRole("list", { name: "People" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });
});
