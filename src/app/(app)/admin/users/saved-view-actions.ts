"use server";

import { z } from "zod";
import {
  createSavedViewActionHandlers,
  type DefaultViewActionResult,
  type DefaultViewInput,
  type SavedViewActionResult,
} from "~/lib/list-view/saved-view-actions";
import { normalizeUserViewSavedState } from "~/lib/users/view/state";
import {
  LIST_PAGE_SIZES,
  USER_ROLES,
  USER_VIEW_MACHINES_VALUES,
  USER_VIEW_SORT_FIELDS,
  USER_VIEW_STATUS_VALUES,
} from "~/lib/types";

/**
 * User Saved View actions (spec list-views §10, users-list §8). A Saved
 * View belongs to the User View host. The Users page offers no Default
 * View (list-views §10.8), so no Built-in View can become one.
 */

// Values the User View parser accepts; the stored configuration is then
// re-validated exactly as URL parameters are (list-views §9.3, §10.14).
const savedStateSchema = z.object({
  q: z.string().max(200),
  role: z.array(z.enum(USER_ROLES)),
  status: z.array(z.enum(USER_VIEW_STATUS_VALUES)),
  machines: z.array(z.enum(USER_VIEW_MACHINES_VALUES)),
  sort: z.enum(USER_VIEW_SORT_FIELDS),
  dir: z.enum(["asc", "desc"]),
  pageSize: z.literal(LIST_PAGE_SIZES),
});

type UserSavedStateInput = z.infer<typeof savedStateSchema>;

const handlers = createSavedViewActionHandlers({
  host: "users",
  names: {
    create: "createSavedUserViewAction",
    update: "updateSavedUserViewAction",
    rename: "renameSavedUserViewAction",
    remove: "deleteSavedUserViewAction",
    setDefault: "setUserViewDefaultAction",
  },
  stateSchema: savedStateSchema,
  normalize: normalizeUserViewSavedState,
  builtInViewIds: () => [],
});

/** Save as new (list-views §5.3, §10.1). */
export async function createSavedUserViewAction(input: {
  name: string;
  state: UserSavedStateInput;
  makeDefault: boolean;
}): Promise<SavedViewActionResult> {
  return handlers.create({ ...input, makeDefault: false });
}

/** Save changes (list-views §5.3). */
export async function updateSavedUserViewAction(input: {
  id: string;
  state: UserSavedStateInput;
}): Promise<SavedViewActionResult> {
  return handlers.update(input);
}

export async function renameSavedUserViewAction(input: {
  id: string;
  name: string;
}): Promise<SavedViewActionResult> {
  return handlers.rename(input);
}

export async function deleteSavedUserViewAction(
  id: string
): Promise<SavedViewActionResult> {
  return handlers.remove(id);
}

/**
 * Offered for the List View contract only: the Users page has no Default
 * View (list-views §10.8), so every Built-in View target is rejected.
 */
export async function setUserViewDefaultAction(
  input: DefaultViewInput
): Promise<DefaultViewActionResult> {
  return handlers.setDefault(input);
}
