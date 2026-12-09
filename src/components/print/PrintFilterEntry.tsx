"use client";

import type * as React from "react";
import { X } from "lucide-react";
import { FilterPicker } from "~/components/list-view/FilterPicker";
import {
  filterValueText,
  resetFilter,
  type ListFilterModel,
} from "~/components/list-view/types";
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
import { cn } from "~/lib/utils";

const ENTRY_TRIGGER_CLASS =
  "flex min-h-11 min-w-0 flex-1 items-center rounded-md px-2.5 py-3 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9 md:py-2";
const SHEET_CLASS =
  "bg-card data-[vaul-drawer-direction=bottom]:max-h-[92dvh] data-[vaul-drawer-direction=bottom]:rounded-t-2xl";

/** A filter's name and value; a long value wraps onto more lines. */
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

export interface PrintFilterEntryProps {
  filter: ListFilterModel;
  /** Phones open the filter in a bottom sheet with 44px rows. */
  phone: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
  /** The phone sheet's description, such as "Choose which issues print." */
  description: string;
  /** The entry's surface. */
  className?: string;
}

/**
 * One filter on a print page (issues-list 9.5, coin-door-stickers §4.4): its
 * value opens the list's own control, as a popover on desktop and, on
 * phones, the bottom sheet with 44px rows the list's own phone filters use
 * (list-views 7.5, 7.9). The × removes it.
 */
export function PrintFilterEntry({
  filter,
  phone,
  open,
  onOpenChange,
  onRemove,
  description,
  className,
}: PrintFilterEntryProps): React.JSX.Element {
  const value = filterValueText(filter);
  const face = <EntryFace label={filter.label} value={value} />;
  return (
    <li
      className={cn(
        "flex items-start rounded-md border border-border bg-background text-sm",
        className
      )}
    >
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
                {description}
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
