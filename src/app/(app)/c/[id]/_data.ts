import { cache } from "react";
import { z } from "zod";
import {
  getCollection,
  getCollectionByViewToken,
  getCollectionPickerMachines,
  getCollectionViewToken,
  type PickerMachine,
  type UserCollection,
} from "~/lib/collections/user";
import {
  canEditCollection,
  canManageCollection,
  canViewCollection,
} from "~/lib/permissions/collections";
import { isEditorCollaborator } from "~/lib/collections/collaborators";
import { getViewer } from "~/lib/auth/viewer";
import { db } from "~/server/db";

export interface CollectionForLayout {
  collection: UserCollection;
  viewerCanManage: boolean;
  /**
   * The viewer may edit content (name + machines): owner OR an editor
   * collaborator (PP-wqit.7). Broader than `viewerCanManage`, which stays
   * owner-only (delete / share-link / manage collaborators).
   */
  viewerCanEdit: boolean;
  /**
   * The handle from the URL (a collection id OR a view token). Tab links and
   * revalidatePath use THIS, not `collection.id`, so a view-token visitor stays
   * on `/c/<token>/…` and never sees the internal uuid.
   */
  handle: string;
  /**
   * The handle used was a view token (the URL carries a shared capability), so
   * the view suppresses the Referer header. Independent of `viewerCanManage` —
   * the owner opening their own share link is `viaViewToken` yet still manages.
   */
  viaViewToken: boolean;
}

const uuidSchema = z.uuid();

/**
 * Request-deduped machine choice for the collection create/edit/add pickers:
 * every machine not marked Removed, plus the collection's own (spec 2.7). The
 * layout's Edit modal and the empty Overview's inline picker both need it;
 * caching collapses them to one query. My Collections' Create dialog passes
 * null, for a collection not yet created.
 */
export const getPickerMachines = cache(
  async (collectionId: string | null): Promise<PickerMachine[]> =>
    getCollectionPickerMachines(db, collectionId)
);

/**
 * Request-deduped share-token lookup for the owner-only Share dialog. Kept
 * separate from `getCollection` so non-owners, print pages, metadata, and
 * export routes never read `collections.view_token` over the wire.
 */
export const getCollectionShareToken = cache(
  async (collectionId: string): Promise<string | null> =>
    getCollectionViewToken(db, collectionId)
);

/**
 * Request-deduped fetch shared by the (tabs) layout and tab pages.
 *
 * `handle` is either a collection id or a view token. Access (can-view) depends
 * on the handle; management (can-edit) always depends on the viewer's identity:
 * - **uuid** -> resolve by id; can-view requires owner/admin. A uuid is NOT a
 *   capability, so a non-owner gets null (404) — the id stays a non-secret
 *   identifier. We never fall through to a token lookup (a uuid can't be one).
 * - **anything else** -> treat as a view token; a valid token grants can-view to
 *   ANYONE (anonymous OK), a miss is null.
 *
 * `viewerCanManage` is `canManageCollection(viewer)` on BOTH paths — the token
 * only widens who may read; the owner opening their own share link still gets
 * full edit/share controls, and a non-owner with the link stays read-only.
 *
 * The route maps null -> notFound() so a private collection's existence is
 * never revealed (404 not 403).
 */
export const getCollectionForLayout = cache(
  async (handle: string): Promise<CollectionForLayout | null> => {
    const viewer = await getViewer();

    if (uuidSchema.safeParse(handle).success) {
      // The handle IS the collection id, so the collaborator lookup does not
      // wait for the collection: both start together and cost one round trip
      // (PP-90to2.5). An owner's lookup is wasted work, one cheap indexed read,
      // but a non-owner would otherwise wait on the collection first (and an
      // editor collaborator reaches the collection from "Shared with you",
      // PP-wqit.7).
      const [collection, isEditor] = await Promise.all([
        getCollection(undefined, handle),
        isEditorCollaborator(db, handle, viewer.userId),
      ]);
      if (!collection) return null;
      const viewerCanManage = canManageCollection(collection, viewer);
      if (
        !viewerCanManage &&
        !canViewCollection(collection, viewer) &&
        !isEditor
      ) {
        return null;
      }
      return {
        collection,
        viewerCanManage,
        viewerCanEdit: canEditCollection(collection, viewer, isEditor),
        handle,
        viaViewToken: false,
      };
    }

    // Token path: a valid token grants read to anyone; the viewer's identity
    // still decides management (owner keeps controls, others are read-only).
    const collection = await getCollectionByViewToken(undefined, handle);
    if (!collection) return null;
    const viewerCanManage = canManageCollection(collection, viewer);
    const isEditor = viewerCanManage
      ? false
      : await isEditorCollaborator(db, collection.id, viewer.userId);
    return {
      collection,
      viewerCanManage,
      viewerCanEdit: canEditCollection(collection, viewer, isEditor),
      handle,
      viaViewToken: true,
    };
  }
);
