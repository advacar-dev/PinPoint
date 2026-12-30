"use client";

import type React from "react";
import { MapPin, Plus } from "lucide-react";
import {
  PageActions,
  usePageExportEntry,
  type PageAction,
} from "~/components/list-view";
import {
  printApronCards,
  printSettingsSheets,
  printStickers,
} from "~/lib/printables";

interface MachinesPageActionsProps {
  /** People who can open the Pinball Map lineup page (pinballmap-lineup §2.2). */
  canViewLineup: boolean;
  /** People machine-views 6.1 allows to add a machine. */
  canCreateMachine: boolean;
  /** People who can print apron cards (apron-cards §12.1). */
  canPrintApronCards: boolean;
  /** Cards in the member's apron print queue (apron-cards §13.4). */
  apronQueueCount: number;
  /**
   * The list's current search and filters, which Print stickers opens with
   * (coin-door-stickers §4.4).
   */
  stickerQuery: string;
}

/**
 * The Machines page's actions (machine-views §6.6–§6.8): Add Machine in its
 * filled primary style, Pinball Map, Print… offering stickers, settings
 * sheets, and apron cards with the print-queue count on that entry only, then
 * ⋯ holding Export. Print… folds into ⋯ first, then Pinball Map, and Add
 * Machine last.
 */
export function MachinesPageActions({
  canViewLineup,
  canCreateMachine,
  canPrintApronCards,
  apronQueueCount,
  stickerQuery,
}: MachinesPageActionsProps): React.JSX.Element {
  const exportEntry = usePageExportEntry();
  const actions: PageAction[] = [];
  if (canCreateMachine) {
    actions.push({
      key: "add-machine",
      label: "Add Machine",
      icon: Plus,
      href: "/m/new",
      primary: true,
      testId: "add-machine-button",
    });
  }
  if (canViewLineup) {
    actions.push({
      key: "pinball-map",
      label: "Pinball Map",
      icon: MapPin,
      href: "/m/pinball-map",
      testId: "pinball-map-lineup-button",
    });
  }
  return (
    <PageActions
      actions={actions}
      // Stickers and settings sheets are open to everyone (coin-door-stickers
      // §4.1, settings-sheets §2.1).
      print={[
        printStickers(stickerQuery),
        printSettingsSheets(),
        ...(canPrintApronCards ? [printApronCards(apronQueueCount)] : []),
      ]}
      menu={exportEntry ? [[exportEntry]] : []}
      foldSteps={[["pinball-map"]]}
    />
  );
}
