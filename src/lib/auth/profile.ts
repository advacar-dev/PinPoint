import { db } from "~/server/db";
import {
  userProfiles,
  notificationPreferences,
  invitedUsers,
  machines,
  issues,
  issueWatchers,
  timelineEventPeople,
} from "~/server/db/schema";
import { eq, and, isNull, sql } from "drizzle-orm";
import type { User } from "@supabase/supabase-js";
import { log } from "~/lib/logger";
import { errorMessage } from "~/lib/errors";
import { reportError } from "~/lib/observability/report-error";
import { deriveName } from "~/lib/auth/derive-name";
import { lockOrganizationAccount } from "~/lib/users/organization-account";
import { attachSignedUpGuestReporter } from "~/lib/timeline/issue-timeline-helpers";
import type { UserRole } from "~/lib/types";

/**
 * Ensures a user profile exists in the database.
 * If the profile is missing (e.g. after a database reset), it recreates it
 * using metadata from the Supabase Auth user object.
 *
 * This replicates the logic from the `handle_new_user` SQL trigger and
 * `claim_account_history` (drizzle/0118). Notification
 * preference defaults come from the Drizzle schema, keeping a single source of
 * truth. If you change schema defaults, also update the SQL trigger to match —
 * and the name derivation lives in `~/lib/auth/derive-name`, mirrored by
 * `derive_profile_name()` in SQL.
 */
