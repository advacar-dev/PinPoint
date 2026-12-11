"use server";

import { createClient } from "~/lib/supabase/server";
import { createAdminClient } from "~/lib/supabase/admin";
import { db } from "~/server/db";
import {
  userProfiles,
  invitedUsers,
  machines,
  issues,
  timelineEventPeople,
} from "~/server/db/schema";
import { lockOrganizationAccount } from "~/lib/users/organization-account";
import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { sendInviteEmail } from "~/lib/email/invite";
import { requireSiteUrl } from "~/lib/url";
import {
  invitedUserIdSchema,
  inviteUserSchema,
  organizationAccountSchema,
  updateUserRoleSchema,
} from "./schema";
import { log } from "~/lib/logger";
import { serverActionError } from "~/lib/observability/report-error";
import type { UserRole } from "~/lib/types";
import {
  createProtectedAction,
  type ProtectedActionResult,
} from "~/lib/actions";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { type Result, ok, err } from "~/lib/result";

interface AdminListUsersParams {
  page?: number;
  perPage?: number;
}

type AdminListUsersResult =
  | {
      data: {
        users: { id: string; email?: string | null | undefined }[];
      };
      error: null;
    }
  | {
      data: {
        users: [];
      };
      error: Error;
    };

interface AdminClientSubset {
  auth: {
    admin: {
      listUsers: (
        params?: AdminListUsersParams
      ) => Promise<AdminListUsersResult>;
    };
  };
}

function getAdminClient(): AdminClientSubset {
  if (process.env.NODE_ENV === "test") {
    return {
      auth: {
        admin: {
          listUsers: async (params) => {
            try {
              const result = (await db.execute(
                sql`SELECT id, email FROM auth.users ORDER BY email`
              )) as unknown;
              const rows = (
                Array.isArray(result)
                  ? result
                  : typeof result === "object" &&
                      result !== null &&
                      "rows" in result &&
                      Array.isArray(result.rows)
                    ? result.rows
                    : []
              ) as { id: string; email: string | null }[];

              const all = rows.map((row) => ({
                id: row.id,
                email: row.email ?? undefined,
              }));

              // Simulate GoTrue's server-side per-page cap so callers are
              // forced to paginate — mirrors the real Admin API contract that
              // motivated PP-a4st (a single unpaginated call can miss users,
              // and a short-but-non-empty page does not mean "last page").
              const MAX_PER_PAGE = 50;
              const perPage = Math.min(params?.perPage ?? 50, MAX_PER_PAGE);
              const page = params?.page ?? 1;
              const start = (page - 1) * perPage;
              const slice = all.slice(start, start + perPage);

              return {
                data: { users: slice },
                error: null,
              };
            } catch (err) {
              return {
                data: { users: [] },
                error: err instanceof Error ? err : new Error(String(err)),
              };
            }
          },
        },
      },
    };
  }
  return createAdminClient();
}

// Page size requested from the Admin API. GoTrue caps `per_page` server-side,
// so the effective page may be smaller — we rely on the returned row count, not
// this value, to decide when to stop.
const AUTH_USERS_PER_PAGE = 1000;
// Hard safety cap on pages scanned, so a misbehaving API (e.g. one that ignores
// the `page` param and returns a full page forever) can't loop unboundedly.
// 1000 pages × 1000 rows = 1,000,000 users — far beyond any realistic org.
const AUTH_USERS_MAX_PAGES = 1000;

/**
 * Look up an auth user by email across ALL pages of the Admin API.
 *
 * The Supabase Admin API (@supabase/auth-js) exposes no `getUserByEmail`, and
 * `listUsers()` is paginated (GoTrue defaults to 50 per page). A single
 * unpaginated call therefore misses a matching email that lands on page 2+,
 * which previously let a duplicate invite slip through. (PP-a4st)
 *
 * Termination is **count-based and independent of `nextPage`**: the client
 * derives `nextPage` from an HTTP `Link` header, which is absent when the
 * server omits it and is mis-parsed for page numbers >= 10 (a known auth-js
 * bug — it reads only the first digit). We instead page until the API returns
 * an empty page. We deliberately do NOT stop on a short-but-non-empty page,
 * because GoTrue caps `per_page` server-side, so a page smaller than requested
 * does not imply the last page.
 *
 * `email` must already be normalized (lowercased/trimmed) — the invite schema
 * applies `.trim().toLowerCase()` before this runs.
 */
