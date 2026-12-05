"use client";

import * as React from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import type { UserRole } from "~/lib/types";
import { updateUserRole, type UpdateUserRoleResult } from "./actions";
import { toast } from "sonner";

const ROLE_ERROR_MESSAGES: Record<
  Extract<UpdateUserRoleResult, { ok: false }>["code"],
  string
> = {
  UNAUTHORIZED: "Sign in again to change roles.",
  FORBIDDEN: "Only admins can change user roles.",
  VALIDATION: "That role change is not valid. Refresh the page.",
  SELF_DEMOTION: "You cannot demote yourself.",
  SERVER: "The role could not be updated. Try again.",
};

interface UserRoleSelectProps {
  userId: string;
  userName: string;
  currentRole: UserRole;
  currentUserId: string;
  userType?: "active" | "invited";
}

export function UserRoleSelect({
  userId,
  userName,
  currentRole,
  currentUserId,
  userType = "active",
}: UserRoleSelectProps): React.JSX.Element {
  const [isPending, startTransition] = React.useTransition();

  const handleRoleChange = (newRole: UserRole): void => {
    if (
      userType === "active" &&
      userId === currentUserId &&
      newRole !== "admin" // permissions-audit-allow: self-demotion invariant
    ) {
      toast.error("You cannot demote yourself.");
      return;
    }

    startTransition(async () => {
      const result = await updateUserRole(userId, newRole, userType);
      if (result.ok) {
        toast.success("Role updated successfully");
        return;
      }
      toast.error(ROLE_ERROR_MESSAGES[result.code]);
    });
  };

  return (
    <Select
      key={currentRole}
      defaultValue={currentRole}
      onValueChange={handleRoleChange}
      disabled={
        isPending || (userId === currentUserId && currentRole === "admin") // permissions-audit-allow: self-demotion invariant
      }
    >
      <SelectTrigger
        className="w-[120px]"
        aria-label={`Change role for ${userName}`}
      >
        <SelectValue placeholder="Select role" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="guest">Guest</SelectItem>
        <SelectItem value="member">Member</SelectItem>
        <SelectItem value="technician">Technician</SelectItem>
        <SelectItem value="admin">Admin</SelectItem>
      </SelectContent>
    </Select>
  );
}
