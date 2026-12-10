"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, Printer } from "lucide-react";
import {
  resetFilter,
  type ListFilterModel,
} from "~/components/list-view/types";
import {
  PrintDefaultsControls,
  useSaveDefaults,
} from "~/components/print/PrintDefaultsControls";
import { PreviewPager } from "~/components/print/PreviewPager";
import { usePrintAddress } from "~/components/print/use-print-address";
import { useContentSize } from "~/components/print/use-content-size";
import { Button } from "~/components/ui/button";
import { savePrintIssueDefaultsAction } from "~/app/(print)/issues/print/actions";
import { formatDateTime } from "~/lib/dates";
import type { IssuePrintData } from "~/lib/issues/print/load";
import { issuePrintQuery, printFiltersQuery } from "~/lib/issues/print/query";
import {
  canonical,
  PRINT_DEFAULTS,
  samePrintSettings,
  type PrintSettings,
} from "~/lib/issues/print/settings";
import {
  buildPrintSplits,
  type PreviewPage,
  type PrintSplit,
} from "~/lib/issues/print/sheets";
import type { IssueViewState } from "~/lib/types";
import { cn } from "~/lib/utils";
import {
  PageFooterStyle,
  SheetGroup,
  SheetHeader,
  type SheetFooterText,
} from "./IssueSheet";
import {
  printFilterModels,
  printFilterParts,
  setFilterIds,
  type FilterPart,
} from "./print-filters";
import { PrintOptionsPanel } from "./PrintOptionsPanel";
import "./issue-print.css";
import { useMeasuredSheets } from "./use-measured-sheets";

/** A Letter page in CSS pixels, as the preview draws it. */
const PAGE_WIDTH = 816;
const PAGE_HEIGHT = 1056;

function pluralIssues(count: number): string {
  return `${count} ${count === 1 ? "issue" : "issues"}`;
}

interface SheetContext {
  splits: readonly PrintSplit[];
  settings: PrintSettings;
  kicker: (split: PrintSplit) => string | null;
  title: (split: PrintSplit) => string;
  filters: readonly FilterPart[];
  idWidth: number;
  now: Date;
}

/** The count of the whole group a preview page's part belongs to. */
function groupCount(split: PrintSplit, heading: string | null): number {
  return (
    split.sections.find((section) => section.heading === heading)?.issues
      .length ?? 0
  );
}

/** One preview page at Letter size (issues-list 9.19). */
function PreviewSheet({
  context,
  page,
  pageNumber,
  pageCount,
  footer,
}: {
  context: SheetContext;
  page: PreviewPage;
  pageNumber: number;
  pageCount: number;
  footer: SheetFooterText;
}): React.JSX.Element {
  const split = context.splits[page.split];
  return (
    <div className="issue-sheet issue-sheet--page">
      {split && page.isStart ? (
        <SheetHeader
          kicker={context.kicker(split)}
          title={context.title(split)}
          count={split.count}
          filters={context.filters}
        />
      ) : null}
      <div className="issue-sheet__body">
        {split
          ? page.sections.map((section, index) => (
              <SheetGroup
                key={`${section.heading ?? ""}-${index}`}
                section={section}
                count={groupCount(split, section.heading)}
                settings={context.settings}
                idWidth={context.idWidth}
                now={context.now}
              />
            ))
          : null}
        {split && split.count === 0 ? (
          <p className="issue-sheet__empty">No matching issues</p>
        ) : null}
      </div>
      <footer className="issue-sheet__footer">
        <span>{footer.printed}</span>
        <span>
          Page {pageNumber} of {pageCount}
        </span>
      </footer>
    </div>
  );
}

