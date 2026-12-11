"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, ChevronLeft, Printer, ZoomIn } from "lucide-react";
import {
  resetFilter,
  type ListFilterModel,
} from "~/components/list-view/types";
import { barlow, barlowCondensed } from "~/components/machines/apron/fonts";
import { savePrintStickerDefaultsAction } from "~/app/(print)/m/stickers/print/actions";
import { usePrintAddress } from "~/components/print/use-print-address";
import { buildMachineFilters } from "~/components/machines/view/machine-filters";
import {
  PrintDefaultsControls,
  useSaveDefaults,
} from "~/components/print/PrintDefaultsControls";
import { PreviewPager } from "~/components/print/PreviewPager";
import {
  useContentSize,
  type ContentSize,
} from "~/components/print/use-content-size";
import { Button } from "~/components/ui/button";
import {
  sameStickerOptions,
  STICKER_DEFAULTS,
  type StickerOptions,
} from "~/lib/machines/stickers/defaults";
import type { StickerPrintData } from "~/lib/machines/stickers/load";
import {
  hasFromFilters,
  stickerPageQuery,
  type StickerPageState,
} from "~/lib/machines/stickers/query";
import {
  buildStickerRun,
  stickerRunCountLine,
  type Sticker,
  type StickerMachine,
} from "~/lib/machines/stickers/run";
import { getMachineViewPreset } from "~/lib/machines/view/config";
import { serializeMachineViewState } from "~/lib/machines/view/state";
import type { MachineViewState } from "~/lib/types";
import { cn } from "~/lib/utils";
import { StickerOptionsPanel } from "./StickerOptionsPanel";
import { StickerSheet } from "./StickerSheet";
import "./sticker-print.css";

/** A Letter sheet in CSS pixels, at 100%. */
const SHEET_WIDTH = 816;
const SHEET_HEIGHT = 1056;

/** The preview's zoom levels; 100% is the sheet's real size (§4.13). */
const ZOOMS = [
  { value: "fit", label: "Fit" },
  { value: "25", label: "25%" },
  { value: "50", label: "50%" },
  { value: "75", label: "75%" },
  { value: "100", label: "100%" },
] as const;
type Zoom = (typeof ZOOMS)[number]["value"];

function parseZoom(value: string): Zoom {
  return ZOOMS.find((zoom) => zoom.value === value)?.value ?? "fit";
}

/**
 * From filters with every filter removed: what a filter's Reset and × return
 * it to, and what Add filter starts from (§4.4, §4.7).
 */
const NO_FILTERS: MachineViewState = {
  ...getMachineViewPreset("machines").defaultState,
  presence: "all",
};

/** The filters a From filters state sets, which show as entries. */
function setFilterIds(state: MachineViewState): string[] {
  const ids: string[] = [];
  if (state.presence !== "all") ids.push("presence");
  if (state.status.length > 0) ids.push("status");
  if (state.severity.length > 0) ids.push("severity");
  if (state.owner.length > 0) ids.push("owner");
  if (state.tag.length > 0) ids.push("tag");
  if (state.collection.length > 0) ids.push("collection");
  return ids;
}

/** The preview's scale: a zoom level, or Fit to the space it has. */
function previewScale(
  zoom: Zoom,
  size: ContentSize | null,
  fitHeight: boolean
): number {
  if (zoom !== "fit") return Number(zoom) / 100;
  if (size === null) return 0.5;
  const byWidth = size.width / SHEET_WIDTH;
  const scale = fitHeight
    ? Math.min(byWidth, size.height / SHEET_HEIGHT)
    : byWidth;
  return Math.max(0.1, scale);
}

