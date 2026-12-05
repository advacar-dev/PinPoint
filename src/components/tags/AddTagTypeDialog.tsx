"use client";

import type React from "react";
import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { TagNameField } from "~/components/tags/TagNameField";
import { createTagTypeAction } from "~/app/(app)/c/tags/actions";
import { tagTypeChoiceLabel } from "~/lib/tags/choice";

const CHOICES = [
  {
    value: "multiple",
    exclusive: false,
    hint: "A machine can hold any number of its tags.",
  },
  {
    value: "single",
    exclusive: true,
    hint: "A machine holds at most one of its tags.",
  },
] as const;

interface AddTagTypeDialogProps {
  /** Opens from the Tags page's Add tag type… action (spec 11.12). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where focus goes when the dialog closes (useReturnFocus). */
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
}

/** "Add tag type" on the tag browse (spec 11.1, 11.12). */
export function AddTagTypeDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: AddTagTypeDialogProps): React.JSX.Element {
  const [name, setName] = useState("");
  const [exclusive, setExclusive] = useState(false);

  // Each open starts clean.
  useEffect(() => {
    if (open) {
      setName("");
      setExclusive(false);
    }
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dirty={name !== "" || exclusive}
    >
      <DialogContent
        className="sm:max-w-sm"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <AddTagTypeForm
          name={name}
          onNameChange={setName}
          exclusive={exclusive}
          onExclusiveChange={setExclusive}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function AddTagTypeForm({
  name,
  onNameChange,
  exclusive,
  onExclusiveChange,
  onClose,
}: {
  name: string;
  onNameChange: (name: string) => void;
  exclusive: boolean;
  onExclusiveChange: (exclusive: boolean) => void;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createTagTypeAction({ name, exclusive });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onClose();
      router.refresh();
    });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Add tag type</DialogTitle>
        <DialogDescription>
          A kind of tag, like Location or Features.
        </DialogDescription>
      </DialogHeader>
      <TagNameField
        id={`${id}-name`}
        value={name}
        onChange={onNameChange}
        errorId={error === null ? undefined : `${id}-error`}
      />
      {/* Single or multiple choice (spec 11.1, 7.10); multiple is the
          default, as an unconstrained type is the safer starting point. */}
      <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
        <legend className="mb-1 text-sm font-medium">Tags per machine</legend>
        {CHOICES.map((choice) => {
          const inputId = `${id}-${choice.value}`;
          return (
            // The whole row, hint included, selects the choice, not just the
            // 16px radio; the ring matches the design system's focus ring.
            // The radio is named by the choice alone and described by the hint.
            <label
              key={choice.value}
              htmlFor={inputId}
              className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5"
            >
              <input
                id={inputId}
                type="radio"
                name={`${id}-choice`}
                value={choice.value}
                checked={exclusive === choice.exclusive}
                onChange={() => onExclusiveChange(choice.exclusive)}
                aria-labelledby={`${inputId}-name`}
                aria-describedby={`${inputId}-hint`}
                className="mt-0.5 size-4 shrink-0 rounded-full accent-primary outline-none [color-scheme:dark] focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span id={`${inputId}-name`} className="text-sm font-medium">
                  {tagTypeChoiceLabel(choice.exclusive)}
                </span>
                <span
                  id={`${inputId}-hint`}
                  className="text-xs text-muted-foreground"
                >
                  {choice.hint}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {error !== null ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-sm text-destructive-text"
        >
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" loading={pending} disabled={name.trim() === ""}>
          Add tag type
        </Button>
      </DialogFooter>
    </form>
  );
}
