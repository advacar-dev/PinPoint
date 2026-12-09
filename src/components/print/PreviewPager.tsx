"use client";

import type * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "~/components/ui/button";

/**
 * A print preview's Previous and Next, around "Page 2 of 5" (issues-list
 * 9.19) or "Sheet 2 of 5" (coin-door-stickers §4.13). Compact is the
 * phone's: icon buttons, 44px.
 */
export function PreviewPager({
  noun,
  index,
  count,
  onIndex,
  compact,
}: {
  /** What is shown one at a time, in lower case: "page" or "sheet". */
  noun: string;
  /** The shown one, from 0. */
  index: number;
  count: number;
  onIndex: (index: number) => void;
  compact: boolean;
}): React.JSX.Element {
  const title = noun.charAt(0).toUpperCase() + noun.slice(1);
  return (
    <nav aria-label={`Preview ${noun}s`} className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size={compact ? "icon" : "sm"}
        className={compact ? "size-11" : undefined}
        aria-label={compact ? `Previous ${noun}` : undefined}
        disabled={index === 0}
        onClick={() => onIndex(index - 1)}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {compact ? null : "Previous"}
      </Button>
      <span
        aria-live="polite"
        className="min-w-24 text-center text-sm font-semibold whitespace-nowrap"
      >
        {title} {index + 1} of {count}
      </span>
      <Button
        type="button"
        variant="ghost"
        size={compact ? "icon" : "sm"}
        className={compact ? "size-11" : undefined}
        aria-label={compact ? `Next ${noun}` : undefined}
        disabled={index >= count - 1}
        onClick={() => onIndex(index + 1)}
      >
        {compact ? null : "Next"}
        <ChevronRight className="size-4" aria-hidden="true" />
      </Button>
    </nav>
  );
}