export async function ensureUserProfile(user: User): Promise<void> {
  try {
    // Check if profile exists
    const profile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, user.id),
      columns: { id: true },
    });

    if (profile) {
      return;
    }

    log.info(
      { userId: user.id },
      "User profile missing, attempting to recreate (auto-healing)"
    );

    // Recreate profile
    const avatarUrl = (user.user_metadata["avatar_url"] as string) || null;

    // Check for existing invited user to inherit role and name
    // Default to "guest" for non-invited signups (least-privilege)
    let role: UserRole = "guest";
    let invited:
      | {
          id: string;
          firstName: string;
          lastName: string;
          isOrganizationAccount: boolean;
        }
      | undefined;
    // The invite and past guest reports belong to whoever holds the address, so
    // they join the account only once it is confirmed (drizzle/0118).
    const isConfirmed = Boolean(user.email_confirmed_at);
    if (user.email && isConfirmed) {
      const invitedUser = await db.query.invitedUsers.findFirst({
        where: eq(invitedUsers.email, user.email.toLowerCase()),
        columns: {
          id: true,
          role: true,
          firstName: true,
          lastName: true,
          isOrganizationAccount: true,
        },
      });
      if (invitedUser) {
        role = invitedUser.role;
        invited = {
          id: invitedUser.id,
          firstName: invitedUser.firstName,
          lastName: invitedUser.lastName,
          isOrganizationAccount: invitedUser.isOrganizationAccount,
        };
      }
    }

    const email = user.email;
    if (!email) {
      // Email is a NOT NULL column and the primary identity anchor; a Supabase
      // user without one can't have a valid profile recreated.
      throw new Error(
        `Cannot recreate user profile for ${user.id}: Supabase user has no email`
      );
    }

    // Must match `derive_profile_name()` in drizzle/0064 — this path and the
    // trigger write the same row for the same user under different conditions,
    // and a divergence shows up as a name that depends on which ran first
    // (PP-if48).
    const derivedName = deriveName(user.user_metadata, email);

    // Same precedence the trigger applies: an admin who sent the invite typed
    // this person's name, which beats anything a provider handle can give us —
    // but not a name the user typed themselves. `derived` is exactly that
    // distinction. Narrow window (the trigger deletes the invited row on
    // signup, so this only fires when the trigger did not run at all), but
    // skipping it would reintroduce the divergence the comment above forbids.
    const { firstName, lastName } =
      invited && derivedName.derived ? invited : derivedName;

    // One transaction, like the trigger: a failure part-way through must not
    // leave a profile behind, because the early return above would then skip
    // the invited-user conversion on every later request.
    await db.transaction(async (tx) => {
      if (invited?.isOrganizationAccount) await lockOrganizationAccount(tx);
      await tx.insert(userProfiles).values({
        id: user.id,
        email,
        firstName,
        lastName,
        avatarUrl,
        role, // Inherited from invited user or default "guest"
        // An invited Organization account stays it after signup (users-list
        // §4.6), unless a profile already holds the mark. Mirrors
        // claim_account_history in drizzle/0118.
        isOrganizationAccount:
          (invited?.isOrganizationAccount ?? false) &&
          (await tx.query.userProfiles.findFirst({
            where: eq(userProfiles.isOrganizationAccount, true),
            columns: { id: true },
          })) === undefined,
      });

      // Recreate notification preferences
      // Check if they exist first (just in case)
      const prefs = await tx.query.notificationPreferences.findFirst({
        where: eq(notificationPreferences.userId, user.id),
      });

      if (!prefs) {
        // Only userId is required — schema defaults handle all preference values.
        // This keeps a single source of truth for defaults in the schema.
        await tx.insert(notificationPreferences).values({
          userId: user.id,
        });
      }

      // Transfer guest issues (by email)
      // Matches SQL: WHERE reporter_email = NEW.email AND reported_by IS NULL AND invited_reported_by IS NULL
      const issueIdsToWatch = new Set<string>();
      const transferredGuestIssues = await tx
        .update(issues)
        .set({
          reportedBy: user.id,
          reporterName: null,
          reporterEmail: null,
        })
        .where(
          and(
            isConfirmed
              ? eq(issues.reporterEmail, email.toLowerCase())
              : sql`false`,
            isNull(issues.reportedBy),
            isNull(issues.invitedReportedBy)
          )
        )
        .returning({ id: issues.id });
      transferredGuestIssues.forEach((issue) => issueIdsToWatch.add(issue.id));
      // The account becomes the reporter on those issues' machine-timeline
      // issue_opened events (PP-0fg0.3).
      await attachSignedUpGuestReporter(tx, {
        issueIds: transferredGuestIssues.map((issue) => issue.id),
        userId: user.id,
      });

      // Handle invited users transfer
      if (invited) {
        // Transfer machines
        await tx
          .update(machines)
          .set({
            ownerId: user.id,
            invitedOwnerId: null,
          })
          .where(eq(machines.invitedOwnerId, invited.id));

        // Transfer issues reported by invited user
        const transferredInvitedIssues = await tx
          .update(issues)
          .set({
            reportedBy: user.id,
            invitedReportedBy: null,
            reporterName: null,
            reporterEmail: null,
          })
          .where(eq(issues.invitedReportedBy, invited.id))
          .returning({ id: issues.id });

        // Must run BEFORE the invited_users DELETE: the ON DELETE RESTRICT FK
        // on timeline_event_people.invited_id makes the delete fail otherwise
        // (PP-tv9l). Mirrors the trigger in drizzle/0064.
        await tx
          .update(timelineEventPeople)
          .set({
            userId: user.id,
            invitedId: null,
          })
          .where(eq(timelineEventPeople.invitedId, invited.id));

        // Delete the invited user record
        await tx.delete(invitedUsers).where(eq(invitedUsers.id, invited.id));

        transferredInvitedIssues.forEach((issue) =>
          issueIdsToWatch.add(issue.id)
        );
      }

      if (issueIdsToWatch.size > 0) {
        await tx
          .insert(issueWatchers)
          .values(
            [...issueIdsToWatch].map((issueId) => ({
              issueId,
              userId: user.id,
            }))
          )
          .onConflictDoNothing();
      }
    });

    log.info({ userId: user.id }, "User profile auto-healed successfully");
  } catch (error) {
    log.error(
      {
        userId: user.id,
        err: errorMessage(error, "Unknown"),
      },
      "Failed to auto-heal user profile"
    );
    reportError(error, {
      action: "ensureUserProfile",
      userId: user.id,
      bestEffort: true,
    });
    // We don't throw here to avoid crashing the page, but the subsequent queries might fail
    // or the user might see a degraded experience.
  }
}
