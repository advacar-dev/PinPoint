"use client";

import type React from "react";
import {
  SummaryWidget,
  SummaryWidgetGroup,
  type SummaryWidgetSegment,
} from "~/components/summary-widgets";
import {
  USER_ROLE_ORDER,
  USER_ROLE_STYLES,
  USER_STATUS_STYLES,
} from "~/lib/users/view/config";
import {
  USER_VIEW_STATUS_VALUES,
  type UserRole,
  type UserStatus,
  type UserViewState,
  type UserViewSummary,
} from "~/lib/types";

/** The value a filter holds when it holds exactly one value, else null. */
function soleValue<T>(values: readonly T[]): T | null {
  return values.length === 1 ? (values[0] ?? null) : null;
}

/**
 * The Roles and Accounts widgets (users-list §7.1). Each counts every
 * person, whatever the list's filters; a Segment sets its own filter and
 * returns to page 1 (widgets §6.1, §6.2).
 */
export function UserSummaryWidgets({
  summary,
  state,
  onStateChange,
}: {
  summary: UserViewSummary;
  state: UserViewState;
  onStateChange: (next: UserViewState) => void;
}): React.JSX.Element {
  const roleSegments: SummaryWidgetSegment<UserRole>[] = USER_ROLE_ORDER.map(
    (value) => ({
      value,
      label: USER_ROLE_STYLES[value].label,
      count: summary.byRole[value],
      textClassName: USER_ROLE_STYLES[value].textClassName,
      fillClassName: USER_ROLE_STYLES[value].fillClassName,
    })
  );
  const statusSegments: SummaryWidgetSegment<UserStatus>[] =
    USER_VIEW_STATUS_VALUES.map((value) => ({
      value,
      label: USER_STATUS_STYLES[value].label,
      count: summary.byStatus[value],
      textClassName: USER_STATUS_STYLES[value].textClassName,
      fillClassName: USER_STATUS_STYLES[value].fillClassName,
    }));

  return (
    <SummaryWidgetGroup>
      <SummaryWidget
        id="user-widget-roles"
        label="Roles"
        segments={roleSegments}
        selectedValue={soleValue(state.role)}
        onSegmentSelect={(value) =>
          onStateChange({ ...state, role: [value], page: 1 })
        }
      />
      <SummaryWidget
        id="user-widget-accounts"
        label="Accounts"
        segments={statusSegments}
        selectedValue={soleValue(state.status)}
        onSegmentSelect={(value) =>
          onStateChange({ ...state, status: [value], page: 1 })
        }
      />
    </SummaryWidgetGroup>
  );
}
