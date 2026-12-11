import { NOT_REMOVED_PRESENCE_STATUSES } from "~/lib/machines/presence";

/**
 * A person's machines: the Machines list filtered to that Owner and to every
 * presence state except Removed (collections-and-tags §6.4, machine-views
 * §4.2, §4.7). The Presence filter is explicit because an omitted one means
 * On the Floor, which would open fewer machines than the counts shown beside
 * these links. `ownerId` is a user id, or `me` for whoever is viewing.
 */
export function ownerMachinesHref(ownerId: string): string {
  const params = new URLSearchParams({
    owner: ownerId,
    presence: NOT_REMOVED_PRESENCE_STATUSES.join(","),
  });
  return `/m?${params.toString()}`;
}
