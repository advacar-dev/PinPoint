"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  removeInvitedUser,
  resendInvite,
  updateUserRole,
  type RemoveInvitedUserResult,
  type ResendInviteResult,
  type UpdateUserRoleResult,
} from "~/app/(app)/admin/users/actions";
import {
  ItemActionsMenu,
  type ItemMenuEntry,
  type ItemMenuSection,
} from "~/components/list-view/ItemActionsMenu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { ownerMachinesHref } from "~/lib/machines/links";
import { USER_ROLE_ORDER, USER_ROLE_STYLES } from "~/lib/users/view/config";
import type { UserRole, UserViewRow } from "~/lib/types";

type ErrorCode<T> = T extends { ok: false; code: infer Code } ? Code : never;

const ROLE_ERRORS: Record<ErrorCode<UpdateUserRoleResult>, string> = {
  UNAUTHORIZED: "Sign in again to change roles.",
  FORBIDDEN: "Only admins can change roles.",
  VALIDATION: "That role change is not valid. Refresh the page.",
  SELF_DEMOTION: "You can't demote yourself.",
  SERVER: "The role could not be changed. Try again.",
};

const RESEND_ERRORS: Record<ErrorCode<ResendInviteResult>, string> = {
  UNAUTHORIZED: "Sign in again to resend this invite.",
  FORBIDDEN: "Only admins can resend invites.",
  VALIDATION: "This invite could not be identified. Refresh the page.",
  NOT_FOUND: "This invite no longer exists. Refresh the page.",
  EMAIL_FAILED: "The invite email could not be sent. Try again.",
  SERVER: "The invite could not be resent. Try again.",
};

const REMOVE_ERRORS: Record<ErrorCode<RemoveInvitedUserResult>, string> = {
  UNAUTHORIZED: "Sign in again to remove this invitation.",
  FORBIDDEN: "Only admins can remove invitations.",
  VALIDATION: "This invitation could not be identified. Refresh the page.",
  NOT_FOUND: "This invitation no longer exists. Refresh the page.",
  SERVER: "The invitation could not be removed. Try again.",
};

type Pending = "role" | "resend" | "remove" | null;

/**
 * A person's ⋯ menu on the Users list (users-list §4), titled with their
 * name (list-views §6.6). Making someone an admin and removing an
 * invitation each ask first (§4.2, §4.3); every other choice acts at once.
 */
export function UserRowActions({
  row,
  isViewer,
}: {
  row: UserViewRow;
  /** The row is the Viewer's own (users-list §4.4). */
  isViewer: boolean;
}): React.JSX.Element {
  const [pending, setPending] = React.useState<Pending>(null);
  const [confirm, setConfirm] = React.useState<"admin" | "remove" | null>(null);
  const [, startTransition] = React.useTransition();
  const invited = row.status === "invited";

  function changeRole(role: UserRole): void {
    setPending("role");
    startTransition(async () => {
      const result = await updateUserRole(row.id, role, row.status);
      setPending(null);
      if (result.ok) {
        toast.success(`${row.name} is now ${USER_ROLE_STYLES[role].label}`);
      } else {
        toast.error(ROLE_ERRORS[result.code]);
      }
    });
  }

  function chooseRole(role: UserRole): void {
    if (role === row.role) return;
    // permissions-audit-allow: promoting to Admin asks first (users-list §4.3)
    if (role === "admin") {
      setConfirm("admin");
      return;
    }
    changeRole(role);
  }

  function resend(): void {
    setPending("resend");
    startTransition(async () => {
      const result = await resendInvite(row.id);
      setPending(null);
      if (result.ok) toast.success(`Invite resent to ${row.name}`);
      else toast.error(RESEND_ERRORS[result.code]);
    });
  }

  function remove(): void {
    setPending("remove");
    startTransition(async () => {
      const result = await removeInvitedUser(row.id);
      setPending(null);
      if (result.ok) toast.success(`Invitation for ${row.name} removed`);
      else toast.error(REMOVE_ERRORS[result.code]);
    });
  }

  function copyEmail(): void {
    void navigator.clipboard.writeText(row.email).then(
      () => toast.success("Email copied"),
      () => toast.error("The email could not be copied.")
    );
  }

  const roleEntries: ItemMenuEntry[] = USER_ROLE_ORDER.map((role) => {
    const locked = isViewer && role !== row.role;
    return {
      key: `role-${role}`,
      label: USER_ROLE_STYLES[role].label,
      checked: role === row.role,
      disabled: locked || pending !== null,
      disabledReason: locked ? "You can't demote yourself" : undefined,
      // permissions-audit-allow: the Admin choice opens its confirmation
      keepsFocus: role === "admin" && role !== row.role,
      onSelect: () => chooseRole(role),
    };
  });

  const general: ItemMenuEntry[] = invited
    ? [
        {
          key: "resend",
          label: "Resend invite",
          busy: pending === "resend",
          onSelect: resend,
        },
        { key: "copy-email", label: "Copy email", onSelect: copyEmail },
      ]
    : [
        { key: "profile", label: "View profile", href: `/u/${row.id}` },
        ...(row.machineCount > 0
          ? [
              {
                key: "machines",
                label: "View owned machines",
                href: ownerMachinesHref(row.id),
              },
            ]
          : []),
        { key: "copy-email", label: "Copy email", onSelect: copyEmail },
      ];

  const sections: ItemMenuSection[] = [
    general,
    { label: "Role", entries: roleEntries },
    ...(invited
      ? [
          [
            {
              key: "remove",
              label: "Remove invitation",
              destructive: true,
              busy: pending === "remove",
              keepsFocus: true,
              onSelect: () => setConfirm("remove"),
            },
          ],
        ]
      : []),
  ];

  return (
    <>
      <ItemActionsMenu
        label={`${row.name} actions`}
        title={row.name}
        sections={sections}
        testId="user-row-actions"
      />
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogContent>
          {confirm === "remove" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove invitation?</AlertDialogTitle>
                <AlertDialogDescription>
                  {row.name}&apos;s invite link will stop working, and any
                  machines they own will have no owner. This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  onClick={remove}
                >
                  Remove invitation
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Make {row.name} an admin?</AlertDialogTitle>
                <AlertDialogDescription>
                  Admins can manage every user, role, and setting.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => changeRole("admin")}>
                  Make admin
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
