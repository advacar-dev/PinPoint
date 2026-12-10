"use server";

import { eq } from "drizzle-orm";
import {
  createProtectedAction,
  type ProtectedActionResult,
} from "~/lib/actions";
import {
  stickerOptionsSchema,
  type StickerOptions,
} from "~/lib/machines/stickers/defaults";
import { err, ok } from "~/lib/result";
import { db } from "~/server/db";
import { userProfiles } from "~/server/db/schema";

export type SavePrintStickerDefaultsResult = ProtectedActionResult<null>;

const savePrintStickerDefaultsProtected = createProtectedAction({
  actionName: "savePrintStickerDefaultsAction",
  schema: stickerOptionsSchema,
  permission: "machines.stickers.defaults",
  handler: async ({ spares, showOwner }, { user }) => {
    const defaults: StickerOptions = { spares, showOwner };
    const [updated] = await db
      .update(userProfiles)
      .set({ printStickerDefaults: defaults, updatedAt: new Date() })
      .where(eq(userProfiles.id, user.id))
      .returning({ id: userProfiles.id });
    if (!updated) {
      return err(
        "SERVER",
        "Your sticker defaults could not be saved. Try again."
      );
    }
    return ok(null);
  },
});

/**
 * Saves Print stickers' Options as the person's sticker print defaults
 * (coin-door-stickers §4.15): never machines, filters, or owner lines.
 */
export async function savePrintStickerDefaultsAction(
  options: StickerOptions
): Promise<SavePrintStickerDefaultsResult> {
  return await savePrintStickerDefaultsProtected(options);
}