async function findAuthUserByEmail(
  adminClient: AdminClientSubset,
  email: string
): Promise<{ id: string } | undefined> {
  for (let page = 1; page <= AUTH_USERS_MAX_PAGES; page++) {
    const { data, error } = await adminClient.auth.admin.listUsers({
      page,
      perPage: AUTH_USERS_PER_PAGE,
    });

    if (error) {
      log.error(
        { action: "inviteUser", page, err: error.message },
        "Failed to list auth users during validation"
      );
      throw error;
    }

    const match = data.users.find((u) => u.email?.toLowerCase() === email);
    if (match) {
      return match;
    }

    // An empty page means we've paged past the end — stop.
    if (data.users.length === 0) {
      return undefined;
    }
  }

  // Reached the page cap without an empty page: fail loud rather than silently
  // treating the email as unique on an incomplete scan.
  log.error(
    { action: "inviteUser", maxPages: AUTH_USERS_MAX_PAGES },
    "Aborting auth-user email scan: exceeded page cap"
  );
  throw new Error("Failed to verify email uniqueness against existing users");
}

export type UpdateUserRoleResult = ProtectedActionResult<
  { userId: string; role: UserRole },
  "SELF_DEMOTION"
>;

const updateUserRoleProtected = createProtectedAction({
  actionName: "updateUserRole",
  schema: updateUserRoleSchema,
  permission: "admin.users.roles",
  forbiddenMessage: "Only admins can change user roles.",
  serverErrorMessage: "An unexpected error occurred while updating the role.",
  handler: async (validated, { user }) => {
    // Constraint: Admin cannot demote themselves
    if (
      validated.userType === "active" &&
      validated.userId === user.id &&
      validated.newRole !== "admin" // permissions-audit-allow: self-demotion invariant
    ) {
      return err("SELF_DEMOTION", "Admins cannot demote themselves.");
    }

    if (validated.userType === "active") {
      await db
        .update(userProfiles)
        .set({ role: validated.newRole })
        .where(eq(userProfiles.id, validated.userId));
    } else {
      await db
        .update(invitedUsers)
        .set({ role: validated.newRole })
        .where(eq(invitedUsers.id, validated.userId));
    }

    revalidatePath("/admin/users");
    return ok({ userId: validated.userId, role: validated.newRole });
  },
});

export async function updateUserRole(
  userId: string,
  newRole: UserRole,
  userType: "active" | "invited" = "active"
): Promise<UpdateUserRoleResult> {
  return await updateUserRoleProtected({ userId, newRole, userType });
}

/**
 * Result of {@link inviteUser}. On success it carries the new invited-user id
 * plus the submitted name so the client can build a display row without a
 * round-trip. Errors are returned (not thrown) so the form can surface them via
 * `useActionState` (CORE-ARCH-007).
 */
export type InviteUserResult = Result<
  { userId: string; firstName: string; lastName: string },
  | "VALIDATION"
  | "FORBIDDEN"
  | "EMAIL_TAKEN"
  | "ALREADY_INVITED"
  | "EMAIL_FAILED"
  | "SERVER"
>;

