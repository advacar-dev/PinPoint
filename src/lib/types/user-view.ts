import type {
  ListBuiltInView,
  ListPageSize,
  ListSavedViews,
  ListSavedViewSummary,
} from "./list-view";
import type { UserRole, UserStatus } from "./user";

/** User View sort fields (users-list §6.1), as the `sort` parameter names them. */
export const USER_VIEW_SORT_FIELDS = [
  "lastName",
  "firstName",
  "role",
  "machines",
  "lastSeen",
] as const;

export type UserViewSortField = (typeof USER_VIEW_SORT_FIELDS)[number];

export type UserViewSortDirection = "asc" | "desc";

/** Account statuses in filter order (users-list §5.3, §9.2). */
export const USER_VIEW_STATUS_VALUES = [
  "active",
  "invited",
] as const satisfies readonly UserStatus[];

/** The Machines filter's values (users-list §5.3, §9.2). */
export const USER_VIEW_MACHINES_VALUES = ["some", "none"] as const;

export type UserViewMachinesValue = (typeof USER_VIEW_MACHINES_VALUES)[number];

/**
 * User View's View Configuration plus page (users-list §9.1). An empty list
 * filter means every value.
 */
export interface UserViewState {
  q: string;
  role: UserRole[];
  status: UserStatus[];
  machines: UserViewMachinesValue[];
  sort: UserViewSortField;
  dir: UserViewSortDirection;
  page: number;
  pageSize: ListPageSize;
}

/** The configuration a user Saved View stores (list-views §10.2). */
export type UserViewSavedState = Omit<UserViewState, "page">;

/**
 * One person on the Users list (users-list §3). Emails reach only this
 * admin page (CORE-SEC-007).
 */
export interface UserViewRow {
  id: string;
  firstName: string;
  lastName: string;
  /** The full name. */
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  avatarUrl: string | null;
  /** When the invite was last sent; Invited people only (§3.5). */
  inviteSentAt: Date | null;
  /** Machines the person owns, Removed ones left out (§3.6). */
  machineCount: number;
  /** The last sign-in; null for Invited people and anyone never signed in (§3.8). */
  lastSignInAt: Date | null;
  /** When the account was created; null for Invited people (§3.9). */
  joinedAt: Date | null;
}

/** Summary Widget counts over every person (users-list §7.1). */
export interface UserViewSummary {
  byRole: Record<UserRole, number>;
  byStatus: Record<UserStatus, number>;
}

export interface UserViewResult {
  rows: UserViewRow[];
  /** People matching the View Configuration. */
  totalCount: number;
  summary: UserViewSummary;
  /** The validated state, its page clamped to the last page (list-views §6.3). */
  state: UserViewState;
  /** The admin viewing the page (users-list §1, §3.2, §4.4). */
  viewerId: string;
}

export type UserViewSavedViewSummary = ListSavedViewSummary<UserViewSavedState>;
export type UserViewBuiltInView = ListBuiltInView<UserViewSavedState>;
export type UserViewSavedViews = ListSavedViews<UserViewSavedState>;
