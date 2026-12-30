"use client";

import type React from "react";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, type LucideIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
  APRON_CARD_SIZES,
  APRON_CARD_TEMPLATES,
  type ApronCardContent,
  type ApronCardSize,
  type ApronCardTemplate,
} from "~/lib/machines/apron-card";
import { cn } from "~/lib/utils";
import { ApronCardFace } from "./ApronCardFace";
import { ApronCardPreview } from "./ApronCardPreview";

/** A saved card as Print… and Export render it, never unsaved edits (spec §9.1). */
export interface SavedCardFace {
  id: string;
  name: string;
  size: ApronCardSize;
  template: ApronCardTemplate;
  content: ApronCardContent;
}

/** What Print… and Export both need from the Apron card tab. */
export interface SavedCardChoice {
  machineName: string;
  scanUrl: string;
  cards: readonly SavedCardFace[];
  /** The card chosen when the dialog opens. */
  initialCardId: string | null;
}

interface SavedCardDialogProps extends SavedCardChoice {
  /** The button that opens the dialog. */
  trigger: { icon: LucideIcon; label: string };
  title: string;
  /** Ticked to use a card that does not fit, such as "Print with text cut off". */
  overrideLabel: string;
  /** Cards marked as in the viewer's print queue (§13.2). */
  queued?: ReadonlySet<string> | undefined;
  /**
   * What the dialog does with the chosen card. `blocked` until the card is
   * known to fit or the override is ticked.
   */
  children: (card: SavedCardFace, blocked: boolean) => React.ReactNode;
}

/**
 * The dialog Print… and Export share (spec §9.4–§9.6): every saved card, each
 * that does not fit marked, and a preview of the chosen card that every action
 * applies to. A card that does not fit is used only once the override is
 * ticked, and the tick resets each time the dialog opens (§9.5).
 */
export function SavedCardDialog({
  machineName,
  scanUrl,
  cards,
  initialCardId,
  trigger: { icon: TriggerIcon, label: triggerLabel },
  title,
  overrideLabel,
  queued,
  children,
}: SavedCardDialogProps): React.JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [override, setOverride] = useState(false);
  // Measured while the dialog is open, one hidden face per card (§9.4).
  const [overflowing, setOverflowing] = useState<Record<string, boolean>>({});
  // Cards whose hidden face has loaded its fonts and fitted its title; an
  // earlier overflow report may come from the fallback font.
  const [ready, setReady] = useState<Record<string, true>>({});

  const chosen = cards.find((card) => card.id === chosenId) ?? cards[0] ?? null;
  const chosenOverflows = chosen ? overflowing[chosen.id] === true : false;
  // Until its hidden face is ready, a card is not known to fit.
  const measured = chosen ? ready[chosen.id] === true : false;
  const blocked = !measured || (chosenOverflows && !override);

  const handleOpenChange = (next: boolean): void => {
    if (next) {
      setChosenId(
        cards.some((card) => card.id === initialCardId)
          ? initialCardId
          : (cards[0]?.id ?? null)
      );
      setOverride(false);
      setOverflowing({});
      setReady({});
    }
    setOpen(next);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange} dirty={false}>
        <DialogTrigger asChild>
          <Button variant="outline" size="sm" disabled={cards.length === 0}>
            <TriggerIcon className="size-4" aria-hidden="true" />
            {triggerLabel}
          </Button>
        </DialogTrigger>
        <DialogContent className="gap-0 p-0 sm:max-w-3xl">
          <DialogHeader className="border-b border-outline-variant px-5 py-4 pr-12 text-left">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{machineName}</DialogDescription>
          </DialogHeader>
          <div className="@container">
            <div className="flex flex-col @xl:flex-row">
              <fieldset className="flex shrink-0 flex-col gap-1 border-b border-outline-variant p-4 @xl:w-60 @xl:border-r @xl:border-b-0">
                <legend className="float-left mb-1.5 w-full text-xs font-medium text-muted-foreground">
                  Saved card
                </legend>
                {cards.map((card) => {
                  const selected = card.id === chosen?.id;
                  return (
                    <label
                      key={card.id}
                      aria-label={card.name}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm",
                        selected ? "bg-muted" : "hover:bg-muted/50"
                      )}
                    >
                      <input
                        type="radio"
                        name={`${id}-card`}
                        checked={selected}
                        onChange={() => {
                          setChosenId(card.id);
                        }}
                        className="size-4 shrink-0 accent-primary"
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">
                          {card.name}
                        </span>
                        <span className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
                          <span>{APRON_CARD_SIZES[card.size].label}</span>
                          {queued?.has(card.id) ? (
                            <span className="text-primary">Queued</span>
                          ) : null}
                          {overflowing[card.id] ? (
                            <span className="text-warning">
                              Doesn&apos;t fit
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>

              {chosen ? (
                <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 @xl:p-5">
                  <div className="flex flex-col gap-0.5">
                    <span className="font-semibold">{chosen.name}</span>
                    <span className="text-sm text-muted-foreground">
                      {APRON_CARD_SIZES[chosen.size].label} ·{" "}
                      {APRON_CARD_SIZES[chosen.size].dimensions} ·{" "}
                      {APRON_CARD_TEMPLATES[chosen.template].label}
                    </span>
                  </div>
                  <div className="rounded-lg bg-card p-3">
                    <ApronCardPreview
                      key={chosen.id}
                      content={chosen.content}
                      size={chosen.size}
                      template={chosen.template}
                      scanUrl={scanUrl}
                      outlined
                      className="flex justify-center"
                    />
                  </div>
                  {chosenOverflows ? (
                    <div className="flex items-center gap-2.5">
                      <Checkbox
                        id={`${id}-override`}
                        checked={override}
                        onCheckedChange={(checked) => {
                          setOverride(checked === true);
                        }}
                      />
                      <Label
                        htmlFor={`${id}-override`}
                        className="flex items-center gap-1.5 font-normal"
                      >
                        <AlertTriangle
                          className="size-4 text-warning"
                          aria-hidden="true"
                        />
                        {overrideLabel}
                      </Label>
                    </div>
                  ) : null}
                  {children(chosen, blocked)}
                </div>
              ) : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {open
        ? createPortal(
            <div
              aria-hidden="true"
              className="pointer-events-none fixed top-0 -left-[10000px]"
            >
              {cards.map((card) => (
                <ApronCardFace
                  key={card.id}
                  content={card.content}
                  size={card.size}
                  template={card.template}
                  scanUrl={scanUrl}
                  onReady={() => {
                    setReady((current) =>
                      current[card.id]
                        ? current
                        : { ...current, [card.id]: true }
                    );
                  }}
                  onOverflowChange={(value) => {
                    setOverflowing((current) =>
                      current[card.id] === value
                        ? current
                        : { ...current, [card.id]: value }
                    );
                  }}
                />
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