export async function inviteUser(
  _prevState: InviteUserResult | undefined,
  formData: FormData
): Promise<InviteUserResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return err("FORBIDDEN", "You must be signed in to invite users.");
  }

  try {
    // Fetch role + name in one query (reused for permission check and email personalization)
    const currentUserProfile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, user.id),
      columns: { role: true, name: true },
    });

    const accessLevel = getAccessLevel(currentUserProfile?.role);
    if (!checkPermission("admin.users.invite", accessLevel)) {
      return err("FORBIDDEN", "You do not have permission to invite users.");
    }

    const parsed = inviteUserSchema.safeParse({
      firstName: formData.get("firstName"),
      lastName: formData.get("lastName"),
      email: formData.get("email"),
      role: formData.get("role"),
      sendInvite: formData.get("sendInvite") === "true",
    });

    if (!parsed.success) {
      log.warn(
        { action: "inviteUser", errors: parsed.error.issues },
        "Invite validation failed"
      );
      return err(
        "VALIDATION",
        parsed.error.issues[0]?.message ?? "Invalid input"
      );
    }

    const validated = parsed.data;

    // Check both auth.users and user_profiles — a user could exist in
    // auth.users without a profile row if the handle_new_user trigger failed.
    // listUsers is paginated and there is no getUserByEmail, so scan every
    // page: an unpaginated call misses collisions on page 2+. (PP-a4st)
    const adminClient = getAdminClient();
    const existingAuthUser = await findAuthUserByEmail(
      adminClient,
      validated.email
    );

    if (existingAuthUser) {
      return err(
        "EMAIL_TAKEN",
        "A user with this email already exists and is active."
      );
    }

    const existingProfile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.email, validated.email),
      columns: { id: true },
    });

    if (existingProfile) {
      return err(
        "EMAIL_TAKEN",
        "A user with this email already exists and is active."
      );
    }

    const existingInvited = await db.query.invitedUsers.findFirst({
      where: eq(invitedUsers.email, validated.email),
      columns: { id: true },
    });

    if (existingInvited) {
      return err("ALREADY_INVITED", "This user has already been invited.");
    }

    // Create invited user
    const [newInvited] = await db
      .insert(invitedUsers)
      .values({
        firstName: validated.firstName,
        lastName: validated.lastName,
        email: validated.email,
        role: validated.role,
      })
      .returning({ id: invitedUsers.id });

    if (!newInvited) {
      throw new Error("Failed to create invited user");
    }

    if (validated.sendInvite) {
      // Security: Use configured site URL to prevent Host Header Injection
      const siteUrl = requireSiteUrl("invite-user");

      const emailResult = await sendInviteEmail({
        to: validated.email,
        firstName: validated.firstName,
        inviterName: currentUserProfile?.name ?? "An administrator",
        siteUrl,
      });

      if (!emailResult.success) {
        // Log the full error but don't expose it to the client. The invited
        // row is intentionally left in place (creation succeeded before the
        // email step) so the admin can resend without re-entering details.
        log.error(
          {
            action: "inviteUser",
            email: validated.email,
            err: emailResult.error,
          },
          "Failed to send invitation email"
        );
        return err("EMAIL_FAILED", "Failed to send invitation email");
      }

      await db
        .update(invitedUsers)
        .set({ inviteSentAt: new Date() })
        .where(eq(invitedUsers.id, newInvited.id));
    }

    revalidatePath("/admin/users");
    return ok({
      userId: newInvited.id,
      firstName: validated.firstName,
      lastName: validated.lastName,
    });
  } catch (error) {
    return serverActionError(
      error,
      "SERVER",
      "An unexpected error occurred while inviting the user.",
      { action: "inviteUser" }
    );
  }
}

export type RemoveInvitedUserResult = ProtectedActionResult<
  { userId: string },
  "NOT_FOUND"
>;

const removeInvitedUserProtected = createProtectedAction({
  actionName: "removeInvitedUser",
  schema: invitedUserIdSchema,
  permission: "admin.users.roles",
  forbiddenMessage: "Only admins can remove invitations.",
  serverErrorMessage:
    "An unexpected error occurred while removing the invitation.",
  handler: async ({ userId }) => {
    const invited = await db.query.invitedUsers.findFirst({
      where: eq(invitedUsers.id, userId),
      columns: { id: true },
    });

    if (!invited) {
      return err("NOT_FOUND", "Invited user not found.");
    }

    await db.transaction(async (tx) => {
      await tx
        .update(machines)
        .set({ invitedOwnerId: null })
        .where(eq(machines.invitedOwnerId, userId));

      await tx
        .update(issues)
        .set({ invitedReportedBy: null })
        .where(eq(issues.invitedReportedBy, userId));

      // timeline_event_people.invited_id is ON DELETE RESTRICT (PP-tv9l), so
      // the delete below fails unless these references are cleared first. The
      // timeline rows stay; with both ids null the resolver renders the person
      // as "Former user".
      await tx
        .update(timelineEventPeople)
        .set({ invitedId: null })
        .where(eq(timelineEventPeople.invitedId, userId));

      await tx.delete(invitedUsers).where(eq(invitedUsers.id, userId));
    });

    revalidatePath("/admin/users");
    return ok({ userId });
  },
});

