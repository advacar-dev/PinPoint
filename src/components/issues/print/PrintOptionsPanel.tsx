"use client";

import * as React from "react";
import { AlertCircle, Plus, X } from "lucide-react";
import { FilterPicker } from "~/components/list-view/FilterPicker";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "~/components/ui/drawer";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/ui/popover";
import {
  resetFilter,
  type ListFilterModel,
} from "~/components/list-view/types";
import {
  PRINT_GROUP_FIELDS,
  PRINT_SORT_FIELDS,
  type PrintFilterKey,
  type PrintGroupField,
  type PrintSettings,
  type PrintSortField,
} from "~/lib/issues/print/settings";
import {
  directionLabels,
  fieldLabel,
  type PrintTagType,
} from "~/lib/issues/print/sheets";
import { cn } from "~/lib/utils";
import { filterValueText, type FilterPart } from "./print-filters";

const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 text-base text-foreground md:h-9 md:text-sm";
const LEGEND_CLASS =
  "mb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase";
const NONE = "none";
const ORDER_GRID_CLASS =
  "flex flex-col gap-1 md:grid md:grid-cols-[6rem_minmax(0,1fr)] md:items-center md:gap-x-3 md:gap-y-2";
const ORDER_LABEL_CLASS =
  "mt-2 text-sm text-muted-foreground first:mt-1 md:mt-0 md:first:mt-0";

export type SaveState = "idle" | "saving" | "error";

export interface PrintOptionsPanelProps {
  settings: PrintSettings;
  onSettingsChange: (patch: Partial<PrintSettings>) => void;
  listParts: readonly FilterPart[];
  added: readonly ListFilterModel[];
  addable: readonly ListFilterModel[];
  onAddFilter: (key: PrintFilterKey) => void;
  onRemoveFilter: (key: PrintFilterKey) => void;
  tagTypes: readonly PrintTagType[];
  /** Phones open a print filter in a bottom sheet with 44px rows. */
  phone: boolean;
}

function isFilterKey(id: string): id is PrintFilterKey {
  return id !== "q";
}

const ENTRY_TRIGGER_CLASS =
  "flex min-h-11 min-w-0 flex-1 items-center rounded-md px-2.5 py-3 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9 md:py-2";
const SHEET_CLASS =
  "bg-card data-[vaul-drawer-direction=bottom]:max-h-[92dvh] data-[vaul-drawer-direction=bottom]:rounded-t-2xl";

/** A print filter's name and value; a long value wraps onto more lines. */
function EntryFace({
  label,
  value,
}: {
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      <span className="text-muted-foreground">{label}:</span> {value}
    </span>
  );
}

/**
 * One print filter: its value opens the list's own control (9.5), as a
 * popover on desktop and, on phones, the bottom sheet with 44px rows the
 * list's own phone filters use (list-views 7.5, 7.9).
 */
function AddedFilter({
  filter,
  phone,
  open,
  onOpenChange,
  onRemove,
}: {
  filter: ListFilterModel;
  phone: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const value = filterValueText(filter);
  const face = <EntryFace label={filter.label} value={value} />;
  return (
    <li className="flex items-start rounded-md border border-border bg-background text-sm">
      {phone ? (
        <Drawer direction="bottom" open={open} onOpenChange={onOpenChange}>
          <DrawerTrigger asChild>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`${filter.label}: ${value}`}
              className={ENTRY_TRIGGER_CLASS}
            >
              {face}
            </button>
          </DrawerTrigger>
          <DrawerContent className={SHEET_CLASS}>
            <div className="flex shrink-0 items-center gap-1 border-b border-border p-1 pl-4">
              <DrawerTitle className="flex-1 text-lg font-bold">
                {filter.label}
              </DrawerTitle>
              <DrawerDescription className="sr-only">
                Choose which issues print.
              </DrawerDescription>
              <button
                type="button"
                onClick={() => resetFilter(filter)}
                className="min-h-11 rounded-md px-3 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Reset
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-3">
              <FilterPicker filter={filter} variant="sheet" />
            </div>
            <div className="shrink-0 border-t border-border px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="min-h-11 w-full rounded-lg bg-primary text-base font-bold text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Done
              </button>
            </div>
          </DrawerContent>
        </Drawer>
      ) : (
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverTrigger
            type="button"
            aria-label={`${filter.label}: ${value}`}
            className={ENTRY_TRIGGER_CLASS}
          >
            {face}
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={`Filter by ${filter.label.toLowerCase()}`}
            className="w-72 overflow-hidden p-0"
          >
            <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-sm font-semibold">
              {filter.label}
              <button
                type="button"
                onClick={() => resetFilter(filter)}
                className="min-h-7 rounded-sm px-1 text-xs font-normal text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Reset
              </button>
            </div>
            <FilterPicker filter={filter} variant="popover" />
          </PopoverContent>
        </Popover>
      )}
      <button
        type="button"
        aria-label={`Remove ${filter.label} filter`}
        onClick={onRemove}
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:size-9"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </li>
  );
}

