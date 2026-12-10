import "server-only";

import { listSavedViews } from "~/lib/list-view/saved-views";
import {
  loadListSavedViews,
  type ListSavedViewsPageState,
} from "~/lib/list-view/saved-views-page";
import type { ListSearchParams } from "~/lib/list-view/url-state";
import type { ListUrlCodec } from "~/lib/list-view/view-request";
import type { UserViewSavedState, UserViewSavedViewSummary } from "~/lib/types";
import type { DbTransaction } from "~/server/db";
import {
  USER_VIEW_BUILT_IN_VIEWS,
  USER_VIEW_PAGE_PRESET_VIEW_ID,
} from "./config";
import {
  hasUserViewConfiguration,
  normalizeUserViewSavedState,
  parseUserViewState,
  serializeUserViewState,
  userViewStateAt,
} from "./state";

/** The admin Users page, User View's only Surface (users-list §2.1). */
const USERS_PAGE_PATHNAME = "/admin/users";

/** How User View URLs read and write (users-list §9). */
const userUrlCodec: ListUrlCodec<UserViewSavedState> = {
  hasConfiguration: hasUserViewConfiguration,
  pageOf: (searchParams) => parseUserViewState(searchParams).page,
  openParams: (state, page, viewId) =>
    serializeUserViewState(userViewStateAt(state, page), viewId),
};

/**
 * The account's user Saved Views, ordered by name, each configuration
 * re-validated as it is read (list-views §10.14).
 */
export async function listSavedUserViews(
  tx: DbTransaction,
  userId: string
): Promise<UserViewSavedViewSummary[]> {
  const rows = await listSavedViews(tx, userId, "users");
  return rows.map(({ id, name, state }) => ({
    id,
    name,
    state: normalizeUserViewSavedState(state),
  }));
}

/**
 * Loads the views the Users page offers the viewer. The page is not a main
 * page in list-views §10.8's sense, so it offers no Default View and a
 * configuration-free URL always opens the Page Preset (§10.10).
 */
export async function loadUserViewSavedViews(
  searchParams: ListSearchParams
): Promise<ListSavedViewsPageState<UserViewSavedState>> {
  return loadListSavedViews({
    host: "users",
    builtInViews: USER_VIEW_BUILT_IN_VIEWS,
    pagePresetViewId: USER_VIEW_PAGE_PRESET_VIEW_ID,
    isMainPage: false,
    mainPathname: USERS_PAGE_PATHNAME,
    searchParams,
    listSaved: listSavedUserViews,
    codec: userUrlCodec,
  });
}
