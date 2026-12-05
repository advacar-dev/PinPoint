/**
 * Tag and Collection filter values as URLs and Saved Views carry them
 * (collections-and-tags §12; machine-views §4.1; issues-list §7.1). Pure, so
 * the browser and the server read a value the same way; whether a value
 * still names a tag or a Collection the viewer can open is the server's
 * check (`~/lib/machine-groups/filters`).
 *
 * A hand-applied tag is its slug, which is fixed at creation, so a renamed or
 * moved tag stays selected (12.5) and a merged tag's slug leads to the tag it
 * was merged into. An automatic tag is `<tag type>:<slug>`; hand-applied slugs
 * never hold a colon, so the two never collide. A Collection is its id.
 */

import { UUID_PATTERN } from "~/lib/list-view/url-state";
import { isTagTypeId, type TagTypeId } from "~/lib/tags/types";

/** The slug format every hand-applied tag has (schema `tags_slug_format`). */
const HAND_TAG_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * An automatic tag's slug is derived from machine data and may hold any
 * character, including the comma that separates values in a URL list, so
 * the comma and the escape character itself are percent-escaped.
 */
function escapeSlug(slug: string): string {
  return slug.replaceAll("%", "%25").replaceAll(",", "%2C");
}

function unescapeSlug(escaped: string): string | null {
  // Any other percent sequence is not one this encoding writes.
  if (/%(?!25|2C)/i.test(escaped)) return null;
  return escaped.replace(/%2C/gi, ",").replaceAll("%25", "%");
}

/** The filter value for an automatic tag. */
export function automaticTagFilterValue(type: TagTypeId, slug: string): string {
  return `${type}:${escapeSlug(slug)}`;
}

/** What one Tag filter value names. */
export type TagFilterValue =
  | { kind: "automatic"; type: TagTypeId; slug: string }
  | { kind: "hand"; slug: string };

/** Reads a Tag filter value, or null when it cannot name a tag. */
export function parseTagFilterValue(value: string): TagFilterValue | null {
  const colon = value.indexOf(":");
  if (colon === -1) {
    return HAND_TAG_SLUG.test(value) ? { kind: "hand", slug: value } : null;
  }
  const type = value.slice(0, colon);
  const slug = unescapeSlug(value.slice(colon + 1));
  if (!isTagTypeId(type) || slug === null || slug.length === 0) return null;
  return { kind: "automatic", type, slug };
}

/**
 * A selection in its canonical order: well-formed values, once each, sorted.
 * Slugs never change, so this order never moves when a tag is renamed.
 */
function canonicalSorted(
  values: readonly string[],
  valid: (value: string) => boolean
): string[] {
  return [...new Set(values.filter((value) => valid(value)))].sort();
}

/** Tag filter values as a URL or Saved View holds them, canonical. */
export function canonicalTagFilterValues(values: readonly string[]): string[] {
  return canonicalSorted(
    values,
    (value) => parseTagFilterValue(value) !== null
  );
}

/** Collection filter values: Collection ids, lower case, canonical. */
export function canonicalCollectionFilterValues(
  values: readonly string[]
): string[] {
  return canonicalSorted(
    values.map((value) => value.toLowerCase()),
    (value) => UUID_PATTERN.test(value)
  );
}

/**
 * One tag the Tag filter offers (12.2), in the tag browse's order. Tags of
 * one tag type share `groupKey`; tags with no tag type form one group.
 */
export interface TagFilterOption {
  value: string;
  label: string;
  /** The tag type's id, or a fixed key for tags with no tag type. */
  groupKey: string;
  /** The tag type's name, such as "Manufacturer" or "Other tags". */
  groupLabel: string;
}

/** One Collection the Collection filter offers (12.4), by name only. */
export interface CollectionFilterOption {
  id: string;
  name: string;
}

/** A Tag or Collection filter value list read from its URL parameter. */
export function filterValueList(value: string | null): string[] {
  return value === null || value === "" ? [] : value.split(",");
}
