"use client";

import type React from "react";
import { useState } from "react";

import {
  PageActions,
  useReturnFocus,
  type PageMenuEntry,
} from "~/components/list-view";
import {
  TagDeleteDialog,
  TagRenameDialog,
} from "~/components/tags/TagManageDialogs";
import {
  SETTINGS_TAGS_HREF,
  setsOnMachinesPhrase,
} from "~/lib/machines/settings-tags";
import {
  deleteSettingsTagAction,
  renameSettingsTagAction,
} from "~/app/(app)/c/settings-tags/actions";
import type { PrintItem } from "~/lib/printables";

interface SettingsTagPageActionsProps {
  /** Print settings sheets with the tag's machines and starting set (settings-sheets §2.6). */
  print: PrintItem;
  /**
   * Rename and Delete, for people who manage settings tags (machine-settings
   * §3.3); null for House and Tournament (§3.2) and for everyone else.
   */
  manage: {
    tagId: string;
    name: string;
    setCount: number;
    machineCount: number;
  } | null;
}

type SettingsTagDialog = "rename" | "delete";

/**
 * A settings tag page's actions (design-bible §26): Print… for everyone,
 * which opens Print settings sheets, then ⋯ holding Rename and Delete for
 * managers.
 */
export function SettingsTagPageActions({
  print,
  manage,
}: SettingsTagPageActionsProps): React.JSX.Element {
  const [dialog, setDialog] = useState<SettingsTagDialog | null>(null);
  const returnFocus = useReturnFocus();
  const dialogProps = (
    which: SettingsTagDialog
  ): {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCloseAutoFocus: (event: Event) => void;
  } => ({
    open: dialog === which,
    onOpenChange: (open) => setDialog(open ? which : null),
    onCloseAutoFocus: returnFocus.onCloseAutoFocus,
  });

  const menu: PageMenuEntry[][] = manage
    ? [
        [
          {
            key: "rename",
            label: "Rename…",
            onSelect: returnFocus.opens(() => setDialog("rename")),
          },
        ],
        [
          {
            key: "delete",
            label: "Delete tag",
            destructive: true,
            onSelect: returnFocus.opens(() => setDialog("delete")),
          },
        ],
      ]
    : [];

  const removes =
    manage === null
      ? ""
      : manage.setCount === 0
        ? "No sets carry this tag."
        : `Removes the tag from ${setsOnMachinesPhrase(manage.setCount, manage.machineCount)}. The sets themselves stay.`;

  return (
    <>
      <PageActions actions={[]} print={[print]} menu={menu} />
      {manage ? (
        <>
          <TagRenameDialog
            {...dialogProps("rename")}
            title="Rename tag"
            currentName={manage.name}
            onRename={(next) =>
              renameSettingsTagAction({ tagId: manage.tagId, name: next })
            }
          />
          <TagDeleteDialog
            {...dialogProps("delete")}
            title={`Delete “${manage.name}”?`}
            description={`${removes} This can't be undone.`}
            confirmLabel="Delete tag"
            onDelete={() => deleteSettingsTagAction({ tagId: manage.tagId })}
            redirectTo={SETTINGS_TAGS_HREF}
          />
        </>
      ) : null}
    </>
  );
}
