"use client";

import * as React from "react";
import { Plus, X } from "lucide-react";
import { ListSearchField } from "~/components/list-view/ListSearchField";
import type { ListFilterModel } from "~/components/list-view/types";
import { MachineCombobox } from "~/components/machines/MachineCombobox";
import { PrintFilterEntry } from "~/components/print/PrintFilterEntry";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/ui/popover";
import {
  stickerOwnerLine,
  type StickerMachine,
} from "~/lib/machines/stickers/run";
import { cn } from "~/lib/utils";

const LEGEND_CLASS =
  "mb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase";
const BOX_CLASS =
  "mt-2 flex flex-col rounded-md border border-border bg-background py-1";
const REMOVE_CLASS =
  "flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:size-8";

export interface StickerOptionsPanelProps {
  /** From filters' search, or null once removed (§4.4). */
  search: string | null;
  onSearch: (query: string) => void;
  onRemoveSearch: () => void;
  /** From filters' filters, in the Machines list's order. */
  filters: readonly ListFilterModel[];
  /** Machines list filters not yet in From filters (machine-views §3.12). */
  addable: readonly ListFilterModel[];
  onAddFilter: (id: string) => void;
  onRemoveFilter: (filter: ListFilterModel) => void;
  /** From filters' machines, in name order. */
  fromMachines: readonly StickerMachine[];
  unchecked: ReadonlySet<string>;
  onCheck: (initials: string, checked: boolean) => void;
  /** Whether From filters has any search or filter (§4.7). */
  hasFilters: boolean;
  added: readonly StickerMachine[];
  /** Every machine, in name order, for Add machines. */
  machines: readonly StickerMachine[];
  onAdd: (initials: string) => void;
  onRemoveAdded: (initials: string) => void;
  onClearAdded: () => void;
  /** From filters' machines whose owner line is unchecked. */
  noOwnerFrom: ReadonlySet<string>;
  /** Added by hand's machines whose owner line is unchecked. */
  noOwnerAdded: ReadonlySet<string>;
  onOwnerLine: (
    list: "from" | "added",
    initials: string,
    checked: boolean
  ) => void;
  spares: boolean;
  showOwner: boolean;
  /** The Organization account's display name, or null for none (§2.7). */
  organizationName: string | null;
  onOptions: (patch: { spares?: boolean; showOwner?: boolean }) => void;
  /** Phones get 44px rows and bottom sheets. */
  phone: boolean;
}

/** A machine's name, wrapping rather than truncating, and its initials (§4.10). */
function MachineName({
  machine,
  muted,
}: {
  machine: StickerMachine;
  muted?: boolean;
}): React.JSX.Element {
  return (
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      {machine.name}{" "}
      <span
        className={cn(
          "text-muted-foreground",
          muted && "text-muted-foreground/80"
        )}
      >
        {machine.initials}
      </span>
    </span>
  );
}

/**
 * A row's second line: the owner line exactly as its sticker prints it,
 * with a checkbox to leave it off that one sticker (§4.10, §4.18). Many
 * owners' names are poorly filled in, so this is where a person checks them
 * before printing. A machine whose sticker has no owner line says so.
 */
