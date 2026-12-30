"use client";

import type React from "react";
import { useTransition } from "react";
import Link from "next/link";
import { Check, ListPlus, Printer } from "lucide-react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import {
  apronCardPrintHref,
  PRINT_ACTION_LABEL,
  printApronCards,
} from "~/lib/printables";
import { setApronCardsQueuedAction } from "~/app/(app)/m/apron-cards/actions";
import { countOf } from "./export-batch";
import {
  SavedCardDialog,
  type SavedCardChoice,
  type SavedCardFace,
} from "./SavedCardDialog";

interface ApronCardPrintDialogProps extends SavedCardChoice {
  machineInitials: string;
  /** Which of `cards` are in the viewer's print queue (§13.2). */
  queued: ReadonlySet<string>;
  /** How many cards the viewer's print queue holds across all machines. */
  queueCount: number;
  /** A card joined or left the queue, which now holds `queueCount` cards. */
  onQueuedChange: (cardId: string, queued: boolean, queueCount: number) => void;
}

/**
 * Print… on a machine's Apron card tab (spec §9.6, §13.2): prints the chosen
 * saved card, or adds it to the viewer's print queue or removes it.
 */
export function ApronCardPrintDialog({
  machineInitials,
  queued,
  queueCount,
  onQueuedChange,
  ...choice
}: ApronCardPrintDialogProps): React.JSX.Element {
  const [isQueueing, startQueueing] = useTransition();

  const toggleQueued = (card: SavedCardFace): void => {
    const next = !queued.has(card.id);
    startQueueing(async () => {
      const result = await setApronCardsQueuedAction({
        cardIds: [card.id],
        queued: next,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      onQueuedChange(card.id, next, result.value.queuedCount);
    });
  };

  return (
    <SavedCardDialog
      {...choice}
      trigger={{ icon: Printer, label: PRINT_ACTION_LABEL }}
      title="Print apron card"
      overrideLabel="Print with text cut off"
      queued={queued}
    >
      {(chosen, blocked) => (
        <>
          <div className="flex flex-wrap gap-2">
            {blocked ? (
              <Button variant="outline" disabled>
                <Printer aria-hidden="true" />
                Print
              </Button>
            ) : (
              <Button variant="outline" asChild>
                <a
                  href={apronCardPrintHref(machineInitials, chosen.id)}
                  target="_blank"
                  rel="noopener"
                >
                  <Printer aria-hidden="true" />
                  Print
                </a>
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-outline-variant pt-4">
            {queued.has(chosen.id) ? (
              <>
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-primary">
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {chosen.name} is in your print queue
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isQueueing}
                  onClick={() => toggleQueued(chosen)}
                >
                  Remove
                </Button>
              </>
            ) : (
              <Button
                variant="outline"
                className="h-auto min-h-9 border-primary py-1.5 whitespace-normal"
                disabled={isQueueing}
                onClick={() => toggleQueued(chosen)}
              >
                <ListPlus className="text-primary" aria-hidden="true" />
                Add {chosen.name} to print queue
              </Button>
            )}
            <Link
              href={printApronCards().href}
              className="ml-auto text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Your print queue: {countOf(queueCount, "card", "cards")}
            </Link>
          </div>
        </>
      )}
    </SavedCardDialog>
  );
}
