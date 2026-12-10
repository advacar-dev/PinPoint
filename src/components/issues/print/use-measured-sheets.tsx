"use client";

import * as React from "react";
import type { PrintSettings } from "~/lib/issues/print/settings";
import {
  estimatedSheetHeights,
  paginateSheets,
  type PreviewPage,
  type PrintSplit,
  type SheetHeights,
} from "~/lib/issues/print/sheets";
import { SheetGroup, SheetHeader } from "./IssueSheet";
import type { FilterPart } from "./print-filters";

/** What the sheets are drawn from: the preview's own sheet context. */
export interface MeasuredSheetsInput {
  splits: readonly PrintSplit[];
  settings: PrintSettings;
  kicker: (split: PrintSplit) => string | null;
  title: (split: PrintSplit) => string;
  filters: readonly FilterPart[];
  idWidth: number;
  now: Date;
}

/** Heights read from the measuring copy, in CSS pixels. */
interface Measured {
  page: number;
  gap: number;
  headers: number[];
  headings: [string, number][];
  rows: [string, number][];
}

const height = (element: Element): number =>
  element.getBoundingClientRect().height;

/**
 * Reads the measuring copy: a blank page for the room above the footer, then
 * one sheet per split, its header and every group laid out as on a page.
 */
function measure(
  root: HTMLElement,
  splits: readonly PrintSplit[]
): Measured | null {
  const [blank, ...sheets] = Array.from(
    root.querySelectorAll<HTMLElement>(":scope > .issue-sheet")
  );
  const footer = blank?.querySelector(".issue-sheet__footer");
  if (!blank || !footer) return null;
  const blankTop = blank.getBoundingClientRect().top;
  const paddingTop = Number.parseFloat(getComputedStyle(blank).paddingTop);
  const page =
    footer.getBoundingClientRect().top -
    blankTop -
    (Number.isNaN(paddingTop) ? 0 : paddingTop);
  // Nothing laid out, as without a layout engine: keep the estimates.
  if (page <= 0) return null;

  let gap = 0;
  const headers: number[] = [];
  const headings = new Map<string, number>();
  const rows = new Map<string, number>();
  splits.forEach((split, splitIndex) => {
    const sheet = sheets[splitIndex];
    const header = sheet?.querySelector(":scope > .issue-sheet__header");
    const body = sheet?.querySelector(":scope > .issue-sheet__body");
    if (!sheet || !header || !body) return;
    // The header, plus the space between it and the body.
    headers[splitIndex] =
      body.getBoundingClientRect().top - header.getBoundingClientRect().top;
    const rowGap = Number.parseFloat(getComputedStyle(body).rowGap);
    if (!Number.isNaN(rowGap)) gap = rowGap;
    const tables = body.querySelectorAll(":scope > .issue-sheet__group");
    split.sections.forEach((section, sectionIndex) => {
      const table = tables.item(sectionIndex);
      if (!(table instanceof HTMLTableElement)) return;
      const head = table.tHead;
      if (section.heading !== null && head) {
        headings.set(section.heading, height(head));
      }
      const tableRows = table.tBodies.item(0)?.rows;
      section.issues.forEach((issue, index) => {
        const row = tableRows?.item(index);
        if (row) rows.set(issue.id, height(row));
      });
    });
  });
  return { page, gap, headers, headings: [...headings], rows: [...rows] };
}

function measuredHeights(
  measured: Measured,
  estimate: SheetHeights
): SheetHeights {
  const headings = new Map(measured.headings);
  const rows = new Map(measured.rows);
  return {
    page: measured.page,
    gap: measured.gap,
    header: (split) => measured.headers[split] ?? estimate.header(split),
    heading: (heading) => headings.get(heading) ?? estimate.heading(heading),
    row: (issue) => rows.get(issue.id) ?? estimate.row(issue),
  };
}

/**
 * The preview's pages (issues-list 9.19), filled by the sheets' measured
 * heights, so a long title or description moves rows on as it does on
 * paper. Render `measurer` inside the print page's `.issue-print` root: it
 * draws every sheet off screen at a page's width, unscaled, and never
 * prints. Until it has been measured, and for anything it has not, the
 * pages use estimated heights.
 */
export function useMeasuredSheets(input: MeasuredSheetsInput): {
  pages: PreviewPage[];
  measurer: React.JSX.Element;
} {
  const { splits, settings, kicker, title, filters, idWidth, now } = input;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = React.useState<Measured | null>(null);
  const [fontsLoaded, setFontsLoaded] = React.useState(false);

  // Text set in a fallback font measures differently; measure again once
  // the page's fonts are in.
  React.useEffect(() => {
    if (!("fonts" in document)) return undefined;
    let live = true;
    void document.fonts.ready.then(() => {
      if (live) setFontsLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);

  const headers = splits.map((split) => ({
    kicker: kicker(split),
    title: title(split),
  }));
  // The sheet's words that change a header's height, as one stable value:
  // the caller's kicker, title, and filter line are rebuilt every render.
  const headerKey = JSON.stringify([
    headers,
    filters.map((part) => [part.name, part.value]),
  ]);

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const next = measure(root, splits);
    setMeasured((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next
    );
  }, [splits, settings, idWidth, headerKey, fontsLoaded]);

  const pages = React.useMemo(() => {
    const estimate = estimatedSheetHeights(settings);
    return paginateSheets(
      splits,
      measured ? measuredHeights(measured, estimate) : estimate
    );
  }, [splits, settings, measured]);

  const measurer = (
    <div ref={rootRef} className="issue-print__measure" aria-hidden="true">
      <div className="issue-sheet issue-sheet--page">
        <div className="issue-sheet__body" />
        <footer className="issue-sheet__footer">
          <span>Printed</span>
          <span>Page 1 of 1</span>
        </footer>
      </div>
      {splits.map((split, splitIndex) => (
        <div
          key={split.title ?? splitIndex}
          className="issue-sheet issue-sheet--page issue-sheet--measure"
        >
          <SheetHeader
            kicker={headers[splitIndex]?.kicker ?? null}
            title={headers[splitIndex]?.title ?? ""}
            count={split.count}
            filters={filters}
          />
          <div className="issue-sheet__body">
            {split.sections.map((section, sectionIndex) => (
              <SheetGroup
                key={`${section.heading ?? ""}-${sectionIndex}`}
                section={section}
                count={section.issues.length}
                settings={settings}
                idWidth={idWidth}
                now={now}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  return { pages, measurer };
}
