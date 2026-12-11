"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Loader2, MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";
import { markFocusReturn } from "./focus-return";
import { NameTooltip } from "./NameTooltip";

/** One entry in an item's ⋯ menu: text only (design-bible §26.3). */
export type ItemMenuEntry = {
  key: string;
  /** Ends in "…" only when the entry asks for more input; Delete never does. */
  label: string;
  destructive?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Why the entry is disabled, shown under its label and read with it. */
  disabledReason?: string | undefined;
  /** The entry's action is running; it shows a spinner and is disabled. */
  busy?: boolean | undefined;
  /** The entry is the current choice, such as the view being shown. */
  current?: boolean | undefined;
  /**
   * The entry is one of a set of exclusive choices, such as a person's role:
   * true for the one in effect, which shows a check, false for the others.
   */
  checked?: boolean | undefined;
  /**
   * With `checked`, the entry is an on/off setting of its own rather than one
   * of a set of choices, such as a person being the Organization account.
   */
  toggle?: boolean | undefined;
  /**
   * The entry moves focus itself, into an editor or a dialog, so the menu
   * leaves focus there rather than returning it to its button.
   */
  keepsFocus?: boolean | undefined;
  testId?: string | undefined;
} & (
  | { href: string }
  | { onSelect: () => void }
  /** A submenu of further entries, such as a card to copy from. */
  | { submenu: readonly ItemMenuEntry[] }
);

/**
 * A group of entries, a divider between groups, optionally titled. A titled
 * section may carry a note under its title, such as why its entries are
 * disabled, said once rather than under each entry.
 */
export type ItemMenuSection =
  | readonly ItemMenuEntry[]
  | {
      label: string;
      note?: string | undefined;
      entries: readonly ItemMenuEntry[];
    };

interface ItemActionsMenuProps {
  /** The button's name, "<item> actions", such as "Comment actions". */
  label: string;
  /** Ids of elements that say which item, read after the name. */
  describedBy?: string | undefined;
  /** Text that says which item, read after the name, when no element does. */
  description?: string | undefined;
  /**
   * The menu's entries in sections. A section of only destructive entries
   * goes last, after a divider.
   */
  sections: readonly ItemMenuSection[];
  /**
   * The record's name, shown at the top of the menu, such as a person's on
   * a Table line (list-views §6.6).
   */
  title?: string | undefined;
  /** A second line under the title, such as the person's email. */
  subtitle?: string | undefined;
  /**
   * False when choosing an entry moves focus somewhere the menu must not pull
   * it back from, such as an editor that raises the iOS keyboard.
   */
  modal?: boolean | undefined;
  align?: "start" | "end" | undefined;
  /** The ⋯ button, for a caller that returns focus to it later. */
  triggerRef?: React.Ref<HTMLButtonElement> | undefined;
  /** Position only, such as negative margins in a dense row. */
  triggerClassName?: string | undefined;
  testId?: string | undefined;
}

// An array has an `entries` method, so a titled section is told apart by
// not being an array.
function isTitled(
  section: ItemMenuSection
): section is Exclude<ItemMenuSection, readonly ItemMenuEntry[]> {
  return !Array.isArray(section);
}

function entriesOf(section: ItemMenuSection): readonly ItemMenuEntry[] {
  return isTitled(section) ? section.entries : section;
}

function isDestructiveSection(section: ItemMenuSection): boolean {
  const entries = entriesOf(section);
  return (
    entries.length > 0 && entries.every((entry) => entry.destructive === true)
  );
}

// A borderless icon button, 32px on desktop and 44px on phones, with a hover
// and pressed background (design-bible §26.2).
const triggerClass =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-transparent bg-transparent text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:bg-muted data-[state=open]:bg-muted disabled:opacity-60 motion-reduce:transition-none md:size-8";

function EntryLabel({
  entry,
  reasonId,
}: {
  entry: ItemMenuEntry;
  reasonId: string;
}): React.JSX.Element {
  const showReason =
    entry.disabled === true && entry.disabledReason !== undefined;
  return (
    <>
      {entry.checked === undefined ? null : (
        <span className="flex size-4 shrink-0 items-center justify-center">
          {entry.checked ? (
            <Check aria-hidden="true" className="size-4 text-primary" />
          ) : null}
        </span>
      )}
      <span className="flex min-w-0 flex-col">
        <span>{entry.label}</span>
        {showReason ? (
          <span id={reasonId} className="text-xs text-muted-foreground">
            {entry.disabledReason}
          </span>
        ) : null}
      </span>
      {entry.busy ? (
        <Loader2
          aria-hidden="true"
          className="ml-auto size-4 animate-spin motion-reduce:animate-none"
        />
      ) : null}
    </>
  );
}