/** A sheet scaled to the size the preview shows it at. */
function ScaledSheet({
  scale,
  children,
}: {
  scale: number;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="sticker-print__scaled"
      style={{
        width: Math.round(SHEET_WIDTH * scale),
        height: Math.round(SHEET_HEIGHT * scale),
      }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        {children}
      </div>
    </div>
  );
}

function ZoomSelect({
  zoom,
  onZoom,
}: {
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
}): React.JSX.Element {
  return (
    <span className="relative inline-flex">
      <ZoomIn
        className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
        aria-hidden="true"
      />
      <select
        aria-label="Zoom"
        value={zoom}
        onChange={(event) => onZoom(parseZoom(event.target.value))}
        className="h-8 cursor-pointer appearance-none rounded-md bg-transparent pr-8 pl-8 text-sm font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {ZOOMS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute top-2 right-2 size-4"
        aria-hidden="true"
      />
    </span>
  );
}

type Choices = Omit<StickerPageState, "listQuery">;

/**
 * Print stickers (coin-door-stickers §4): the options, a preview of one
 * sheet at a time, and every sheet for the browser's print dialog. Every
 * choice is kept in the address beside the list's own query, so a reload
 * opens the same run and Cancel returns to the list as it was.
 */
export function StickerPrintOptions({
  data,
}: {
  data: StickerPrintData;
}): React.JSX.Element {
  const pathname = usePathname();
  const [fromState, setFromState] = React.useState(data.fromState);
  const [choices, setChoices] = React.useState<Choices>({
    from: data.from,
    unchecked: data.unchecked,
    added: data.added,
    spares: data.spares,
    showOwner: data.showOwner,
    noOwnerFrom: data.noOwnerFrom,
    noOwnerAdded: data.noOwnerAdded,
  });
  const { saved, saveState, saveError, save, clearError } = useSaveDefaults(
    data.saved,
    savePrintStickerDefaultsAction,
    "Your sticker defaults could not be saved. Try again."
  );
  // Reset returns to the person's defaults, or §4.11's (§4.17); the address
  // leaves out an Option that matches them.
  const resetTarget = saved ?? STICKER_DEFAULTS;
  // The filters showing as entries: those set, and those just added at Any.
  const [shownFilters, setShownFilters] = React.useState(() =>
    setFilterIds(data.fromState)
  );
  const [searchShown, setSearchShown] = React.useState(
    data.fromState.q.length > 0
  );
  const [sheetIndex, setSheetIndex] = React.useState(0);
  const [zoom, setZoom] = React.useState<Zoom>("fit");
  const [phoneView, setPhoneView] = React.useState<"options" | "preview">(
    "options"
  );
  // A From filters change reloads its machines; until it lands, the
  // preview and the count are stale and Print waits.
  const { pending, writeAddress } = usePrintAddress();
  const [deskRef, deskSize] = useContentSize();
  const [phoneRef, phoneSize] = useContentSize();

  const commit = (patch: Partial<Choices>, reload: boolean): void => {
    const next = { ...choices, ...patch };
    setChoices(next);
    setSheetIndex(0);
    clearError();
    const query = stickerPageQuery(
      { listQuery: data.listQuery, ...next },
      resetTarget
    );
    writeAddress(query ? `${pathname}?${query}` : pathname, reload);
  };

  const changeFrom = (next: MachineViewState): void => {
    setFromState(next);
    commit(
      { from: serializeMachineViewState(next, "machines").toString() },
      true
    );
  };

  // A machine that stops matching forgets it was unchecked, and its owner
  // line too, so both are checked again if it comes back (§4.5, §4.6).
  const matchingKey = data.fromMachines
    .map((machine) => machine.initials)
    .join(",");
  React.useEffect(() => {
    const matching = new Set(matchingKey.split(","));
    setChoices((previous) => {
      const unchecked = previous.unchecked.filter((initials) =>
        matching.has(initials)
      );
      const noOwnerFrom = previous.noOwnerFrom.filter((initials) =>
        matching.has(initials)
      );
      return unchecked.length === previous.unchecked.length &&
        noOwnerFrom.length === previous.noOwnerFrom.length
        ? previous
        : { ...previous, unchecked, noOwnerFrom };
    });
  }, [matchingKey]);

  // On phones Preview is a step of its own, so Back returns to the options
  // rather than leaving the page (§4.13). Its history entry is added once a
  // reload has landed, so the entry under it holds the current run.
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

  const filterModels = buildMachineFilters({
    state: fromState,
    defaults: NO_FILTERS,
    ownerOptions: data.options.ownerOptions,
    tagOptions: data.options.tagOptions,
    collectionOptions: data.options.collectionOptions,
    signedIn: data.signedIn,
    onChange: (patch) => changeFrom({ ...fromState, ...patch }),
  });
  const shownModels = filterModels.filter((filter) =>
    shownFilters.includes(filter.id)
  );
  const addableModels = filterModels.filter(
    (filter) => !shownFilters.includes(filter.id)
  );

  const byInitials = React.useMemo(
    () => new Map(data.machines.map((machine) => [machine.initials, machine])),
    [data.machines]
  );
  const addedMachines = choices.added.flatMap((initials): StickerMachine[] => {
    const machine = byInitials.get(initials);
    return machine ? [machine] : [];
  });
  const unchecked = React.useMemo(
    () => new Set(choices.unchecked),
    [choices.unchecked]
  );
  const noOwnerFrom = React.useMemo(
    () => new Set(choices.noOwnerFrom),
    [choices.noOwnerFrom]
  );
  const noOwnerAdded = React.useMemo(
    () => new Set(choices.noOwnerAdded),
    [choices.noOwnerAdded]
  );
  const run = buildStickerRun({
    fromFilters: data.fromMachines,
    unchecked,
    added: addedMachines,
    spares: choices.spares,
    showOwner: choices.showOwner,
    organizationName: data.organizationName,
    noOwnerFrom,
    noOwnerAdded,
  });
  const empty = run.stickers === 0;
  const unavailable = empty || pending;
  // An empty run previews one empty sheet, so the layout still shows.
  const previewSheets: Sticker[][] = run.sheets.length > 0 ? run.sheets : [[]];
  const shownSheet = Math.min(sheetIndex, previewSheets.length - 1);
  const listHref = `/m${data.listQuery ? `?${data.listQuery}` : ""}`;
  const countLine = stickerRunCountLine(run);

  const print = (): void => {
    if (unavailable) return;
    // Stickers set in a fallback font would print wider, so a print waits
    // for fonts still loading. Otherwise it prints at once: Safari ignores
    // a print() that runs after the tap's promise callback.
    if ("fonts" in document && document.fonts.status === "loading") {
      void document.fonts.ready.then(() => window.print());
    } else {
      window.print();
    }
  };

  const panel = (phone: boolean): React.JSX.Element => (
    <StickerOptionsPanel
      search={searchShown ? fromState.q : null}
      onSearch={(q) => changeFrom({ ...fromState, q })}
      onRemoveSearch={() => {
        setSearchShown(false);
        if (fromState.q.length > 0) changeFrom({ ...fromState, q: "" });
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
      fromMachines={data.fromMachines}
      unchecked={unchecked}
      onCheck={(initials, checked) =>
        commit(
          {
            unchecked: checked
              ? choices.unchecked.filter((entry) => entry !== initials)
              : [...choices.unchecked, initials],
          },
          false
        )
      }
      // From the loaded filters, like the list, so the two agree while a
      // reload is pending.
      hasFilters={hasFromFilters(data.fromState)}
      added={addedMachines}
      machines={data.machines}
      onAdd={(initials) => {
        if (!choices.added.includes(initials)) {
          commit({ added: [...choices.added, initials] }, false);
        }
      }}
      onRemoveAdded={(initials) =>
        commit(
          {
            added: choices.added.filter((entry) => entry !== initials),
            noOwnerAdded: choices.noOwnerAdded.filter(
              (entry) => entry !== initials
            ),
          },
          false
        )
      }
      onClearAdded={() => commit({ added: [], noOwnerAdded: [] }, false)}
      noOwnerFrom={noOwnerFrom}
      noOwnerAdded={noOwnerAdded}
      onOwnerLine={(list, initials, checked) => {
        const toggle = (current: readonly string[]): string[] =>
          checked
            ? current.filter((entry) => entry !== initials)
            : [...current, initials];
        commit(
          list === "from"
            ? { noOwnerFrom: toggle(choices.noOwnerFrom) }
            : { noOwnerAdded: toggle(choices.noOwnerAdded) },
          false
        );
      }}
      spares={choices.spares}
      showOwner={choices.showOwner}
      organizationName={data.organizationName}
      onOptions={(patch) => commit(patch, false)}
      phone={phone}
    />
  );

  const countId = React.useId();
  const options: StickerOptions = {
    spares: choices.spares,
    showOwner: choices.showOwner,
  };
  const defaultsControls = (compact: boolean): React.JSX.Element => (
    <PrintDefaultsControls
      signedIn={data.signedIn}
      isSaved={saved !== null && sameStickerOptions(options, saved)}
      saveState={saveState}
      saveError={saveError}
      onSave={() => save(options)}
      isReset={sameStickerOptions(options, resetTarget)}
      onReset={() => commit(resetTarget, false)}
      compact={compact}
    />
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
  const preview = (scale: number): React.JSX.Element => (
    <div className={cn("transition-opacity", pending && "opacity-50")}>
      <ScaledSheet scale={scale}>
        <StickerSheet
          stickers={previewSheets[shownSheet] ?? []}
          sheetNumber={shownSheet + 1}
          sheetCount={previewSheets.length}
          siteUrl={data.scanSiteUrl}
        />
      </ScaledSheet>
    </div>
  );
  const pager = (compact: boolean): React.JSX.Element => (
    <PreviewPager
      noun="sheet"
      index={shownSheet}
      count={previewSheets.length}
      onIndex={setSheetIndex}
      compact={compact}
    />
  );

  return (
    <main
      id="main-content"
      className={cn("sticker-print", barlow.variable, barlowCondensed.variable)}
    >
      {/* Desktop: the panel beside the preview. */}
      <div className="sticker-print__screen hidden h-full md:flex">
        <aside className="flex w-100 shrink-0 flex-col border-r border-border bg-card">
          <div className="sticker-print__options flex-1 overflow-y-scroll p-6">
            <h1 className="mb-4 text-lg font-bold">Print stickers</h1>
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
          className="flex min-w-0 flex-1 flex-col bg-muted/40"
        >
          <div className="flex shrink-0 items-center justify-center gap-3 px-6 pt-4 pb-3">
            {pager(false)}
            <ZoomSelect zoom={zoom} onZoom={setZoom} />
          </div>
          <div ref={deskRef} className="min-h-0 flex-1 overflow-auto px-6 pb-8">
            <div className="mx-auto w-fit">
              {preview(previewScale(zoom, deskSize, true))}
            </div>
          </div>
        </section>
      </div>

      {/* Phone: the options, with the preview a step away (§4.13). */}
      <div className="sticker-print__screen h-full overflow-y-auto md:hidden">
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
            <h1 className="text-xl font-bold">Print stickers</h1>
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
              <div className="ml-auto">{pager(true)}</div>
            </div>
            <div ref={phoneRef} className="w-full">
              {preview(previewScale("fit", phoneSize, false))}
            </div>
          </section>
        )}
      </div>

      {/* What goes to the printer: every sheet, a page each. */}
      <div className="sticker-print__flow" aria-hidden="true">
        {run.sheets.map((stickers, index) => (
          <StickerSheet
            key={index}
            stickers={stickers}
            sheetNumber={index + 1}
            sheetCount={run.sheets.length}
            siteUrl={data.scanSiteUrl}
            flow
          />
        ))}
      </div>
    </main>
  );
}
