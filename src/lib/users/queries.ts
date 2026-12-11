import { db } from "~/server/db";
import { userProfiles, invitedUsers, machines } from "~/server/db/schema";
import { sql, eq, count, and } from "drizzle-orm";
import { machineNotRemoved } from "~/lib/machines/queries";
import type { UnifiedUser, UserStatus } from "~/lib/types";

import { compareUnifiedUsers } from "./comparators";

/**
 * All active and invited people for non-admin pickers (owner select, issue
 * filters). Emails are never selected (CORE-SEC-007); the admin Users page
 * uses `loadUserRows()` in `~/lib/users/view/queries`.
 */
export async function getUnifiedUsers(): Promise<UnifiedUser[]> {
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

  // Fetch activated users with machine count (email intentionally omitted)
  const activatedUsers: UnifiedUser[] = await db
    .select({
      id: userProfiles.id,
      name: userProfiles.name,
      lastName: userProfiles.lastName,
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
    );

  // Fetch invited users with machine count (email intentionally omitted)
  const invitedUsersList: UnifiedUser[] = await db
    .select({
      id: invitedUsers.id,
      name: invitedUsers.name,
      lastName: invitedUsers.lastName,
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
    );

  // Merge and sort using the exported comparator
  return [...activatedUsers, ...invitedUsersList].sort(compareUnifiedUsers);
}
