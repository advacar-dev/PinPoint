import type { CollectionMachine } from "~/lib/collections/types";
import { printSettingsSheets, type PrintItem } from "~/lib/printables";

/**
 * Print settings sheets with a Machine Group's machines On the Floor already
 * added (settings-sheets §2.6, collections-and-tags 4.16).
 */
export function printGroupSettingsSheets(
  machines: readonly Pick<CollectionMachine, "initials" | "presenceStatus">[]
): PrintItem {
  const initials = machines
    .filter((machine) => machine.presenceStatus === "on_the_floor")
    .map((machine) => machine.initials);
  const params = new URLSearchParams({ m: initials.join(",") });
  return printSettingsSheets(params.toString());
}
