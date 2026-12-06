"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Printer } from "lucide-react";
import { Button } from "~/components/ui/button";
import { savePrintIssueDefaultsAction } from "~/app/(print)/issues/print/actions";
import { formatDateTime } from "~/lib/dates";
import type { IssuePrintData } from "~/lib/issues/print/load";
import {
  canonical,
  PRINT_DEFAULTS,
  PRINT_SETTINGS_PARAM,
  samePrintSettings,
  type PrintFilterKey,
  type PrintFilters,
  type PrintSettings,
} from "~/lib/issues/print/settings";
import {
  buildPrintSplits,
  type PreviewPage,
  type PrintSplit,
} from "~/lib/issues/print/sheets";
import { cn } from "~/lib/utils";
import {
  PageFooterStyle,
  SheetGroup,
  SheetHeader,
  type SheetFooterText,
} from "./IssueSheet";
import {
  emptyPrintFilter,
  listFilterParts,
  printFilterModels,
  sheetFilterParts,
  type FilterPart,
} from "./print-filters";
import {
  PrintDefaultsControls,
  PrintOptionsPanel,
  type SaveState,
} from "./PrintOptionsPanel";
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
 * Watches an element's content width, for scaling the preview. A callback
 * ref, so it follows an element that mounts later, such as the phone preview.
 */
function useContentWidth(): [
  (element: HTMLElement | null) => void,
  number | null,
] {
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  const [width, setWidth] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}

function Pager({
  page,
  pageCount,
  onPage,
  compact,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  compact: boolean;
}): React.JSX.Element {
  return (
    <nav aria-label="Preview pages" className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size={compact ? "icon" : "sm"}
        className={compact ? "size-11" : undefined}
        aria-label={compact ? "Previous page" : undefined}
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {compact ? null : "Previous"}
      </Button>
      <span
        aria-live="polite"
        className="min-w-24 text-center text-sm font-semibold whitespace-nowrap"
      >
        Page {page + 1} of {pageCount}
      </span>
      <Button
        type="button"
        variant="ghost"
        size={compact ? "icon" : "sm"}
        className={compact ? "size-11" : undefined}
        aria-label={compact ? "Next page" : undefined}
        disabled={page >= pageCount - 1}
        onClick={() => onPage(page + 1)}
      >
        {compact ? null : "Next"}
        <ChevronRight className="size-4" aria-hidden="true" />
      </Button>
    </nav>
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
  const router = useRouter();
  const pathname = usePathname();
  const [settings, setSettings] = React.useState<PrintSettings>(data.settings);
  const [saved, setSaved] = React.useState<PrintSettings | null>(data.saved);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(0);
  const [phoneView, setPhoneView] = React.useState<"options" | "preview">(
    "options"
  );
  // A print-filter change reloads the issues; until it lands, the preview
  // and the count are stale and Print waits (issues-list 9.18).
  const [pending, startTransition] = React.useTransition();
  const [deskRef, deskWidth] = useContentWidth();
  const [phoneRef, phoneWidth] = useContentWidth();

  const now = React.useMemo(() => new Date(data.now), [data.now]);
  const listHref = `${data.list.path}${data.listQuery ? `?${data.listQuery}` : ""}`;

  const update = (next: PrintSettings): void => {
    // Only a change to which issues print reloads them: a filter added at
    // Any, or set back to it from Any, narrows nothing (9.4).
    const refetch = !samePrintSettings(
      { ...settings, filters: next.filters },
      settings
    );
    setSettings(next);
    setPage(0);
    if (saveState === "error") setSaveState("idle");
    const query = new URLSearchParams(data.listQuery);
    query.set(PRINT_SETTINGS_PARAM, JSON.stringify(canonical(next)));
    const href = `${pathname}?${query.toString()}`;
    if (refetch) {
      startTransition(() => router.replace(href, { scroll: false }));
    } else {
      window.history.replaceState(null, "", href);
    }
  };

  const changeSettings = (patch: Partial<PrintSettings>): void =>
    update({ ...settings, ...patch });
  const changeFilters = (filters: PrintFilters): void =>
    update({ ...settings, filters });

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

  const listParts = React.useMemo(
    () => listFilterParts(data.listState, data.options, data.signedIn),
    [data.listState, data.options, data.signedIn]
  );
  const { added, addable, parts } = printFilterModels({
    filters: settings.filters,
    options: data.options,
    signedIn: data.signedIn,
    listState: data.listState,
    onChange: (patch) => changeFilters({ ...settings.filters, ...patch }),
  });

  const splits = React.useMemo(
    () => buildPrintSplits(data.issues, settings, data.tagTypes, now),
    [data.issues, settings, data.tagTypes, now]
  );
  const context: SheetContext = {
    splits,
    settings,
    kicker: (split) => (split.title === null ? data.list.kind : data.list.name),
    title: (split) => split.title ?? data.list.name,
    filters: sheetFilterParts(listParts, parts),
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
  // Reset returns to the person's print defaults, or PinPoint's (9.32).
  const resetTarget = saved ?? PRINT_DEFAULTS;
  const isReset = samePrintSettings(settings, resetTarget);
  const reset = (): void => update(resetTarget);
  const save = (): void => {
    setSaveState("saving");
    setSaveError(null);
    savePrintIssueDefaultsAction(canonical(settings))
      .then((result) => {
        if (result.ok) {
          setSaved(settings);
          setSaveState("idle");
        } else {
          setSaveState("error");
          setSaveError(result.message);
        }
      })
      .catch(() => {
        // A rejected call (network or deploy skew) must not leave Save stuck.
        setSaveState("error");
        setSaveError("Your print defaults could not be saved. Try again.");
      });
  };
  const unavailable = empty || pending;
  const print = (): void => {
    if (!unavailable) window.print();
  };

  const panel = (phone: boolean): React.JSX.Element => (
    <PrintOptionsPanel
      settings={settings}
      onSettingsChange={changeSettings}
      listParts={listParts}
      added={added}
      addable={addable}
      onAddFilter={(key: PrintFilterKey) =>
        changeFilters({ ...settings.filters, ...emptyPrintFilter(key) })
      }
      onRemoveFilter={(key: PrintFilterKey) => {
        const { [key]: _removed, ...rest } = settings.filters;
        changeFilters(rest);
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
      onSave={save}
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
          <Pager
            page={shownPage}
            pageCount={pages.length}
            onPage={setPage}
            compact={false}
          />
          <div ref={deskRef} className="flex w-full justify-center">
            {preview(deskWidth)}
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
                <Pager
                  page={shownPage}
                  pageCount={pages.length}
                  onPage={setPage}
                  compact
                />
              </div>
            </div>
            <div ref={phoneRef} className="w-full">
              {preview(phoneWidth)}
            </div>
          </section>
        )}
      </div>

      {measurer}
      <PrintFlow context={context} />
    </main>
  );
}
