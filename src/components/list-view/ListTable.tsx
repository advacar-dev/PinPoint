"use client";

import type * as React from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { cn } from "~/lib/utils";
import { ListRows } from "./ListRow";
import type { ListSortModel } from "./types";

/*
 * The Table Row Layout (list-views §1, §6.5–§6.7, §7.13, §8.25): one line
 * per record under a row of column headers, on desktop; below md the host's
 * Two-Line Rows instead. The host names the columns, their order, which
 * headers sort, and the order columns drop in when the table runs out of
 * room. List View knows nothing about the records.
 */

/**
 * The list-box widths, in px, below which a column drops (list-views §8.25).
 * Measured on the table's container, never the screen (§8.7). Each width
 * maps to a static class so Tailwind sees it.
 */
const DROP_CLASSES = {
  720: "@max-[720px]:hidden",
  800: "@max-[800px]:hidden",
  880: "@max-[880px]:hidden",
  960: "@max-[960px]:hidden",
  1040: "@max-[1040px]:hidden",
  1120: "@max-[1120px]:hidden",
} as const;

export type ListTableDropWidth = keyof typeof DROP_CLASSES;

export interface ListTableColumn<Row> {
  key: string;
  /** The column's header text (§6.5). */
  header: string;
  /** A control after the header text, such as a toggle for the column. */
  headerEnd?: React.ReactNode;
  /**
   * The sort field the header sets (§6.7). Absent for a column that does
   * not sort.
   */
  sortField?: string | undefined;
  /**
   * The list-box width below which the column drops (§8.25). Absent for a
   * column that never drops; a host's first column never does.
   */
  dropBelow?: ListTableDropWidth | undefined;
  /** Width and alignment for the header and every cell, such as "w-28". */
  className?: string | undefined;
  cell: (row: Row) => React.ReactNode;
}

interface ListTableProps<Row> {
  /** Names the table and the phone rows' list, such as "Users". */
  label: string;
  columns: readonly ListTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** The List Header's sort, which the headers share (§6.7). */
  sort: ListSortModel;
  /**
   * The record's ⋯ menu, in the Actions column (§6.6). Absent when the host
   * offers no actions on a record.
   */
  actions?: ((row: Row) => React.ReactNode) | undefined;
  /** The record as a Two-Line Row, shown below md (§7.13). */
  phoneRow: (row: Row) => React.ReactNode;
  /** Data attributes for a record's line, such as `data-user-id`. */
  rowData?:
    ((row: Row) => Readonly<Record<`data-${string}`, string>>) | undefined;
}

function SortHeader({
  header,
  sortField,
  sort,
}: {
  header: string;
  sortField: string;
  sort: ListSortModel;
}): React.JSX.Element {
  const active = sort.field === sortField;
  // Choosing the sorted column again reverses it; another column starts in
  // its preferred direction (§6.7).
  const nextDir = active
    ? sort.dir === "asc"
      ? "desc"
      : "asc"
    : sort.preferredDirection(sortField);
  const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => sort.onChange(sortField, nextDir)}
      className={cn(
        "-mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
        active && "text-foreground"
      )}
    >
      {header}
      {/* The arrow keeps its room on every sortable header, so choosing one
          never shifts the columns. */}
      <span className="inline-flex size-3.5" aria-hidden="true">
        {active ? <Arrow className="size-3.5" /> : null}
      </span>
    </button>
  );
}

function ariaSort(
  sortField: string | undefined,
  sort: ListSortModel
): "ascending" | "descending" | undefined {
  if (sortField === undefined || sortField !== sort.field) return undefined;
  return sort.dir === "asc" ? "ascending" : "descending";
}

/**
 * A List Host's records as a Table (list-views §6.5): column headers, one
 * line per record, an Actions column when the host offers actions (§6.6),
 * and header buttons that sort as the List Header's sort control does
 * (§6.7, §9.9). Columns drop at the widths their host names (§8.25), and
 * below md the records show as the host's Two-Line Rows (§7.13). It is
 * exposed as a table with column headers (§12.7).
 */
export function ListTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  sort,
  actions,
  phoneRow,
  rowData,
}: ListTableProps<Row>): React.JSX.Element {
  const dropClass = (column: ListTableColumn<Row>): string | undefined =>
    column.dropBelow === undefined ? undefined : DROP_CLASSES[column.dropBelow];
  return (
    <>
      <div className="@container max-md:hidden">
        <table aria-label={label} className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={ariaSort(column.sortField, sort)}
                  className={cn(
                    "h-10 px-3 font-semibold whitespace-nowrap first:pl-4",
                    column.className,
                    dropClass(column)
                  )}
                >
                  {column.sortField === undefined ? (
                    column.header
                  ) : (
                    <SortHeader
                      header={column.header}
                      sortField={column.sortField}
                      sort={sort}
                    />
                  )}
                  {column.headerEnd === undefined ? null : (
                    <span className="ml-2 inline-flex align-middle">
                      {column.headerEnd}
                    </span>
                  )}
                </th>
              ))}
              {actions === undefined ? null : (
                <th
                  scope="col"
                  className="h-10 w-20 pr-4 pl-3 text-right font-semibold whitespace-nowrap"
                >
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr
                key={rowKey(row)}
                {...rowData?.(row)}
                className="transition-colors duration-150 hover:bg-muted/40 motion-reduce:transition-none"
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      "h-12 px-3 align-middle whitespace-nowrap first:pl-4",
                      column.className,
                      dropClass(column)
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
                {actions === undefined ? null : (
                  <td className="h-12 pr-3 pl-3 text-right align-middle">
                    {actions(row)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="md:hidden">
        <ListRows label={label}>{rows.map((row) => phoneRow(row))}</ListRows>
      </div>
    </>
  );
}