function OwnerLine({
  machine,
  organizationName,
  checked,
  onChange,
}: {
  machine: StickerMachine;
  organizationName: string | null;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  const line = stickerOwnerLine(machine, organizationName);
  if (line === null) {
    return <span className="text-xs text-muted-foreground">No owner</span>;
  }
  return (
    <label
      className={cn(
        "inline-flex cursor-pointer items-start gap-1.5 py-1 text-xs leading-4 text-muted-foreground md:py-0",
        !checked && "opacity-60"
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-3.5 shrink-0 accent-primary"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {line}
        <span className="sr-only">, on the {machine.name} sticker</span>
      </span>
    </label>
  );
}

/**
 * Print stickers' Machines and Options (coin-door-stickers §4.3–§4.11):
 * From filters, Added by hand, then the two Options.
 */
export function StickerOptionsPanel({
  search,
  onSearch,
  onRemoveSearch,
  filters,
  addable,
  onAddFilter,
  onRemoveFilter,
  fromMachines,
  unchecked,
  onCheck,
  hasFilters,
  added,
  machines,
  onAdd,
  onRemoveAdded,
  onClearAdded,
  noOwnerFrom,
  noOwnerAdded,
  onOwnerLine,
  spares,
  showOwner,
  organizationName,
  onOptions,
  phone,
}: StickerOptionsPanelProps): React.JSX.Element {
  const id = React.useId();
  const [openFilter, setOpenFilter] = React.useState<string | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  // Picking a filter opens its control, which takes focus; closing the menu
  // any other way returns focus to Add filter.
  const picked = React.useRef(false);
  const printing = fromMachines.filter(
    (machine) => !unchecked.has(machine.initials)
  ).length;
  const addedSet = new Set(added.map((machine) => machine.initials));
  const addOptions = machines
    .filter((machine) => !addedSet.has(machine.initials))
    .map((machine) => ({
      value: machine.initials,
      name: machine.name,
      initials: machine.initials,
    }));

  return (
    <div className="flex flex-col gap-6">
      <fieldset className="flex min-w-0 flex-col">
        <legend className={LEGEND_CLASS}>Machines</legend>
        <div className="flex items-baseline justify-between gap-2">
          <h3 id={`${id}-from`} className="text-sm font-semibold">
            From filters
          </h3>
          {hasFilters ? (
            <span className="text-xs text-muted-foreground">
              {printing} of {fromMachines.length} print
            </span>
          ) : null}
        </div>
        {search !== null || filters.length > 0 ? (
          <ul
            aria-label="From filters' search and filters"
            className="mt-1.5 flex flex-col gap-1.5"
          >
            {search === null ? null : (
              <li className="flex items-center gap-1 rounded-md bg-muted p-1 text-sm">
                <div className="min-w-0 flex-1">
                  <ListSearchField
                    id={`${id}-search`}
                    label="Search machines"
                    value={search}
                    onSearch={onSearch}
                  />
                </div>
                <button
                  type="button"
                  aria-label="Remove search"
                  onClick={onRemoveSearch}
                  className={REMOVE_CLASS}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            )}
            {filters.map((filter) => (
              <PrintFilterEntry
                key={filter.id}
                filter={filter}
                phone={phone}
                description="Choose which machines print."
                className="border-0 bg-muted"
                open={openFilter === filter.id}
                onOpenChange={(open) => setOpenFilter(open ? filter.id : null)}
                onRemove={() => onRemoveFilter(filter)}
              />
            ))}
          </ul>
        ) : null}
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
        {!hasFilters ? (
          <p className="mt-2 text-sm text-muted-foreground">None</p>
        ) : fromMachines.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            No matching machines
          </p>
        ) : (
          <ul
            aria-labelledby={`${id}-from`}
            className={cn(
              BOX_CLASS,
              "sticker-print__options max-h-[200px] overflow-y-auto"
            )}
          >
            {fromMachines.map((machine) => {
              const checked = !unchecked.has(machine.initials);
              return (
                <li
                  key={machine.initials}
                  className="flex flex-col p-3 md:px-2.5 md:py-2"
                >
                  <label
                    className={cn(
                      "flex cursor-pointer items-start gap-3 text-sm leading-5 md:gap-2.5",
                      !checked && "text-muted-foreground"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) =>
                        onCheck(machine.initials, event.target.checked)
                      }
                      className="mt-px size-[18px] shrink-0 accent-primary md:mt-0.5 md:size-4"
                    />
                    <MachineName machine={machine} muted={!checked} />
                  </label>
                  {showOwner ? (
                    // Lined up with the name, past the print checkbox.
                    <div className="mt-0.5 pl-[30px] md:pl-[26px]">
                      <OwnerLine
                        machine={machine}
                        organizationName={organizationName}
                        checked={!noOwnerFrom.has(machine.initials)}
                        onChange={(next) =>
                          onOwnerLine("from", machine.initials, next)
                        }
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-5 flex items-center justify-between gap-2">
          <h3 id={`${id}-added`} className="text-sm font-semibold">
            Added by hand
          </h3>
          <button
            type="button"
            onClick={added.length > 0 ? onClearAdded : undefined}
            aria-disabled={added.length === 0}
            className={cn(
              "-mr-3 h-11 rounded-md px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:-mr-2 md:h-8 md:px-2",
              added.length === 0
                ? "cursor-default text-muted-foreground"
                : "hover:bg-muted"
            )}
          >
            Clear
          </button>
        </div>
        <div className="mt-1">
          <MachineCombobox
            id={`${id}-add`}
            machines={addOptions}
            value=""
            onValueChange={onAdd}
            placeholder="Add machines"
            ariaLabel="Add machines"
            triggerTestId="sticker-add-machine"
            valueInputTestId="sticker-add-machine-input"
            triggerClassName="h-11 bg-background md:h-9"
          />
        </div>
        {added.length > 0 ? (
          <ul aria-labelledby={`${id}-added`} className={BOX_CLASS}>
            {added.map((machine) => (
              <li
                key={machine.initials}
                className="flex items-start gap-2 pl-3 text-sm md:py-0.5 md:pr-0.5 md:pl-2.5"
              >
                <div className="flex min-w-0 flex-1 flex-col py-3 leading-5 md:py-1.5">
                  <MachineName machine={machine} />
                  {showOwner ? (
                    <div className="mt-0.5">
                      <OwnerLine
                        machine={machine}
                        organizationName={organizationName}
                        checked={!noOwnerAdded.has(machine.initials)}
                        onChange={(next) =>
                          onOwnerLine("added", machine.initials, next)
                        }
                      />
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${machine.name}`}
                  onClick={() => onRemoveAdded(machine.initials)}
                  className={REMOVE_CLASS}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </fieldset>

      <fieldset className="flex min-w-0 flex-col">
        <legend className={LEGEND_CLASS}>Options</legend>
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm md:min-h-9">
          <input
            type="checkbox"
            checked={spares}
            onChange={(event) => onOptions({ spares: event.target.checked })}
            className="size-4 accent-primary"
          />
          Fill empty positions with spares
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm md:min-h-9">
          <input
            type="checkbox"
            checked={showOwner}
            onChange={(event) => onOptions({ showOwner: event.target.checked })}
            className="size-4 accent-primary"
          />
          Show owner
        </label>
      </fieldset>
    </div>
  );
}
