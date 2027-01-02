"use client";

import type React from "react";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";

import { renamePasskeyAction } from "~/app/(auth)/passkey-actions";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import { PASSKEY_NAME_MAX } from "~/lib/auth/passkey-credential";
import type { PasskeyListEntry } from "./passkey-list";

export function RenamePasskeyButton({
  passkey,
}: {
  passkey: PasskeyListEntry;
}): React.JSX.Element {
  const id = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(passkey.name);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = `Rename ${passkey.name}`;

  function save(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await renamePasskeyAction({
        passkeyId: passkey.id,
        name,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setName(passkey.name);
          setError(null);
        }
        setOpen(nextOpen);
      }}
      dirty={name !== passkey.name}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="max-md:size-11"
              aria-label={label}
            >
              <Pencil className="size-4" aria-hidden />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DialogContent className="sm:max-w-md">
        <form className="flex flex-col gap-4" onSubmit={save}>
          <DialogHeader>
            <DialogTitle>Rename Passkey</DialogTitle>
            <DialogDescription className="sr-only">
              Choose a name that says where this passkey is kept.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-name`}>
              Name{" "}
              <span aria-hidden="true" className="text-destructive-text">
                *
              </span>
            </Label>
            <Input
              id={`${id}-name`}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              required
              maxLength={PASSKEY_NAME_MAX}
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : `${id}-error`}
              className="max-md:h-11"
            />
            {error !== null && (
              <p
                id={`${id}-error`}
                role="alert"
                className="text-sm text-destructive-text"
              >
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="max-md:h-11">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              loading={pending}
              disabled={name.trim() === ""}
              className="max-md:h-11"
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
