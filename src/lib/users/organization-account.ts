import "server-only";

import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "~/server/db";
import { invitedUsers, userProfiles } from "~/server/db/schema";

/**
 * Serializes every write of the Organization mark until the transaction ends.
 * The database guard (guard_one_organization_account, drizzle/0117) takes the
 * same lock; take it before reading who holds the mark, so a concurrent write
 * cannot change the answer before this transaction writes.
 */
export async function lockOrganizationAccount(tx: Tx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('pinpoint.organization_account'))`
  );
}

/**
 * The Organization account (users-list §1): the one account that stands for
 * the organization running PinPoint. It is an Active account or, before it
 * signs up, an Invited one; `id` is from that kind's own table.
 */
export interface OrganizationAccount {
  kind: "active" | "invited";
  id: string;
  /** Display name only, never an email (CORE-SEC-007). */
  name: string;
}

/**
 * The Organization account, or null when no account is marked. The write path
 * (setOrganizationAccount) keeps it to one across both tables; if both ever
 * held one, the Active account wins, as it would once the invite is accepted.
 */
export async function getOrganizationAccount(): Promise<OrganizationAccount | null> {
  const [active, invited] = await Promise.all([
    db.query.userProfiles.findFirst({
      where: eq(userProfiles.isOrganizationAccount, true),
      columns: { id: true, name: true },
    }),
    db.query.invitedUsers.findFirst({
      where: eq(invitedUsers.isOrganizationAccount, true),
      columns: { id: true, name: true },
    }),
  ]);
  if (active) return { kind: "active", ...active };
  if (invited) return { kind: "invited", ...invited };
  return null;
}