function MenuEntry({
  entry,
  onChoose,
  noteId,
}: {
  entry: ItemMenuEntry;
  /** Records the choice before the menu closes. */
  onChoose: (entry: ItemMenuEntry) => void;
  /** The section's note, read with a disabled entry that gives no reason. */
  noteId?: string | undefined;
}): React.JSX.Element {
  const reasonId = React.useId();
  const disabled = entry.disabled === true || entry.busy === true;
  const variant: "destructive" | "default" = entry.destructive
    ? "destructive"
    : "default";
  const common = {
    disabled,
    variant,
    "aria-describedby":
      entry.disabled === true
        ? entry.disabledReason !== undefined
          ? reasonId
          : noteId
        : undefined,
    "data-testid": entry.testId,
    className: cn(
      "max-md:min-h-11",
      entry.current === true && "font-semibold text-primary"
    ),
  };
  if ("submenu" in entry) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger
          disabled={disabled}
          data-testid={entry.testId}
          className="max-md:min-h-11"
        >
          {entry.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {entry.submenu.map((child) => (
            <MenuEntry key={child.key} entry={child} onChoose={onChoose} />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  if ("href" in entry) {
    return (
      <DropdownMenuItem {...common} asChild>
        <Link
          href={entry.href}
          aria-current={entry.current === true ? "true" : undefined}
        >
          <EntryLabel entry={entry} reasonId={reasonId} />
        </Link>
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem
      {...common}
      {...(entry.checked === undefined
        ? {}
        : {
            role: entry.toggle === true ? "menuitemcheckbox" : "menuitemradio",
            "aria-checked": entry.checked,
          })}
      onSelect={() => {
        onChoose(entry);
        entry.onSelect();
      }}
    >
      <EntryLabel entry={entry} reasonId={reasonId} />
    </DropdownMenuItem>
  );
}

/**
 * An item's ⋯ menu (design-bible §26.3), such as a comment's or a settings
 * set's: a borderless ⋯ button named for the item, with a tooltip on
 * desktop, opening a dropdown at every width. Closing it returns focus to
 * the button unless the chosen entry moved focus itself.
 */
export function ItemActionsMenu({
  label,
  describedBy,
  description,
  sections,
  title,
  subtitle,
  modal,
  align = "end",
  triggerRef,
  triggerClassName,
  testId,
}: ItemActionsMenuProps): React.JSX.Element {
  const descriptionId = React.useId();
  const noteIdBase = React.useId();
  const keepFocusRef = React.useRef(false);
  // The ⋯ button, kept here as well as in the caller's ref, so closing the
  // menu can mark the focus it hands back (focus-return).
  const ownTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  // The caller's ref as of the last commit, read by a callback ref of
  // stable identity, so an inline callback ref is not detached and
  // reattached on every render. Updated in an effect, never during render.
  const callerRef = React.useRef(triggerRef);
  React.useLayoutEffect(() => {
    callerRef.current = triggerRef;
  }, [triggerRef]);
  const setTrigger = React.useCallback((node: HTMLButtonElement | null) => {
    ownTriggerRef.current = node;
    const ref = callerRef.current;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, []);
  const shown = sections.filter((section) => entriesOf(section).length > 0);
  const ordered = [
    ...shown.filter((section) => !isDestructiveSection(section)),
    ...shown.filter(isDestructiveSection),
  ];
  const describedByIds =
    [describedBy, description !== undefined ? descriptionId : undefined]
      .filter((id) => id !== undefined)
      .join(" ") || undefined;
  // While an entry's action runs, the ⋯ that started it spins and is
  // disabled, as page actions' ⋯ does (design-bible §26.2).
  const busy = ordered.some((section) =>
    entriesOf(section).some((entry) => entry.busy === true)
  );
  const onChoose = (entry: ItemMenuEntry): void => {
    keepFocusRef.current = entry.keepsFocus === true;
  };

  return (
    <DropdownMenu modal={modal}>
      {/* The tooltip wraps the trigger, so the button's description stays
            exactly its own and focus coming back on close opens no tooltip
            (NameTooltip). */}
      <NameTooltip label={label} className={triggerClassName}>
        <DropdownMenuTrigger asChild>
          <button
            ref={setTrigger}
            type="button"
            aria-label={label}
            aria-describedby={describedByIds}
            aria-busy={busy ? true : undefined}
            disabled={busy}
            data-testid={testId}
            className={triggerClass}
          >
            {busy ? (
              <Loader2
                aria-hidden="true"
                className="size-[18px] animate-spin motion-reduce:animate-none md:size-4"
              />
            ) : (
              <MoreHorizontal
                aria-hidden="true"
                className="size-[18px] md:size-4"
              />
            )}
          </button>
        </DropdownMenuTrigger>
      </NameTooltip>
      {description !== undefined ? (
        <span id={descriptionId} hidden>
          {description}
        </span>
      ) : null}
      <DropdownMenuContent
        align={align}
        onCloseAutoFocus={(event) => {
          if (keepFocusRef.current) {
            keepFocusRef.current = false;
            event.preventDefault();
            return;
          }
          // Radix refocuses the button right after this, unless the menu was
          // dismissed by an outside interaction; that focus is a return. A
          // mark the focus does not take lapses at once (focus-return).
          markFocusReturn(ownTriggerRef.current);
        }}
      >
        {title === undefined ? null : (
          <>
            <DropdownMenuLabel className="text-foreground">
              <span className="block font-semibold">{title}</span>
              {subtitle === undefined ? null : (
                <span className="block font-normal break-all text-muted-foreground">
                  {subtitle}
                </span>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        {ordered.map((section, index) => (
          <React.Fragment
            key={entriesOf(section)
              .map((e) => e.key)
              .join("|")}
          >
            {index > 0 ? <DropdownMenuSeparator /> : null}
            {isTitled(section) ? (
              <DropdownMenuLabel>
                <span className="block">{section.label}</span>
                {section.note === undefined ? null : (
                  <span
                    id={`${noteIdBase}-${index}`}
                    className="block text-xs font-normal text-muted-foreground"
                  >
                    {section.note}
                  </span>
                )}
              </DropdownMenuLabel>
            ) : null}
            {entriesOf(section).map((entry) => (
              <MenuEntry
                key={entry.key}
                entry={entry}
                onChoose={onChoose}
                noteId={
                  isTitled(section) && section.note !== undefined
                    ? `${noteIdBase}-${index}`
                    : undefined
                }
              />
            ))}
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
