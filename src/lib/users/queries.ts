import { db } from "~/server/db";
import { userProfiles, invitedUsers, machines } from "~/server/db/schema";
import { sql, eq, count, and } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { machineNotRemoved } from "~/lib/machines/queries";
import type { UnifiedUser, UserStatus } from "~/lib/types";

import { compareUnifiedUsers } from "./comparators";

export async function getUnifiedUsers(
  options: { includeEmails?: boolean } = {}
): Promise<UnifiedUser[]> {
  const { includeEmails = false } = options;

  // Subquery to count machines for activated users (Removed ones left out)
  const activatedMachineCount = db
    .select({
      ownerId: machines.ownerId,
      count: count().as("count"),
    })
    .from(machines)
    .where(and(sql`${machines.ownerId} IS NOT NULL`, machineNotRemoved()))
    .groupBy(machines.ownerId)
    .as("activated_machine_count");

  // Subquery to count machines for invited users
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

  // The two reads do not depend on each other, so they share one round trip.
  const [activatedUsersRaw, invitedUsersRaw] = await Promise.all([
    // Activated users with machine count
    db
      .select({
        id: userProfiles.id,
        name: userProfiles.name,
        lastName: userProfiles.lastName,
        email: userProfiles.email,
        role: userProfiles.role,
        avatarUrl: userProfiles.avatarUrl,
        status: sql<UserStatus>`'active'`,
        inviteSentAt: sql<Date | null>`null`,
        machineCount: sql<number>`COALESCE(${activatedMachineCount.count}::int, 0)`,
      })
      .from(userProfiles)
      .leftJoin(
        activatedMachineCount,
        eq(userProfiles.id, activatedMachineCount.ownerId)
      ),

    // Invited users with machine count
    db
      .select({
        id: invitedUsers.id,
        name: invitedUsers.name,
        lastName: invitedUsers.lastName,
        email: invitedUsers.email,
        role: invitedUsers.role,
        avatarUrl: sql<string | null>`null`,
        status: sql<UserStatus>`'invited'`,
        inviteSentAt: invitedUsers.inviteSentAt,
        machineCount: sql<number>`COALESCE(${invitedMachineCount.count}::int, 0)`,
      })
      .from(invitedUsers)
      .leftJoin(
        invitedMachineCount,
        eq(invitedUsers.id, invitedMachineCount.invitedOwnerId)
      ),
  ]);

  // Transform to UnifiedUser[], optionally excluding emails
  const activatedUsers: UnifiedUser[] = activatedUsersRaw.map((u) => ({
    id: u.id,
    name: u.name,
    lastName: u.lastName,
    role: u.role,
    avatarUrl: u.avatarUrl,
    status: u.status,
    inviteSentAt: u.inviteSentAt,
    machineCount: u.machineCount,
    ...(includeEmails && { email: u.email }),
  }));

  const invitedUsersList: UnifiedUser[] = invitedUsersRaw.map((u) => ({
    id: u.id,
    name: u.name,
    lastName: u.lastName,
    role: u.role,
    avatarUrl: u.avatarUrl,
    status: u.status,
    inviteSentAt: u.inviteSentAt,
    machineCount: u.machineCount,
    ...(includeEmails && { email: u.email }),
  }));

  // Merge and sort using the exported comparator
  return [...activatedUsers, ...invitedUsersList].sort(compareUnifiedUsers);
}

/**
 * Everyone a person filter or assignee menu offers, by id and name only, in
 * one query: no machine counts, no emails (CORE-SEC-006, CORE-SEC-007).
 * `getUnifiedUsers` is the heavier read for pages that show machine counts.
 */
export async function getPersonOptions(): Promise<
  { id: string; name: string }[]
> {
  const rows = await unionAll(
    db
      .select({ id: userProfiles.id, name: userProfiles.name })
      .from(userProfiles),
    db
      .select({ id: invitedUsers.id, name: invitedUsers.name })
      .from(invitedUsers)
  );
  return rows.sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  );
}
