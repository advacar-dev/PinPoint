"use client";

import * as React from "react";
import { SearchX, UserPlus } from "lucide-react";
import { exportUsersAction } from "~/app/(app)/admin/users/export-action";
import {
  createSavedUserViewAction,
  deleteSavedUserViewAction,
  renameSavedUserViewAction,
  setUserViewDefaultAction,
  updateSavedUserViewAction,
} from "~/app/(app)/admin/users/saved-view-actions";
import {
  ListTitleRow,
  ListView,
  PageActions,
  PageExportProvider,
  RegisterPageExport,
  useReturnFocus,
  usePageExportEntry,
  type ListDisplayModel,
  type ListPaginationModel,
  type ListSortModel,
  type PageExport,
} from "~/components/list-view";
import { useListViewHost } from "~/components/list-view/use-list-view-host";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty-state";
import { InviteUserDialog } from "~/components/users/InviteUserDialog";
import { isListPageSize } from "~/lib/list-view/url-state";
import {
  USER_VIEW_PAGE_PRESET_VIEW_ID,
  USER_VIEW_PRESET,
  USER_VIEW_SORTS,
} from "~/lib/users/view/config";
import {
  applyUserBuiltInView,
  hasUserViewConfiguration,
  isUserViewSortField,
  serializeUserViewState,
  toUserViewSavedState,
  userViewStateAt,
} from "~/lib/users/view/state";
import {
  LIST_PAGE_SIZES,
  USER_VIEW_SORT_FIELDS,
  type UserViewResult,
  type UserViewSavedViews,
  type UserViewState,
} from "~/lib/types";
import { buildUserFilters, presetUserFilters } from "./user-filters";
import { UserSummaryWidgets } from "./UserSummaryWidgets";
import { UserViewTable } from "./UserViewTable";

const NOUN = { one: "person", other: "people" } as const;

const USER_VIEW_ACTIONS = {
  create: createSavedUserViewAction,
  update: updateSavedUserViewAction,
  rename: renameSavedUserViewAction,
  remove: deleteSavedUserViewAction,
  setDefault: setUserViewDefaultAction,
};

function serialize(state: UserViewState, view: string | null): URLSearchParams {
  return serializeUserViewState(state, view);
}

/**
 * The Users page's actions (users-list §2.3): Invite user, the create
 * action, and Export in ⋯.
 */
function UsersPageActions(): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const returnFocus = useReturnFocus();
  const exportEntry = usePageExportEntry();
  return (
    <>
      <PageActions
        actions={[
          {
            key: "invite-user",
            label: "Invite user",
            icon: UserPlus,
            primary: true,
            onSelect: returnFocus.opens(() => setOpen(true)),
          },
        ]}
        menu={exportEntry ? [[exportEntry]] : []}
        foldSteps={[["invite-user"]]}
      />
      <InviteUserDialog
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={returnFocus.onCloseAutoFocus}
      />
    </>
  );
}

/**
 * User View on the shared List View (users-list §2): everyone, Active and
 * Invited, as a Table, with search, filters, sorting, Saved Views, and
 * Export.
 */
export function UserView({
  result,
  savedViews,
}: {
  result: UserViewResult;
  savedViews: UserViewSavedViews;
}): React.JSX.Element {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const defaults = USER_VIEW_PRESET;
  const { state, applied, edited, pagePresetName, isPending, update, views } =
    useListViewHost({
      resultState: result.state,
      savedViews,
      pagePresetViewId: USER_VIEW_PAGE_PRESET_VIEW_ID,
      pagePresetState: toUserViewSavedState(defaults),
      serialize,
      hasConfiguration: hasUserViewConfiguration,
      toSaved: toUserViewSavedState,
      withPage: userViewStateAt,
      applyBuiltIn: applyUserBuiltInView,
      defaultPageName: "Users",
      actions: USER_VIEW_ACTIONS,
    });

  const filters = buildUserFilters({
    state,
    defaults,
    onChange: (patch) => update(patch),
  });

  function resetFilters(): void {
    if (filters.every((filter) => filter.atPreset)) return;
    update(presetUserFilters(defaults));
  }

  const sort: ListSortModel = {
    fields: USER_VIEW_SORT_FIELDS.map((field) => ({
      value: field,
      label: USER_VIEW_SORTS[field].label,
    })),
    field: state.sort,
    dir: state.dir,
    label: `${USER_VIEW_SORTS[state.sort].label}, ${USER_VIEW_SORTS[state.sort].directionLabels[state.dir]}`,
    directionLabels: (field) =>
      isUserViewSortField(field)
        ? USER_VIEW_SORTS[field].directionLabels
        : { asc: "Ascending", desc: "Descending" },
    preferredDirection: (field) =>
      isUserViewSortField(field)
        ? USER_VIEW_SORTS[field].preferredDirection
        : "asc",
    onChange: (field, dir) => {
      if (isUserViewSortField(field)) update({ sort: field, dir });
    },
  };

  const display: ListDisplayModel = {
    pageSize: state.pageSize,
    pageSizes: LIST_PAGE_SIZES,
    onPageSizeChange: (pageSize) => {
      if (isListPageSize(pageSize)) update({ pageSize });
    },
  };

  const pagination: ListPaginationModel = {
    page: state.page,
    pageSize: state.pageSize,
    totalCount: result.totalCount,
    onPage: (page, fromBottom) => {
      update({ page }, false);
      if (fromBottom) rootRef.current?.scrollIntoView({ block: "start" });
    },
  };

  const exportQuery = serializeUserViewState({ ...state, page: 1 }).toString();
  const pageExport = React.useMemo<PageExport>(
    () => ({
      exportCsv: () => exportUsersAction({ query: exportQuery }),
      emptyMessage: "No users to export.",
    }),
    [exportQuery]
  );

  return (
    <PageExportProvider>
      <div ref={rootRef} className="scroll-mt-14">
        <RegisterPageExport value={pageExport} />
        <ListView
          label="Users list"
          noun={NOUN}
          titleRow={
            <ListTitleRow title="Users" actions={<UsersPageActions />} />
          }
          summary={
            <UserSummaryWidgets
              summary={result.summary}
              state={state}
              onStateChange={(next) => update(next, false)}
            />
          }
          search={{
            id: "user-view-search",
            label: "Search users",
            value: state.q,
            onSearch: (q) => update({ q }),
          }}
          primaryFilters={filters}
          secondaryFilters={[]}
          views={views}
          sort={sort}
          display={display}
          pagination={pagination}
          busy={isPending}
          onResetAll={resetFilters}
          emptyState={({ discard, openPagePreset }) =>
            applied && !edited ? (
              <EmptyState
                icon={SearchX}
                title={`No users in ${applied.name}`}
              />
            ) : (
              <EmptyState
                icon={SearchX}
                title="No users match"
                description="Try removing a filter or using a broader search."
                action={
                  <Button
                    type="button"
                    variant="outline"
                    onClick={applied ? discard : openPagePreset}
                  >
                    Back to {applied?.name ?? pagePresetName}
                  </Button>
                }
              />
            )
          }
        >
          <UserViewTable
            rows={result.rows}
            viewerId={result.viewerId}
            sort={sort}
          />
        </ListView>
      </div>
    </PageExportProvider>
  );
}
