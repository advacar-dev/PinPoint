import { sendEmail } from "./client";
import { ACCOUNTS_HREF } from "~/lib/accounts-href";
import { formatDateTime } from "~/lib/dates";
import { escapeHtml } from "~/lib/markdown";

interface PasskeyChangeEmailParams {
  to: string;
  change: "added" | "removed";
  passkeyName: string;
  changedAt: Date;
  siteUrl: string;
}

const DIRECTION = { added: "added to", removed: "removed from" } as const;

export function renderPasskeyChangeEmailHtml({
  change,
  passkeyName,
  changedAt,
  siteUrl,
}: Omit<PasskeyChangeEmailParams, "to">): string {
  const accountsUrl = `${siteUrl}${ACCOUNTS_HREF}`;
  const ifNotYou =
    change === "added"
      ? "If this wasn't you, remove the passkey and change your password."
      : "If this wasn't you, change your password.";

  return `
    <h2>Passkey ${change}</h2>
    <p>
      The passkey &ldquo;${escapeHtml(passkeyName)}&rdquo; was ${DIRECTION[change]} your
      PinPoint account on ${formatDateTime(changedAt)} (Austin time).
    </p>
    <p>${ifNotYou}</p>
    <p><a href="${accountsUrl}">Review your passkeys</a></p>
  `;
}

/** Tell a person a passkey was added or removed (accounts spec 5.5). */
export async function sendPasskeyChangeEmail({
  to,
  ...change
}: PasskeyChangeEmailParams): Promise<{ success: boolean; error?: unknown }> {
  return sendEmail({
    to,
    subject: `Passkey ${DIRECTION[change.change]} your PinPoint account`,
    html: renderPasskeyChangeEmailHtml(change),
  });
}
