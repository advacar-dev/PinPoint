import type React from "react";

import { OAuthErrorAlert } from "~/components/auth/oauth-error-alert";
import { Breadcrumb } from "~/components/layout/Breadcrumb";
import { PageContainer } from "~/components/layout/PageContainer";
import { PageHeader } from "~/components/layout/PageHeader";
import { Separator } from "~/components/ui/separator";
import { ACCOUNTS_HREF } from "~/lib/accounts-href";
import { countOtherAdmins, getOwnedMachineTotal } from "../_data";
import { requireSettingsViewer } from "../_viewer";
import { AccountEmail } from "../account-email";
import { getReassignmentTargets } from "../account-deletion";
import { ChangePasswordSection } from "../change-password-section";
import { ConnectedAccountsSection } from "../connected-accounts/connected-accounts-section";
import { DeleteAccountSection } from "../delete-account-section";
import { PasskeysSection } from "../passkeys/passkeys-section";

/** Authentication & Accounts (accounts spec 5.10). */
export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ oauth_error?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { userId, profile, account } =
    await requireSettingsViewer(ACCOUNTS_HREF);

  const { oauth_error: oauthError } = await searchParams;

  // The reassignment-target query lives in account-deletion.ts so the
  // integration test in src/test/integration/account-deletion.test.ts can
  // exercise the same filter logic (regression coverage for PP-aby).
  const [ownedMachineCount, members] = await Promise.all([
    getOwnedMachineTotal(userId),
    getReassignmentTargets(userId),
  ]);

  const isSoleAdmin =
    profile.role === "admin" && // permissions-audit-allow: sole-admin invariant (business rule)
    (await countOtherAdmins(userId)) === 0;

  return (
    <PageContainer size="narrow">
      <div className="space-y-1">
        <Breadcrumb section="settings" />
        <PageHeader title="Authentication & Accounts" />
      </div>

      <div className="space-y-6">
        <OAuthErrorAlert code={oauthError} />

        <div>
          <h2 className="text-balance text-xl font-semibold mb-4">
            Authentication
          </h2>
          <div className="mb-6">
            <AccountEmail email={account.email} />
          </div>
          <PasskeysSection userId={userId} email={account.email} />
          <h3 className="mt-6 mb-4 text-sm font-medium text-muted-foreground uppercase tracking-wide">
            Password
          </h3>
          <p className="text-pretty text-sm text-muted-foreground mb-4">
            Change your account password.
          </p>
          <ChangePasswordSection />
        </div>

        <Separator />

        <ConnectedAccountsSection />

        <Separator />

        <div>
          <h2 className="text-balance text-xl font-semibold mb-2 text-destructive-text">
            Danger Zone
          </h2>
          <p className="text-pretty text-sm text-muted-foreground mb-4">
            Permanently delete your account and anonymize your contributions.
          </p>
          <DeleteAccountSection
            ownedMachineCount={ownedMachineCount}
            members={members}
            isSoleAdmin={isSoleAdmin}
          />
        </div>
      </div>
    </PageContainer>
  );
}
