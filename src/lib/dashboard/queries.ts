import "server-only";

import {
  and,
  desc,
  eq,
  exists,
  inArray,
  not,
  notInArray,
  sql,
  type InferSelectModel,
} from "drizzle-orm";
import { CLOSED_STATUSES } from "~/lib/issues/status";
import {
  issueMachineNotRemoved,
  machineNotRemoved,
} from "~/lib/machines/queries";
import type { DbTransaction } from "~/server/db";
import { issues, machines } from "~/server/db/schema";

type DashboardIssueColumns = Pick<
  InferSelectModel<typeof issues>,
  | "id"
  | "title"
  | "status"
  | "severity"
  | "priority"
  | "frequency"
  | "machineInitials"
  | "issueNumber"
  | "createdAt"
  | "reporterName"
>;

interface DashboardMachineRef {
  id: string;
  name: string;
  initials: string;
}

interface DashboardPersonRef {
  id: string;
  name: string;
}

export type DashboardAssignedIssue = DashboardIssueColumns & {
  machine: DashboardMachineRef;
};

export type DashboardRecentIssue = DashboardIssueColumns & {
  machine: DashboardMachineRef;
  reportedByUser: DashboardPersonRef | null;
  invitedReporter: DashboardPersonRef | null;
};

export interface DashboardData {
  assignedIssues: DashboardAssignedIssue[];
  recentIssues: DashboardRecentIssue[];
  newestMachines: (DashboardMachineRef & { createdAt: Date })[];
  recentlyFixedMachines: (DashboardMachineRef & { fixedAt: Date | null })[];
  totalOpenIssues: number;
  machinesNeedingService: number;
  myIssuesCount: number;
}

/**
 * Every dashboard query, run in parallel. Removed machines and the issues on
 * them are left out of every list and count here (PP-s363).
 */
export async function loadDashboardData(
  tx: DbTransaction,
  userId?: string
): Promise<DashboardData> {
  // Query 1: Issues assigned to current user (with machine relation)
  // Run this conditionally if userId is present, otherwise return empty array
  const assignedIssuesPromise = userId
    ? tx.query.issues.findMany({
        where: and(
          eq(issues.assignedTo, userId),
          notInArray(issues.status, [...CLOSED_STATUSES]),
          issueMachineNotRemoved()
        ),
        orderBy: desc(issues.createdAt),
        limit: 10,
        with: {
          machine: {
            columns: {
              id: true,
              name: true,
              initials: true,
            },
          },
        },
        columns: {
          id: true,
          title: true,
          status: true,
          severity: true,
          priority: true,
          frequency: true,
          machineInitials: true,
          issueNumber: true,
          createdAt: true,
          reporterName: true,
        },
      })
    : Promise.resolve([]);

  // Query 2: Recently reported issues (last 10, with machine and all reporter types)
  const recentIssuesPromise = tx.query.issues.findMany({
    where: issueMachineNotRemoved(),
    orderBy: desc(issues.createdAt),
    limit: 10,
    with: {
      machine: {
        columns: {
          id: true,
          name: true,
          initials: true,
        },
      },
      reportedByUser: {
        columns: {
          id: true,
          name: true,
        },
      },
      invitedReporter: {
        columns: {
          id: true,
          name: true,
        },
      },
    },
    columns: {
      id: true,
      title: true,
      status: true,
      severity: true,
      priority: true,
      frequency: true,
      machineInitials: true,
      issueNumber: true,
      createdAt: true,
      reporterName: true,
    },
  });

  // Query 3: Newest machines (3 most recently added)
  const newestMachinesPromise = tx.query.machines.findMany({
    where: machineNotRemoved(),
    orderBy: desc(machines.createdAt),
    limit: 3,
    columns: {
      id: true,
      name: true,
      initials: true,
      createdAt: true,
    },
  });

  // Query 4: Recently fixed machines
  // Machines that had major/unplayable issues but now have none
  // Ordered by when the last major/unplayable issue was closed
  const recentlyFixedMachinesPromise = tx
    .select({
      id: machines.id,
      name: machines.name,
      initials: machines.initials,
      fixedAt: sql<Date | null>`max(${issues.updatedAt})`.as("fixed_at"),
    })
    .from(machines)
    .innerJoin(issues, eq(issues.machineInitials, machines.initials))
    .where(
      and(
        machineNotRemoved(),
        // Issue was major or unplayable
        inArray(issues.severity, ["major", "unplayable"]),
        // Issue is now closed
        inArray(issues.status, [...CLOSED_STATUSES]),
        // Machine has NO open major/unplayable issues currently
        not(
          exists(
            tx
              .select({ one: sql`1` })
              .from(issues)
              .where(
                and(
                  eq(issues.machineInitials, machines.initials),
                  inArray(issues.severity, ["major", "unplayable"]),
                  notInArray(issues.status, [...CLOSED_STATUSES])
                )
              )
          )
        )
      )
    )
    .groupBy(machines.id, machines.name, machines.initials)
    .orderBy(sql`max(${issues.updatedAt}) DESC`)
    .limit(3);

  // Query 5: The three stat counts in one pass over the open issues on
  // non-Removed machines. Each count is a `count(...) filter (where ...)` over
  // the same row set the three separate queries used to scan:
  //   - totalOpenIssues: every row
  //   - machinesNeedingService: distinct machines among major/unplayable rows
  //   - myIssuesCount: rows assigned to the viewer (0 when signed out)
  // Removed machines drop out through the correlated presence check rather
  // than a JOIN.
  const statCountsPromise = tx
    .select({
      totalOpenIssues: sql<number>`count(*)::int`,
      machinesNeedingService: sql<number>`(count(distinct ${issues.machineInitials}) filter (where ${inArray(issues.severity, ["major", "unplayable"])}))::int`,
      myIssuesCount: userId
        ? sql<number>`(count(*) filter (where ${eq(issues.assignedTo, userId)}))::int`
        : sql<number>`0`,
    })
    .from(issues)
    .where(
      and(
        notInArray(issues.status, [...CLOSED_STATUSES]),
        issueMachineNotRemoved()
      )
    );

  // Execute all queries in parallel
  const [
    assignedIssues,
    recentIssues,
    newestMachines,
    recentlyFixedMachines,
    statCountsRows,
  ] = await Promise.all([
    assignedIssuesPromise,
    recentIssuesPromise,
    newestMachinesPromise,
    recentlyFixedMachinesPromise,
    statCountsPromise,
  ]);

  const statCounts = statCountsRows[0];

  return {
    assignedIssues,
    recentIssues,
    newestMachines,
    recentlyFixedMachines,
    totalOpenIssues: statCounts?.totalOpenIssues ?? 0,
    machinesNeedingService: statCounts?.machinesNeedingService ?? 0,
    myIssuesCount: statCounts?.myIssuesCount ?? 0,
  };
}