/** What goes to the printer: every split, each from a new page (9.20). */
function PrintFlow({ context }: { context: SheetContext }): React.JSX.Element {
  return (
    <div className="issue-print__flow" aria-hidden="true">
      {context.splits.map((split, index) => (
        <section
          key={split.title ?? index}
          className="issue-sheet issue-sheet--flow"
        >
          <SheetHeader
            kicker={context.kicker(split)}
            title={context.title(split)}
            count={split.count}
            filters={context.filters}
          />
          <div className="issue-sheet__body">
            {split.sections.map((section, sectionIndex) => (
              <SheetGroup
                key={`${section.heading ?? ""}-${sectionIndex}`}
                section={section}
                count={section.issues.length}
                settings={context.settings}
                idWidth={context.idWidth}
                now={context.now}
              />
            ))}
            {split.count === 0 ? (
              <p className="issue-sheet__empty">No matching issues</p>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}

/** A preview page scaled to the width it is shown at. */
function ScaledPage({
  width,
  children,
}: {
  width: number | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const scale = width === null ? 1 : Math.min(1, width / PAGE_WIDTH);
  return (
    <div
      className="issue-print__scaled"
      style={{
        width: Math.round(PAGE_WIDTH * scale),
        height: Math.round(PAGE_HEIGHT * scale),
      }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        {children}
      </div>
    </div>
  );
}

/**
 * Print options (issues-list §9): the panel, a preview of the pages, and the
 * pages themselves for the browser's print dialog. Every change is kept in
 * the address, so a reload or a shared link opens the same choices.
 */
export function IssuePrintOptions({
  data,
}: {
  data: IssuePrintData;
}): React.JSX.Element {
  const pathname = usePathname();
  const [settings, setSettings] = React.useState<PrintSettings>(data.settings);
  const [filters, setFilters] = React.useState<IssueViewState>(data.filters);
  const [filtersQuery, setFiltersQuery] = React.useState(data.filtersQuery);
  // The print filters showing as entries: the list's own when the page
  // opens (9.3), then those added, even at Any (9.4).
  const [shownFilters, setShownFilters] = React.useState(() =>
    setFilterIds(
      printFilterModels({
        filters: data.filters,
        options: data.options,
        signedIn: data.signedIn,
        onChange: () => undefined,
      })
    )
  );
  const [searchShown, setSearchShown] = React.useState(
    data.filters.q.length > 0
  );
  const { saved, saveState, saveError, save, clearError } = useSaveDefaults(
    data.saved,
    (next: PrintSettings) => savePrintIssueDefaultsAction(canonical(next)),
    "Your print defaults could not be saved. Try again."
  );
  const [page, setPage] = React.useState(0);
  const [phoneView, setPhoneView] = React.useState<"options" | "preview">(
    "options"
  );
  // A print filter change reloads the issues; until it lands, the preview
  // and the count are stale and Print waits (issues-list 9.18).
  const { pending, writeAddress } = usePrintAddress();
  const [deskRef, deskSize] = useContentSize();
  const [phoneRef, phoneSize] = useContentSize();

  const now = React.useMemo(() => new Date(data.now), [data.now]);
  const listHref = `${data.list.path}${data.listQuery ? `?${data.listQuery}` : ""}`;

  const write = (
    nextSettings: PrintSettings,
    nextFilters: string | null,
    reload: boolean
  ): void => {
    setPage(0);
    clearError();
    const query = issuePrintQuery({
      listQuery: data.listQuery,
      filtersQuery: nextFilters,
      settings: nextSettings,
    });
    writeAddress(`${pathname}?${query}`, reload);
  };

  // Ordering and Include only rearrange the issues already loaded.
  const update = (next: PrintSettings): void => {
    setSettings(next);
    write(next, filtersQuery, false);
  };
  const changeSettings = (patch: Partial<PrintSettings>): void =>
    update({ ...settings, ...patch });

  // A print filter change reloads the issues (9.5), unless it prints the
  // same, as a filter set back to the value it had does.
  const changeFilters = (next: IssueViewState): void => {
    setFilters(next);
    const query = printFiltersQuery(next);
    if (query === printFiltersQuery(filters)) return;
    setFiltersQuery(query);
    write(settings, query, true);
  };

  // On phones Preview is a step of its own, so Back returns to the options
  // rather than leaving the page (9.19). Its history entry is added once a
  // reload has landed, so the entry under it holds the current issues.
  const previewEntry = React.useRef(false);
  React.useEffect(() => {
    if (phoneView !== "preview" || pending || previewEntry.current) return;
    window.history.pushState({ printPreview: true }, "");
    previewEntry.current = true;
  }, [phoneView, pending]);
  React.useEffect(() => {
    const onPopState = (): void => {
      if (!previewEntry.current) return;
      previewEntry.current = false;
      setPhoneView("options");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const closePreview = (): void => {
    if (previewEntry.current) window.history.back();
    else setPhoneView("options");
  };

  const filterModels = printFilterModels({
    filters,
    options: data.options,
    signedIn: data.signedIn,
    onChange: (patch) => changeFilters({ ...filters, ...patch }),
  });
  const shownModels = filterModels.filter((filter) =>
    shownFilters.includes(filter.id)
  );
  const addableModels = filterModels.filter(
    (filter) => !shownFilters.includes(filter.id)
  );

  const splits = React.useMemo(
    () => buildPrintSplits(data.issues, settings, data.tagTypes, now),
    [data.issues, settings, data.tagTypes, now]
  );
  const context: SheetContext = {
    splits,
    settings,
    kicker: (split) => (split.title === null ? data.list.kind : data.list.name),
    title: (split) => split.title ?? data.list.name,
    filters: printFilterParts(filters.q, filterModels),
    idWidth: Math.max(4, ...data.issues.map((issue) => issue.id.length)),
    now,
  };
  const { pages, measurer } = useMeasuredSheets(context);
  const shownPage = Math.min(page, pages.length - 1);
  const empty = data.issues.length === 0;
  const countLine = empty
    ? "No matching issues"
    : `${pluralIssues(data.issues.length)} · ${pages.length} ${pages.length === 1 ? "page" : "pages"}`;

  const footer: SheetFooterText = {
    printed: `Printed ${formatDateTime(now)}`,
  };

  const isSaved = saved !== null && samePrintSettings(settings, saved);
  // Reset returns the ordering and Include choices to the person's print
  // defaults, or PinPoint's, and leaves the print filters alone (9.32).
  const resetTarget = saved ?? PRINT_DEFAULTS;
  const isReset = samePrintSettings(settings, resetTarget);
  const reset = (): void => update(resetTarget);
  const unavailable = empty || pending;
  const print = (): void => {
    if (!unavailable) window.print();
  };

  const panel = (phone: boolean): React.JSX.Element => (
    <PrintOptionsPanel
      settings={settings}
      onSettingsChange={changeSettings}
      search={searchShown ? filters.q : null}
      onSearch={(q) => changeFilters({ ...filters, q })}
      onRemoveSearch={() => {
        setSearchShown(false);
        if (filters.q.length > 0) changeFilters({ ...filters, q: "" });
      }}
      filters={shownModels}
      addable={addableModels}
      onAddFilter={(id) =>
        setShownFilters((previous) =>
          filterModels
            .map((filter) => filter.id)
            .filter((key) => key === id || previous.includes(key))
        )
      }
      onRemoveFilter={(filter: ListFilterModel) => {
        setShownFilters((previous) =>
          previous.filter((id) => id !== filter.id)
        );
        resetFilter(filter);
      }}
      tagTypes={data.tagTypes}
      phone={phone}
    />
  );
  const defaultsControls = (compact: boolean): React.JSX.Element => (
    <PrintDefaultsControls
      signedIn={data.signedIn}
      isSaved={isSaved}
      saveState={saveState}
      saveError={saveError}
      onSave={() => save(settings)}
      isReset={isReset}
      onReset={reset}
      compact={compact}
    />
  );
  const countId = React.useId();
  const printButton = (
    layout: string,
    className?: string
  ): React.JSX.Element => (
    <Button
      type="button"
      onClick={print}
      aria-disabled={unavailable}
      aria-describedby={`${countId}-${layout}`}
      className={cn(
        "h-11 md:h-9",
        unavailable && "cursor-not-allowed opacity-50 hover:bg-primary",
        className
      )}
    >
      <Printer className="size-4" aria-hidden="true" />
      Print
    </Button>
  );
  const count = (layout: string): React.JSX.Element => (
    <p
      id={`${countId}-${layout}`}
      aria-live="polite"
      aria-busy={pending}
      className={cn(
        "text-sm font-semibold transition-opacity",
        pending && "opacity-50"
      )}
    >
      {countLine}
    </p>
  );
  const preview = (width: number | null): React.JSX.Element | null => {
    const current = pages[shownPage];
    if (!current) return null;
    return (
      <div className={cn("transition-opacity", pending && "opacity-50")}>
        <ScaledPage width={width}>
          <PreviewSheet
            context={context}
            page={current}
            pageNumber={shownPage + 1}
            pageCount={pages.length}
            footer={footer}
          />
        </ScaledPage>
      </div>
    );
  };

  return (
    <main id="main-content" className="issue-print">
      <PageFooterStyle footer={footer} />

      {/* Desktop: the panel beside the preview. */}
      <div className="issue-print__screen hidden h-full md:flex">
        <aside className="flex w-80 shrink-0 flex-col border-r border-border bg-card">
          <div className="issue-print__options flex-1 overflow-y-scroll p-6">
            <h1 className="mb-4 text-lg font-bold">Print issues</h1>
            {panel(false)}
          </div>
          <div className="flex flex-col gap-2 border-t border-border p-6 pt-4">
            {count("desk")}
            <div className="flex gap-2">
              {printButton("desk", "flex-1")}
              <Button asChild variant="outline" className="h-9 flex-1">
                <Link href={listHref}>Cancel</Link>
              </Button>
            </div>
            {defaultsControls(true)}
          </div>
        </aside>
        <section
          aria-label="Print preview"
          aria-busy={pending}
          className="flex min-w-0 flex-1 flex-col items-center gap-3 overflow-y-auto bg-muted/40 px-6 pt-4 pb-8"
        >
          <PreviewPager
            noun="page"
            index={shownPage}
            count={pages.length}
            onIndex={setPage}
            compact={false}
          />
          <div ref={deskRef} className="flex w-full justify-center">
            {preview(deskSize?.width ?? null)}
          </div>
        </section>
      </div>

      {/* Phone: the options, with the preview a step away (9.19). */}
      <div className="issue-print__screen h-full overflow-y-auto md:hidden">
        {phoneView === "options" ? (
          <div className="flex flex-col gap-4 p-4">
            <div className="flex items-center gap-2">
              <Button asChild variant="ghost" className="-ml-3 h-11">
                <Link href={listHref}>
                  <ChevronLeft className="size-4" aria-hidden="true" />
                  Cancel
                </Link>
              </Button>
            </div>
            <h1 className="text-xl font-bold">Print issues</h1>
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
              {count("phone")}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 flex-1"
                  onClick={() => setPhoneView("preview")}
                >
                  Preview
                </Button>
                {printButton("phone", "flex-1")}
              </div>
            </div>
            {panel(true)}
            <div className="border-t border-border pt-4">
              {defaultsControls(false)}
            </div>
          </div>
        ) : (
          <section
            aria-label="Print preview"
            aria-busy={pending}
            className="flex flex-col gap-3 p-4"
          >
            {/* Options and Print share the top row; the pager wraps below the
                count when a small phone has no room beside it. */}
            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                className="-ml-3 h-11"
                onClick={closePreview}
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
                Options
              </Button>
              {printButton("phone")}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {count("phone")}
              <div className="ml-auto">
                <PreviewPager
                  noun="page"
                  index={shownPage}
                  count={pages.length}
                  onIndex={setPage}
                  compact
                />
              </div>
            </div>
            <div ref={phoneRef} className="w-full">
              {preview(phoneSize?.width ?? null)}
            </div>
          </section>
        )}
      </div>

      {measurer}
      <PrintFlow context={context} />
    </main>
  );
}