export async function removeInvitedUser(
  userId: string
): Promise<RemoveInvitedUserResult> {
  return await removeInvitedUserProtected({ userId });
}

export type ResendInviteResult = ProtectedActionResult<
  { userId: string },
  "NOT_FOUND" | "EMAIL_FAILED"
>;

const resendInviteProtected = createProtectedAction({
  actionName: "resendInvite",
  schema: invitedUserIdSchema,
  permission: "admin.users.roles",
  forbiddenMessage: "Only admins can resend invitations.",
  serverErrorMessage:
    "An unexpected error occurred while resending the invitation.",
  handler: async ({ userId }, { user }) => {
    const invited = await db.query.invitedUsers.findFirst({
      where: eq(invitedUsers.id, userId),
      columns: { email: true, firstName: true },
    });

    if (!invited) {
      return err("NOT_FOUND", "Invited user not found.");
    }

    // Security: Use configured site URL to prevent Host Header Injection
    const siteUrl = requireSiteUrl("resend-invite");

    const currentUser = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, user.id),
      columns: { name: true },
    });

    const emailResult = await sendInviteEmail({
      to: invited.email,
      firstName: invited.firstName,
      inviterName: currentUser?.name ?? "An administrator",
      siteUrl,
    });

    if (!emailResult.success) {
      log.error(
        {
          action: "resendInvite",
          userId,
          email: invited.email,
          err: emailResult.error,
        },
        "Failed to resend invitation email"
      );
      return err("EMAIL_FAILED", "Failed to send invitation email.");
    }

    await db
      .update(invitedUsers)
      .set({ inviteSentAt: new Date() })
      .where(eq(invitedUsers.id, userId));

    revalidatePath("/admin/users");
    return ok({ userId });
  },
});

export async function resendInvite(
  userId: string
): Promise<ResendInviteResult> {
  return await resendInviteProtected({ userId });
}

export type SetOrganizationAccountResult = ProtectedActionResult<
  { userId: string; isOrganizationAccount: boolean },
  "NOT_FOUND"
>;

/**
 * Mark or unmark the Organization account (users-list §4.6). Marking moves
 * the mark: every other account, Active or Invited, is unmarked in the same
 * transaction, so there is at most one (users-list §1). The partial unique
 * index on each table backs this up within that table.
 */
const setOrganizationAccountProtected = createProtectedAction({
  actionName: "setOrganizationAccount",
  schema: organizationAccountSchema,
  permission: "admin.users.roles",
  forbiddenMessage: "Only admins can change the Organization account.",
  serverErrorMessage:
    "An unexpected error occurred while changing the Organization account.",
  handler: async ({ userId, userType, isOrganizationAccount }) => {
    const table = userType === "active" ? userProfiles : invitedUsers;
    const found = await db
      .transaction(async (tx) => {
        await lockOrganizationAccount(tx);
        if (isOrganizationAccount) {
          // Unmark first: the partial unique index rejects a second mark.
          await tx
            .update(userProfiles)
            .set({ isOrganizationAccount: false })
            .where(eq(userProfiles.isOrganizationAccount, true));
          await tx
            .update(invitedUsers)
            .set({ isOrganizationAccount: false })
            .where(eq(invitedUsers.isOrganizationAccount, true));
        }
        const updated = await tx
          .update(table)
          .set({ isOrganizationAccount })
          .where(eq(table.id, userId))
          .returning({ id: table.id });
        if (updated.length === 0) {
          // Leave the previous mark where it was.
          tx.rollback();
        }
        return updated.length > 0;
      })
      .catch((error: unknown) => {
        if (error instanceof TransactionRollbackError) return false;
        throw error;
      });

    if (!found) {
      return err("NOT_FOUND", "User not found.");
    }

    revalidatePath("/admin/users");
    // Sticker owner lines name the Organization account (coin-door-stickers §2.7).
    revalidatePath("/m/stickers/print");
    return ok({ userId, isOrganizationAccount });
  },
});

export async function setOrganizationAccount(
  userId: string,
  userType: "active" | "invited",
  isOrganizationAccount: boolean
): Promise<SetOrganizationAccountResult> {
  return await setOrganizationAccountProtected({
    userId,
    userType,
    isOrganizationAccount,
  });
}
