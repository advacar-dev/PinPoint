import "server-only";

import { and, count, eq, sql } from "drizzle-orm";
import { machineNotRemoved } from "~/lib/machines/queries";
import type { ListSearchParams } from "~/lib/list-view/url-state";
import type {
  UserViewResult,
  UserViewRow,
  UserViewSavedState,
} from "~/lib/types";
import { db } from "~/server/db";
import { invitedUsers, machines, userProfiles } from "~/server/db/schema";
import { filterAndSortUsers, summarizeUsers } from "./filter";
import { loadLastSignIns } from "./sign-ins";
import { parseUserViewState, toUserViewSavedState } from "./state";

/**
 * Every person, Active and Invited (users-list §2.2), with their machine
 * counts, Removed machines left out (§3.6), and each account's last sign-in
 * (§3.8). Emails are loaded because this is the admin Users page
 * (CORE-SEC-007); callers must check admin access first.
 */
export async function loadUserRows(): Promise<UserViewRow[]> {
  const activeMachineCount = db
    .select({ ownerId: machines.ownerId, count: count().as("count") })
    .from(machines)
    .where(and(sql`${machines.ownerId} IS NOT NULL`, machineNotRemoved()))
    .groupBy(machines.ownerId)
    .as("active_machine_count");
  const invitedMachineCount = db
    .select({
      invitedOwnerId: machines.invitedOwnerId,
      count: count().as("count"),
    })
    .from(machines)
    .where(
      and(sql`${machines.invitedOwnerId} IS NOT NULL`, machineNotRemoved())
    )
    .groupBy(machines.invitedOwnerId)
    .as("invited_machine_count");

  const [active, invited, signIns] = await Promise.all([
    db
      .select({
        id: userProfiles.id,
        firstName: userProfiles.firstName,
        lastName: userProfiles.lastName,
        name: userProfiles.name,
        email: userProfiles.email,
        role: userProfiles.role,
        avatarUrl: userProfiles.avatarUrl,
        createdAt: userProfiles.createdAt,
        machineCount: sql<number>`COALESCE(${activeMachineCount.count}::int, 0)`,
      })
      .from(userProfiles)
      .leftJoin(
        activeMachineCount,
        eq(userProfiles.id, activeMachineCount.ownerId)
      ),
    db
      .select({
        id: invitedUsers.id,
        firstName: invitedUsers.firstName,
        lastName: invitedUsers.lastName,
        name: invitedUsers.name,
        email: invitedUsers.email,
        role: invitedUsers.role,
        inviteSentAt: invitedUsers.inviteSentAt,
        machineCount: sql<number>`COALESCE(${invitedMachineCount.count}::int, 0)`,
      })
      .from(invitedUsers)
      .leftJoin(
        invitedMachineCount,
        eq(invitedUsers.id, invitedMachineCount.invitedOwnerId)
      ),
    loadLastSignIns(),
  ]);

  return [
    ...active.map((row): UserViewRow => ({
      id: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      name: row.name,
      email: row.email,
      role: row.role,
      status: "active",
      avatarUrl: row.avatarUrl,
      inviteSentAt: null,
      machineCount: row.machineCount,
      lastSignInAt: signIns.get(row.id) ?? null,
      joinedAt: row.createdAt,
    })),
    ...invited.map((row): UserViewRow => ({
      id: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      name: row.name,
      email: row.email,
      role: row.role,
      status: "invited",
      avatarUrl: null,
      inviteSentAt: row.inviteSentAt,
      machineCount: row.machineCount,
      lastSignInAt: null,
      joinedAt: null,
    })),
  ];
}

/**
 * The people matching a URL's View Configuration, in order, across every
 * page, for Export (users-list §6.6).
 */
export async function loadUsersForExport(
  searchParams: ListSearchParams
): Promise<UserViewRow[]> {
  const state: UserViewSavedState = toUserViewSavedState(
    parseUserViewState(searchParams)
  );
  return filterAndSortUsers(await loadUserRows(), state);
}

/**
 * Loads User View (users-list §2): the current page, the filtered total, the
 * Summary Widget counts, and the validated state. A page past the end shows
 * the last page (list-views §6.3). Callers must check admin access first.
 */
export async function loadUserView({
  searchParams,
  viewerId,
}: {
  searchParams: ListSearchParams;
  viewerId: string;
}): Promise<UserViewResult> {
  const state = parseUserViewState(searchParams);
  const everyone = await loadUserRows();
  const matching = filterAndSortUsers(everyone, state);
  const lastPage = Math.max(1, Math.ceil(matching.length / state.pageSize));
  const page = Math.min(state.page, lastPage);
  const start = (page - 1) * state.pageSize;
  return {
    rows: matching.slice(start, start + state.pageSize),
    totalCount: matching.length,
    summary: summarizeUsers(everyone),
    state: { ...state, page },
    viewerId,
  };
}
