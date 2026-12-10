import {
  describeSelection,
  type ListFilterModel,
  type ListOption,
} from "~/components/list-view/types";
import { arraysEqual, canonicalFilterValues } from "~/lib/list-view/url-state";
import {
  USER_MACHINES_LABELS,
  USER_ROLE_ORDER,
  USER_ROLE_STYLES,
  USER_STATUS_STYLES,
} from "~/lib/users/view/config";
import {
  USER_VIEW_MACHINES_VALUES,
  USER_VIEW_STATUS_VALUES,
  type UserViewState,
} from "~/lib/types";

/** The filters a person can change: everything but search, sort, and paging. */
export type UserFilterPatch = Partial<
  Pick<UserViewState, "role" | "status" | "machines">
>;

const ROLE_OPTIONS: readonly ListOption[] = USER_ROLE_ORDER.map((role) => ({
  value: role,
  label: USER_ROLE_STYLES[role].label,
  textClassName: USER_ROLE_STYLES[role].textClassName,
}));

const STATUS_OPTIONS: readonly ListOption[] = USER_VIEW_STATUS_VALUES.map(
  (status) => ({
    value: status,
    label: USER_STATUS_STYLES[status].label,
    textClassName: USER_STATUS_STYLES[status].textClassName,
  })
);

const MACHINES_OPTIONS: readonly ListOption[] = USER_VIEW_MACHINES_VALUES.map(
  (value) => ({ value, label: USER_MACHINES_LABELS[value] })
);

/**
 * User View's Primary Filters, in order: Role, Status, and Machines
 * (users-list §5.2, §5.3). It has no Secondary Filters. Every change is put
 * in the canonical order URL parsing uses.
 */
export function buildUserFilters({
  state,
  defaults,
  onChange,
}: {
  state: UserViewState;
  /** The Page Preset's configuration (list-views §4.6, §4.9). */
  defaults: UserViewState;
  onChange: (patch: UserFilterPatch) => void;
}): ListFilterModel[] {
  return [
    {
      id: "role",
      label: "Role",
      options: ROLE_OPTIONS,
      selected: state.role,
      valueLabel: describeSelection(state.role, ROLE_OPTIONS),
      atPreset: arraysEqual(state.role, defaults.role),
      onChange: (values) =>
        onChange({ role: canonicalFilterValues(values, USER_ROLE_ORDER) }),
      onReset: () => onChange({ role: defaults.role }),
    },
    {
      id: "status",
      label: "Status",
      options: STATUS_OPTIONS,
      selected: state.status,
      valueLabel: describeSelection(state.status, STATUS_OPTIONS),
      atPreset: arraysEqual(state.status, defaults.status),
      onChange: (values) =>
        onChange({
          status: canonicalFilterValues(values, USER_VIEW_STATUS_VALUES),
        }),
      onReset: () => onChange({ status: defaults.status }),
    },
    {
      id: "machines",
      label: "Machines",
      options: MACHINES_OPTIONS,
      selected: state.machines,
      valueLabel: describeSelection(state.machines, MACHINES_OPTIONS),
      atPreset: arraysEqual(state.machines, defaults.machines),
      onChange: (values) =>
        onChange({
          machines: canonicalFilterValues(values, USER_VIEW_MACHINES_VALUES),
        }),
      onReset: () => onChange({ machines: defaults.machines }),
    },
  ];
}

/** Every filter at its Page Preset value. */
export function presetUserFilters(defaults: UserViewState): UserFilterPatch {
  return {
    role: defaults.role,
    status: defaults.status,
    machines: defaults.machines,
  };
}