function TagTypeSelect({
  id,
  value,
  tagTypes,
  onChange,
}: {
  id: string;
  value: string | null;
  tagTypes: readonly PrintTagType[];
  onChange: (key: string) => void;
}): React.JSX.Element {
  return (
    <>
      <label htmlFor={id} className={ORDER_LABEL_CLASS}>
        Tag type
      </label>
      <select
        id={id}
        value={value ?? tagTypes[0]?.key ?? ""}
        onChange={(event) => onChange(event.target.value)}
        className={SELECT_CLASS}
      >
        {tagTypes.map((type) => (
          <option key={type.key} value={type.key}>
            {type.name}
          </option>
        ))}
      </select>
      <p className="mt-0 text-xs text-muted-foreground md:col-start-2">
        Only single-choice tag types.
      </p>
    </>
  );
}

function parseGroupField(value: string): PrintGroupField | null {
  return PRINT_GROUP_FIELDS.find((field) => field === value) ?? null;
}

function parseSortField(value: string): PrintSortField | null {
  return PRINT_SORT_FIELDS.find((field) => field === value) ?? null;
}

/**
 * Print options' controls (issues-list 9.3–9.17), in order of how often
 * they are used: filters, Order, Include, then saving them as defaults.
 */
export function PrintOptionsPanel({
  settings,
  onSettingsChange,
  listParts,
  added,
  addable,
  onAddFilter,
  onRemoveFilter,
  tagTypes,
  phone,
}: PrintOptionsPanelProps): React.JSX.Element {
  const id = React.useId();
  const [openFilter, setOpenFilter] = React.useState<string | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  // Picking a filter opens its control, which takes focus; closing the menu
  // any other way returns focus to Add filter.
  const picked = React.useRef(false);

  const fields = (withId: boolean): PrintSortField[] =>
    (withId ? PRINT_SORT_FIELDS : PRINT_GROUP_FIELDS).filter(
      (field) => field !== "tag" || tagTypes.length > 0
    );
  const firstTag = tagTypes[0]?.key ?? null;
  const [forward, backward] = directionLabels(settings.sortBy);

  return (
    <div className="flex flex-col gap-6">
      <fieldset className="flex min-w-0 flex-col">
        <legend className={LEGEND_CLASS}>Filters</legend>
        <h3 id={`${id}-list`} className="mt-1 text-sm font-semibold">
          From the list
        </h3>
        <p className="mt-0 text-xs text-muted-foreground">
          Edit these on the list.
        </p>
        {listParts.length > 0 ? (
          <ul
            aria-labelledby={`${id}-list`}
            className="mt-2 flex flex-col gap-1.5"
          >
            {listParts.map((part) => (
              <li
                key={part.id}
                className="flex min-h-9 items-center rounded-md bg-muted px-2.5 text-sm"
              >
                <span>
                  <span className="text-muted-foreground">{part.name}:</span>{" "}
                  {part.value}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">None</p>
        )}

        <h3 id={`${id}-added`} className="mt-4 text-sm font-semibold">
          Added for printing
        </h3>
        {added.length > 0 ? (
          <ul
            aria-labelledby={`${id}-added`}
            className="mt-2 flex flex-col gap-1.5"
          >
            {added.map((filter) => (
              <AddedFilter
                key={filter.id}
                filter={filter}
                phone={phone}
                open={openFilter === filter.id}
                onOpenChange={(open) => setOpenFilter(open ? filter.id : null)}
                onRemove={() => {
                  if (isFilterKey(filter.id)) onRemoveFilter(filter.id);
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">None</p>
        )}
        {addable.length > 0 ? (
          <Popover open={addOpen} onOpenChange={setAddOpen}>
            <PopoverTrigger
              type="button"
              className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-md border border-dashed border-input text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9"
            >
              <Plus className="size-4" aria-hidden="true" />
              Add filter
            </PopoverTrigger>
            <PopoverContent
              align="start"
              collisionPadding={8}
              aria-label="Add filter"
              // Fits the space beside the trigger and scrolls, so every
              // filter is reachable on a small phone.
              className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-64 overflow-y-auto p-1"
              onCloseAutoFocus={(event) => {
                if (!picked.current) return;
                picked.current = false;
                event.preventDefault();
              }}
            >
              <ul className="flex flex-col">
                {addable.map((filter) => (
                  <li key={filter.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!isFilterKey(filter.id)) return;
                        picked.current = true;
                        setAddOpen(false);
                        onAddFilter(filter.id);
                        setOpenFilter(filter.id);
                      }}
                      className="flex min-h-11 w-full items-center rounded-sm px-2.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none md:min-h-9"
                    >
                      {filter.label}
                    </button>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : null}
      </fieldset>

      <fieldset className="min-w-0">
        <legend className={LEGEND_CLASS}>Order</legend>
        {/* Desktop puts each label beside its menu, so the options fit
            above the Print bar without scrolling. */}
        <div className={ORDER_GRID_CLASS}>
          <label htmlFor={`${id}-group`} className={ORDER_LABEL_CLASS}>
            Group by
          </label>
          <select
            id={`${id}-group`}
            value={settings.groupBy ?? NONE}
            onChange={(event) => {
              const groupBy = parseGroupField(event.target.value);
              onSettingsChange({
                groupBy,
                groupTag:
                  groupBy === "tag" ? (settings.groupTag ?? firstTag) : null,
              });
            }}
            className={SELECT_CLASS}
          >
            <option value={NONE}>None</option>
            {fields(false).map((field) => (
              <option key={field} value={field}>
                {fieldLabel(field)}
              </option>
            ))}
          </select>
          {settings.groupBy === "tag" ? (
            <TagTypeSelect
              id={`${id}-group-tag`}
              value={settings.groupTag}
              tagTypes={tagTypes}
              onChange={(groupTag) => onSettingsChange({ groupTag })}
            />
          ) : null}

          <label htmlFor={`${id}-sort`} className={ORDER_LABEL_CLASS}>
            Sort by
          </label>
          <select
            id={`${id}-sort`}
            value={settings.sortBy}
            onChange={(event) => {
              const sortBy = parseSortField(event.target.value);
              if (sortBy === null) return;
              onSettingsChange({
                sortBy,
                sortTag:
                  sortBy === "tag" ? (settings.sortTag ?? firstTag) : null,
                reverse: false,
              });
            }}
            className={SELECT_CLASS}
          >
            {fields(true).map((field) => (
              <option key={field} value={field}>
                {fieldLabel(field)}
              </option>
            ))}
          </select>
          {settings.sortBy === "tag" ? (
            <TagTypeSelect
              id={`${id}-sort-tag`}
              value={settings.sortTag}
              tagTypes={tagTypes}
              onChange={(sortTag) => onSettingsChange({ sortTag })}
            />
          ) : null}

          <label htmlFor={`${id}-dir`} className={ORDER_LABEL_CLASS}>
            Direction
          </label>
          <select
            id={`${id}-dir`}
            value={settings.reverse ? "reverse" : "forward"}
            onChange={(event) =>
              onSettingsChange({ reverse: event.target.value === "reverse" })
            }
            className={SELECT_CLASS}
          >
            <option value="forward">{forward}</option>
            <option value="reverse">{backward}</option>
          </select>

          <label htmlFor={`${id}-split`} className={ORDER_LABEL_CLASS}>
            Split pages by
          </label>
          <select
            id={`${id}-split`}
            value={settings.splitBy ?? NONE}
            onChange={(event) => {
              const splitBy = parseGroupField(event.target.value);
              onSettingsChange({
                splitBy,
                splitTag:
                  splitBy === "tag" ? (settings.splitTag ?? firstTag) : null,
              });
            }}
            className={SELECT_CLASS}
          >
            <option value={NONE}>None</option>
            {fields(false).map((field) => (
              <option key={field} value={field}>
                {fieldLabel(field)}
              </option>
            ))}
          </select>
          {settings.splitBy === "tag" ? (
            <TagTypeSelect
              id={`${id}-split-tag`}
              value={settings.splitTag}
              tagTypes={tagTypes}
              onChange={(splitTag) => onSettingsChange({ splitTag })}
            />
          ) : null}
        </div>
      </fieldset>

      <fieldset className="flex min-w-0 flex-col">
        <legend className={LEGEND_CLASS}>Include</legend>
        {(
          [
            ["description", "Issue description"],
            ["notes", "Notes line"],
          ] as const
        ).map(([key, label]) => (
          <label
            key={key}
            className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm md:min-h-9"
          >
            <input
              type="checkbox"
              checked={settings[key]}
              onChange={(event) => {
                const checked = event.target.checked;
                onSettingsChange(
                  key === "description"
                    ? { description: checked }
                    : { notes: checked }
                );
              }}
              className="size-4 accent-primary"
            />
            {label}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

export interface PrintDefaultsControlsProps {
  signedIn: boolean;
  /** The settings match the person's print defaults (9.17). */
  isSaved: boolean;
  saveState: SaveState;
  saveError: string | null;
  onSave: () => void;
  /** The settings already match what Reset returns to. */
  isReset: boolean;
  onReset: () => void;
  /** Phone controls are taller, for touch. */
  compact: boolean;
}

/**
 * Save as default and Reset to default (issues-list 9.16, 9.17, 9.32). On
 * desktop they sit in the bar with Print, so they never scroll away.
 */
export function PrintDefaultsControls({
  signedIn,
  isSaved,
  saveState,
  saveError,
  onSave,
  isReset,
  onReset,
  compact,
}: PrintDefaultsControlsProps): React.JSX.Element {
  const id = React.useId();
  const saveDisabled = !signedIn || isSaved || saveState === "saving";
  const saveLabel =
    saveState === "saving"
      ? "Saving…"
      : signedIn && isSaved
        ? "Saved as default"
        : "Save as default";
  const buttonClass = (disabled: boolean): string =>
    cn(
      "inline-flex flex-1 items-center justify-center rounded-md px-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      compact ? "h-8" : "h-11 border border-input",
      disabled ? "cursor-default text-muted-foreground" : "hover:bg-muted"
    );
  const note =
    saveState === "error" && saveError ? (
      <span className="inline-flex items-start justify-center gap-1 text-destructive-text">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {saveError}
      </span>
    ) : signedIn ? null : (
      <span id={`${id}-save-reason`} className="text-muted-foreground">
        Sign in to save defaults
      </span>
    );
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={saveDisabled ? undefined : onSave}
          aria-disabled={saveDisabled}
          aria-describedby={signedIn ? undefined : `${id}-save-reason`}
          className={buttonClass(saveDisabled)}
        >
          {saveLabel}
        </button>
        <button
          type="button"
          onClick={isReset ? undefined : onReset}
          aria-disabled={isReset}
          className={buttonClass(isReset)}
        >
          Reset to default
        </button>
      </div>
      <span aria-live="polite" className="text-center text-xs">
        {note}
      </span>
    </div>
  );
}
