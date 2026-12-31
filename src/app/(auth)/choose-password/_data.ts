import "server-only";

import { cache } from "react";
import { eq } from "drizzle-orm";

import { db } from "~/server/db";
import { userProfiles } from "~/server/db/schema";

/** The name on the account so far, for the person to check. */
export const getProfileName = cache(async (userId: string) =>
  db.query.userProfiles.findFirst({
    where: eq(userProfiles.id, userId),
    columns: { firstName: true, lastName: true },
  })
);
