import type {
  UserRole,
  UserStatus,
  UserViewMachinesValue,
  UserViewSavedState,
  UserViewSortDirection,
  UserViewSortField,
  UserViewState,
} from "~/lib/types";

type DirectionLabels = Record<UserViewSortDirection, string>;

export interface UserViewSortDefinition {
  label: string;
  /** The direction a field sorts in when first chosen (list-views §6.7). */
  preferredDirection: UserViewSortDirection;
  /** Each direction in words that fit the field's values. */
  directionLabels: DirectionLabels;
}

const ALPHABETICAL: DirectionLabels = { asc: "A–Z", desc: "Z–A" };

/** The sort options (users-list §6.1). */
export const USER_VIEW_SORTS: Record<
  UserViewSortField,
  UserViewSortDefinition
> = {
  lastName: {
    label: "Last name",
    preferredDirection: "asc",
    directionLabels: ALPHABETICAL,
  },
  firstName: {
    label: "First name",
    preferredDirection: "asc",
    directionLabels: ALPHABETICAL,
  },
  role: {
    label: "Role",
    preferredDirection: "asc",
    directionLabels: { asc: "admins first", desc: "guests first" },
  },
  machines: {
    label: "Machines",
    preferredDirection: "desc",
    directionLabels: { asc: "fewest", desc: "most" },
  },
  lastSeen: {
    label: "Last seen",
    preferredDirection: "desc",
    directionLabels: { asc: "least recent", desc: "most recent" },
  },
};

/** Roles in rank order, Admin first (users-list §6.3). */
export const USER_ROLE_ORDER: readonly UserRole[] = [
  "admin",
  "technician",
  "member",
  "guest",
];

/**
 * The Page Preset, Everyone (users-list §8.1): every role and status, by
 * last name A to Z, 25 to a page.
 */
export const USER_VIEW_PRESET: UserViewState = {
  q: "",
  role: [],
  status: [],
  machines: [],
  sort: "lastName",
  dir: "asc",
  page: 1,
  pageSize: 25,
};

/** The Built-in View that is the Page Preset itself (list-views §1). */
export const USER_VIEW_PAGE_PRESET_VIEW_ID = "everyone";

export interface UserViewBuiltInViewDefinition {
  id: string;
  name: string;
  state: UserViewSavedState;
}

function builtIn(
  id: string,
  name: string,
  overrides: Partial<UserViewSavedState>
): UserViewBuiltInViewDefinition {
  const { page: _page, ...defaults } = USER_VIEW_PRESET;
  return { id, name, state: { ...defaults, ...overrides } };
}

/**
 * The five Built-in Views, in order (users-list §8.2), each by last name
 * A to Z. Ids are stable URL `view` values.
 */
export const USER_VIEW_BUILT_IN_VIEWS: readonly UserViewBuiltInViewDefinition[] =
  [
    builtIn(USER_VIEW_PAGE_PRESET_VIEW_ID, "Everyone", {}),
    builtIn("active", "Active", { status: ["active"] }),
    builtIn("invited", "Invited", { status: ["invited"] }),
    builtIn("staff", "Staff", { role: ["admin", "technician"] }),
    builtIn("machine-owners", "Machine owners", { machines: ["some"] }),
  ];

export interface UserViewValueStyle {
  label: string;
  /** Text color for the value in a row, filter, or widget (users-list §3.4). */
  textClassName: string;
  /** Bar color for the value's Summary Widget Segment (users-list §7.1). */
  fillClassName: string;
}

/** How each role reads (users-list §3.4, §7.1). */
export const USER_ROLE_STYLES: Record<UserRole, UserViewValueStyle> = {
  admin: {
    label: "Admin",
    textClassName: "text-primary",
    fillClassName: "bg-primary",
  },
  technician: {
    label: "Technician",
    textClassName: "text-secondary",
    fillClassName: "bg-secondary",
  },
  member: {
    label: "Member",
    textClassName: "text-foreground-secondary",
    fillClassName: "bg-foreground-secondary",
  },
  guest: {
    label: "Guest",
    textClassName: "text-muted-foreground",
    fillClassName: "bg-muted-foreground",
  },
};

/** How each account status reads (users-list §3.5, §7.1). */
export const USER_STATUS_STYLES: Record<UserStatus, UserViewValueStyle> = {
  active: {
    label: "Active",
    textClassName: "text-success",
    fillClassName: "bg-success",
  },
  invited: {
    label: "Invited",
    textClassName: "text-warning",
    fillClassName: "bg-warning",
  },
};

/** The Machines filter's options (users-list §5.3). */
export const USER_MACHINES_LABELS: Record<UserViewMachinesValue, string> = {
  some: "Owns machines",
  none: "Owns none",
};
