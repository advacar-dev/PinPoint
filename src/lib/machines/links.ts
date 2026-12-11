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

/**
 * A Collection or tag page opened from beside a machine count: the page's
 * machines in every presence state except Removed (collections-and-tags 5.2,
 * 7.9). A group page defaults to On the Floor (machine-views §4.8), which
 * would open fewer machines than the count beside the link, so the Presence
 * filter is explicit. `groupHref` is the page's path; an existing query string is kept.
 */
export function countedGroupHref(groupHref: string): string {
  // A base is needed only to parse a path; it never reaches the result.
  const url = new URL(groupHref, "http://localhost");
  url.searchParams.set("presence", NOT_REMOVED_PRESENCE_STATUSES.join(","));
  return `${url.pathname}${url.search}${url.hash}`;
}
