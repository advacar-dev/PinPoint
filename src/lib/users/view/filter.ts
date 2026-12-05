/**
 * User View's filtering, sorting, and counting (users-list §5–§7), over the
 * whole set of people, which the server loads at once: an organization's
 * people are a short list.
 */

import type {
  UserRole,
  UserViewRow,
  UserViewSavedState,
  UserViewSummary,
} from "~/lib/types";
import { USER_ROLE_ORDER } from "./config";

const collator = new Intl.Collator("en", { sensitivity: "base" });

/** The name a person sorts by last name with: one-name people by that name. */
function lastNameKey(row: UserViewRow): string {
  return row.lastName.trim() || row.firstName;
}

/** Ties fall back to last name, then first name, then id (users-list §6.5). */
function byName(left: UserViewRow, right: UserViewRow): number {
  return (
    collator.compare(lastNameKey(left), lastNameKey(right)) ||
    collator.compare(left.firstName, right.firstName) ||
    left.id.localeCompare(right.id)
  );
}

function roleRank(role: UserRole): number {
  return USER_ROLE_ORDER.indexOf(role);
}

/** Whether a person matches the search: first and last names only (§5.1). */
function matchesSearch(row: UserViewRow, query: string): boolean {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const name = `${row.firstName} ${row.lastName}`.toLocaleLowerCase();
  return words.every((word) => name.includes(word));
}

/** The people a View Configuration shows, in its order (users-list §5, §6). */
export function filterAndSortUsers(
  rows: readonly UserViewRow[],
  state: Pick<
    UserViewSavedState,
    "q" | "role" | "status" | "machines" | "sort" | "dir"
  >
): UserViewRow[] {
  const matching = rows.filter(
    (row) =>
      (state.q === "" || matchesSearch(row, state.q)) &&
      (state.role.length === 0 || state.role.includes(row.role)) &&
      (state.status.length === 0 || state.status.includes(row.status)) &&
      (state.machines.length === 0 ||
        state.machines.includes(row.machineCount > 0 ? "some" : "none"))
  );
  const sign = state.dir === "asc" ? 1 : -1;
  const compare = (left: UserViewRow, right: UserViewRow): number => {
    switch (state.sort) {
      case "lastName":
        return sign * byName(left, right);
      case "firstName":
        return (
          sign * collator.compare(left.firstName, right.firstName) ||
          byName(left, right)
        );
      case "role":
        return (
          sign * (roleRank(left.role) - roleRank(right.role)) ||
          byName(left, right)
        );
      case "machines":
        return (
          sign * (left.machineCount - right.machineCount) || byName(left, right)
        );
      case "lastSeen": {
        // People who have never signed in, Invited people among them, sort
        // last in either direction (§6.4).
        const leftAt = left.lastSignInAt?.getTime() ?? null;
        const rightAt = right.lastSignInAt?.getTime() ?? null;
        if (leftAt === null || rightAt === null) {
          if (leftAt !== rightAt) return leftAt === null ? 1 : -1;
          return byName(left, right);
        }
        return sign * (leftAt - rightAt) || byName(left, right);
      }
    }
  };
  return matching.sort(compare);
}

/** Summary Widget counts over every person (users-list §7.1). */
export function summarizeUsers(rows: readonly UserViewRow[]): UserViewSummary {
  const summary: UserViewSummary = {
    byRole: { admin: 0, technician: 0, member: 0, guest: 0 },
    byStatus: { active: 0, invited: 0 },
  };
  for (const row of rows) {
    summary.byRole[row.role] += 1;
    summary.byStatus[row.status] += 1;
  }
  return summary;
}
