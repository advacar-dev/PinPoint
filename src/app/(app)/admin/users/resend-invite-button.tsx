"use client";

import type * as React from "react";
import { useTransition } from "react";
import { Button } from "~/components/ui/button";
import { MailCheck } from "lucide-react";
import { resendInvite, type ResendInviteResult } from "./actions";
import { toast } from "sonner";

const RESEND_ERROR_MESSAGES: Record<
  Extract<ResendInviteResult, { ok: false }>["code"],
  string
> = {
  UNAUTHORIZED: "Sign in again to resend this invitation.",
  FORBIDDEN: "Only admins can resend invitations.",
  VALIDATION: "This invitation could not be identified. Refresh the page.",
  NOT_FOUND: "This invitation no longer exists. Refresh the page.",
  EMAIL_FAILED: "The invitation email could not be sent. Try again.",
  SERVER: "The invitation could not be resent. Try again.",
};

interface ResendInviteButtonProps {
  userId: string;
  userName: string;
}

export function ResendInviteButton({
  userId,
  userName,
}: ResendInviteButtonProps): React.JSX.Element {
  const [isPending, startTransition] = useTransition();

  function handleResend(): void {
    startTransition(async () => {
      const result = await resendInvite(userId);
      if (result.ok) {
        toast.success("Invitation resent successfully");
        return;
      }
      toast.error(RESEND_ERROR_MESSAGES[result.code]);
    });
  }

  return (
    <Button
      variant="outline"
      size="sm"
      className="h-8 text-xs"
      onClick={handleResend}
      loading={isPending}
      aria-label={`Resend invite to ${userName}`}
    >
      <MailCheck className="mr-2 size-3" />
      Resend Invite
    </Button>
  );
}
