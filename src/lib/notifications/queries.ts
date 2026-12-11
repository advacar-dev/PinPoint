import "server-only";

import { and, desc, eq } from "drizzle-orm";
import type { EnrichedNotification } from "~/components/notifications/NotificationList";
import type { DbOrTx } from "~/server/db";
import { assertRowsOwnership } from "~/server/db/response-integrity";
import { issues, machines, notifications } from "~/server/db/schema";

/** How many notifications the header bell lists. */
const HEADER_NOTIFICATION_LIMIT = 20;

/**
 * The header bell's notifications for one user: the newest 20, each with the
 * link to the issue or machine it is about.
 *
 * One query. The issue and machine are left-joined on `resource_id`, each
 * only for its own `resource_type`, so the layout pays one round trip to the
 * database instead of three in sequence (notifications, then issues, then
 * machines). A notification whose issue or machine is gone links to
 * `/dashboard`.
 *
 * Maps to the minimal client shape (CORE-SEC-006).
 */
export async function loadHeaderNotifications(
  db: DbOrTx,
  userId: string
): Promise<EnrichedNotification[]> {
  const rows = await db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      type: notifications.type,
      createdAt: notifications.createdAt,
      resourceType: notifications.resourceType,
      issueMachineInitials: issues.machineInitials,
      issueNumber: issues.issueNumber,
      machineInitials: machines.initials,
    })
    .from(notifications)
    .leftJoin(
      issues,
      and(
        eq(notifications.resourceType, "issue"),
        eq(issues.id, notifications.resourceId)
      )
    )
    .leftJoin(
      machines,
      and(
        eq(notifications.resourceType, "machine"),
        eq(machines.id, notifications.resourceId)
      )
    )
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(HEADER_NOTIFICATION_LIMIT);

  assertRowsOwnership("notifications.loadHeaderNotifications", rows, {
    userId,
  });

  return rows.map((n) => {
    if (n.resourceType === "issue") {
      if (n.issueMachineInitials !== null && n.issueNumber !== null) {
        return {
          id: n.id,
          type: n.type,
          createdAt: n.createdAt,
          link: `/m/${n.issueMachineInitials}/i/${n.issueNumber}`,
          machineInitials: n.issueMachineInitials,
          issueNumber: n.issueNumber,
        };
      }
    } else if (n.machineInitials !== null) {
      // A Pinball Map comment lands on the machine's timeline.
      return {
        id: n.id,
        type: n.type,
        createdAt: n.createdAt,
        link:
          n.type === "pinballmap_comment"
            ? `/m/${n.machineInitials}/timeline`
            : `/m/${n.machineInitials}`,
        machineInitials: n.machineInitials,
        issueNumber: undefined,
      };
    }
    return {
      id: n.id,
      type: n.type,
      createdAt: n.createdAt,
      link: "/dashboard",
      machineInitials: undefined,
      issueNumber: undefined,
    };
  });
}
