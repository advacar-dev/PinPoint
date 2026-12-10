"use client";

import * as React from "react";
import { AlertCircle } from "lucide-react";
import type { ProtectedActionResult } from "~/lib/actions";
import { cn } from "~/lib/utils";

export type SaveState = "idle" | "saving" | "error";

export interface SaveDefaults<T> {
  /** The person's saved defaults, or null when they have none. */
  saved: T | null;
  saveState: SaveState;
  saveError: string | null;
  save: (value: T) => void;
  /** Clears a failed save's message once the settings change. */
  clearError: () => void;
}

/**
 * The person's print defaults and saving new ones. A failed or rejected
 * save (network or deploy skew) shows its message rather than leaving Save
 * stuck.
 */
export function useSaveDefaults<T>(
  initial: T | null,
  action: (value: T) => Promise<ProtectedActionResult<null>>,
  failure: string
): SaveDefaults<T> {
  const [saved, setSaved] = React.useState<T | null>(initial);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const save = (value: T): void => {
    setSaveState("saving");
    setSaveError(null);
    action(value)
      .then((result) => {
        if (result.ok) {
          setSaved(value);
          setSaveState("idle");
        } else {
          setSaveState("error");
          setSaveError(result.message);
        }
      })
      .catch(() => {
        setSaveState("error");
        setSaveError(failure);
      });
  };
  const clearError = (): void => {
    if (saveState === "error") setSaveState("idle");
  };
  return { saved, saveState, saveError, save, clearError };
}

export interface PrintDefaultsControlsProps {
  signedIn: boolean;
  /** The settings match the person's print defaults. */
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
 * Save as default and Reset to default, shared by the print pages
 * (issues-list 9.16, 9.17, 9.32; coin-door-stickers §4.15–§4.17). On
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
