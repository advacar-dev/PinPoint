import type React from "react";
import { isDiscordIntegrationConfigured } from "~/lib/discord/config";
import Link from "next/link";
import { NotificationPreferencesForm } from "./notifications/notification-preferences-form";
import { ensureNotificationPreferences } from "./_data";
import { requireSettingsViewer } from "./_viewer";
import { ACCOUNTS_HREF } from "~/lib/accounts-href";
import { Separator } from "~/components/ui/separator";
import { PageContainer } from "~/components/layout/PageContainer";
import { PageHeader } from "~/components/layout/PageHeader";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { DefaultReportModeForm } from "./reporting/default-report-mode-form";

export default async function SettingsPage(): Promise<React.JSX.Element> {
  const { userId, profile, account } = await requireSettingsViewer("/settings");

  const preferences = await ensureNotificationPreferences(userId);

  // Discord integration state for the preferences form (PP-2n5). Only need
  // the boolean here — skip the Vault decrypt that getDiscordConfig() does.
  const discordIntegrationEnabled = await isDiscordIntegrationConfigured();
  const userHasDiscord = account.discordUserId !== null;
  const canMultiple = checkPermission(
    "issues.report.quick",
    getAccessLevel(profile.role)
  );

  return (
    <PageContainer size="narrow">
      <PageHeader title="Settings" />

      <div className="space-y-6">
        <div>
          <h2 className="text-balance text-xl font-semibold mb-4">
            Profile Settings
          </h2>
          <Link
            href={`/u/${userId}`}
            className="text-primary text-sm hover:underline"
          >
            View your public profile →
          </Link>
        </div>

        <Separator />

        <div>
          <h2 className="text-balance text-xl font-semibold mb-4">
            Authentication & Accounts
          </h2>
          <Link
            href={ACCOUNTS_HREF}
            className="text-primary text-sm hover:underline"
          >
            Manage how you sign in and your connected accounts →
          </Link>
        </div>

        <Separator />

        <div>
          <h2 className="mb-4 text-balance text-xl font-semibold">
            App Preferences
          </h2>
          <DefaultReportModeForm
            initialMobileMode={profile.mobileReportMode}
            initialDesktopMode={profile.desktopReportMode}
            canMultiple={canMultiple}
          />
        </div>

        <Separator />

        <div>
          <h2 className="text-balance text-xl font-semibold mb-4">
            Notification Preferences
          </h2>
          {/* CORE-SEC-006: Map to minimal shape, strip userId */}
          <NotificationPreferencesForm
            preferences={{
              emailEnabled: preferences.emailEnabled,
              inAppEnabled: preferences.inAppEnabled,
              discordEnabled: preferences.discordEnabled,
              suppressOwnActions: preferences.suppressOwnActions,
              emailNotifyOnAssigned: preferences.emailNotifyOnAssigned,
              inAppNotifyOnAssigned: preferences.inAppNotifyOnAssigned,
              discordNotifyOnAssigned: preferences.discordNotifyOnAssigned,
              emailNotifyOnStatusChange: preferences.emailNotifyOnStatusChange,
              inAppNotifyOnStatusChange: preferences.inAppNotifyOnStatusChange,
              discordNotifyOnStatusChange:
                preferences.discordNotifyOnStatusChange,
              emailNotifyOnNewComment: preferences.emailNotifyOnNewComment,
              inAppNotifyOnNewComment: preferences.inAppNotifyOnNewComment,
              discordNotifyOnNewComment: preferences.discordNotifyOnNewComment,
              emailNotifyOnMentioned: preferences.emailNotifyOnMentioned,
              inAppNotifyOnMentioned: preferences.inAppNotifyOnMentioned,
              discordNotifyOnMentioned: preferences.discordNotifyOnMentioned,
              emailNotifyOnNewIssue: preferences.emailNotifyOnNewIssue,
              inAppNotifyOnNewIssue: preferences.inAppNotifyOnNewIssue,
              discordNotifyOnNewIssue: preferences.discordNotifyOnNewIssue,
              emailWatchNewIssuesGlobal: preferences.emailWatchNewIssuesGlobal,
              inAppWatchNewIssuesGlobal: preferences.inAppWatchNewIssuesGlobal,
              discordWatchNewIssuesGlobal:
                preferences.discordWatchNewIssuesGlobal,
              emailNotifyOnPinballMapComment:
                preferences.emailNotifyOnPinballMapComment,
              inAppNotifyOnPinballMapComment:
                preferences.inAppNotifyOnPinballMapComment,
              discordNotifyOnPinballMapComment:
                preferences.discordNotifyOnPinballMapComment,
            }}
            discordIntegrationEnabled={discordIntegrationEnabled}
            userHasDiscord={userHasDiscord}
          />
        </div>
      </div>
    </PageContainer>
  );
}
