/**
 * Database Type Exports
 *
 * Inferred types from Drizzle schema.
 * Use these types throughout the application (camelCase).
 * Schema uses snake_case (database convention).
 */

import type { InferSelectModel } from "drizzle-orm";
import type {
  userProfiles,
  machines,
  issues,
  issueComments,
  notifications,
  notificationPreferences,
  issueWatchers,
  issueImages,
  pinballmapCatalog,
  pinballmapState,
} from "~/server/db/schema";

// Enum types for type safety (import/define before using in Issue type)
// Based on _issue-status-redesign/README.md - Final design with 11 statuses
import type { UserRole } from "./user";
import type { IssueStatus } from "~/lib/issues/status";
import type {
  IssueSeverity,
  IssuePriority,
  IssueFrequency,
} from "./issue-values";

// Re-export types (IssueStatus comes from single source of truth)
export type { UserRole, IssueStatus };

export {
  ISSUE_SEVERITY_VALUES,
  ISSUE_PRIORITY_VALUES,
  ISSUE_FREQUENCY_VALUES,
  type IssueSeverity,
  type IssuePriority,
  type IssueFrequency,
} from "./issue-values";

// Select types (full row from database)
export type UserProfile = InferSelectModel<typeof userProfiles>;
export type Machine = InferSelectModel<typeof machines>;

// Issue type with proper enum types (Drizzle infers text columns as string)
type DrizzleIssue = InferSelectModel<typeof issues>;
export type Issue = Omit<
  DrizzleIssue,
  "status" | "severity" | "priority" | "frequency" | "closedAt"
> & {
  status: IssueStatus;
  severity: IssueSeverity;
  priority: IssuePriority;
  frequency: IssueFrequency;
  closedAt: Date | null;
};

export type IssueComment = InferSelectModel<typeof issueComments>;

export type Notification = InferSelectModel<typeof notifications>;
export type NotificationPreference = InferSelectModel<
  typeof notificationPreferences
>;
export type IssueWatcher = InferSelectModel<typeof issueWatchers>;
export type IssueImage = InferSelectModel<typeof issueImages>;

// PinballMap catalog mirror (bead B / PP-o355.2)
export type PinballmapCatalogEntry = InferSelectModel<typeof pinballmapCatalog>;

// PinballMap integration state singleton (PP-o355.16)
export type PinballmapState = InferSelectModel<typeof pinballmapState>;
export type PinballmapRuntimeState = Pick<
  PinballmapState,
  | "id"
  | "locationId"
  | "configurationGeneration"
  | "mutationLeaseId"
  | "mutationLeaseExpiresAt"
  | "snapshotJson"
  | "snapshotRevision"
  | "lastSyncedAt"
  | "lastSyncAttemptAt"
  | "lastSyncStatus"
  | "lastSyncError"
  | "refreshTokens"
  | "refreshTokensAt"
  | "regionAlertRegion"
  | "regionAlertChannelId"
  | "regionAlertStatus"
  | "regionAlertLastPostAt"
  | "regionAlertLastStatusDetail"
  | "updatedAt"
  | "updatedBy"
>;
