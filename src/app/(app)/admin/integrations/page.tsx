import type React from "react";
import { redirect } from "next/navigation";
import { Forbidden } from "~/components/errors/Forbidden";
import { PageContainer } from "~/components/layout/PageContainer";
import { PageHeader } from "~/components/layout/PageHeader";
import { HelpLink } from "~/components/help/HelpLink";
import { getViewer } from "~/lib/auth/viewer";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { getLoginUrl } from "~/lib/url";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Separator } from "~/components/ui/separator";
import {
  SectionNavLayout,
  type SectionNavItem,
} from "~/components/layout/SectionNav";
import { SectionAnchor } from "~/components/machines/machine-form/SectionAnchor";
import { getDiscordIntegrationSettings } from "./_data";
import { ActivitySummaryForm } from "./discord/activity-summary-form";
import { DiscordConfigForm } from "./discord/discord-config-form";
import { IntegrationsDirtyStateProvider } from "./integrations-dirty-state";
import { PinballMapConfigForm } from "./pinballmap/pinballmap-config-form";
import { getPinballMapAdminViewState } from "./pinballmap/read-model";
import { INTEGRATIONS_SECTION_IDS } from "./section-ids";
import {
  DEFAULT_ACTIVITY_SUMMARY_EVENTS,
  DEFAULT_ACTIVITY_SUMMARY_INTERVAL_HOURS,
  DEFAULT_ACTIVITY_SUMMARY_START_HOUR,
} from "~/lib/discord/activity-summary/events";
import type { ActivitySummaryViewState } from "./discord/types";

/** The page's section list, in page order. */
const SECTIONS: SectionNavItem[] = [
  { id: INTEGRATIONS_SECTION_IDS.discord, label: "Discord" },
  {
    id: INTEGRATIONS_SECTION_IDS.discordConnection,
    label: "Connection",
    depth: 2,
  },
  {
    id: INTEGRATIONS_SECTION_IDS.activitySummary,
    label: "Activity summary",
    depth: 2,
  },
  { id: INTEGRATIONS_SECTION_IDS.pinballMap, label: "Pinball Map" },
  {
    id: INTEGRATIONS_SECTION_IDS.pinballMapLocation,
    label: "Location",
    depth: 2,
  },
  {
    id: INTEGRATIONS_SECTION_IDS.regionAlerts,
    label: "Region alerts",
    depth: 2,
  },
];

export default async function AdminIntegrationsPage(): Promise<React.JSX.Element> {
  const { userId, role } = await getViewer();

  // Next.js executes layout.tsx and page.tsx in parallel, so returning
  // <Forbidden /> in AdminIntegrationsLayout does not stop this page from
  // running its loaders and serializing integration settings into the RSC
  // Flight payload (PP-gun8n, CORE-SEC-001).
  if (!userId) {
    redirect(getLoginUrl("/admin/integrations"));
  }

  if (!checkPermission("admin.integrations.manage", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }

  const [discordConfig, pinballMapState] = await Promise.all([
    getDiscordIntegrationSettings(),
    getPinballMapAdminViewState(),
  ]);

  // A missing singleton row reads as the column defaults (spec §2.2).
  const activitySummary: ActivitySummaryViewState = discordConfig
    ? {
        channelId: discordConfig.summaryChannelId,
        intervalHours: discordConfig.summaryIntervalHours,
        startHour: discordConfig.summaryStartHour,
        events: discordConfig.summaryEvents,
        status: discordConfig.summaryStatus,
        statusDetail: discordConfig.summaryStatusDetail,
        lastPostAtIso: discordConfig.summaryLastPostAt?.toISOString() ?? null,
      }
    : {
        channelId: null,
        intervalHours: DEFAULT_ACTIVITY_SUMMARY_INTERVAL_HOURS,
        startHour: DEFAULT_ACTIVITY_SUMMARY_START_HOUR,
        events: DEFAULT_ACTIVITY_SUMMARY_EVENTS,
        status: "not_configured",
        statusDetail: null,
        lastPostAtIso: null,
      };

  return (
    <IntegrationsDirtyStateProvider>
      <PageContainer size="standard">
        <PageHeader title="Integrations" />

        <SectionNavLayout sections={SECTIONS}>
          <div className="flex flex-col gap-6">
            <Card data-testid="discord-integration-card">
              <SectionAnchor id={INTEGRATIONS_SECTION_IDS.discord} />
              <CardHeader>
                <CardTitle className="text-xl">Discord</CardTitle>
                <CardDescription>Bot notifications.</CardDescription>
                <CardAction>
                  <HelpLink
                    href="/help/discord"
                    topic="Discord"
                    className="text-sm"
                  />
                </CardAction>
              </CardHeader>
              <CardContent className="space-y-6">
                <section
                  className="space-y-4"
                  aria-labelledby="discord-connection-heading"
                >
                  <SectionAnchor
                    id={INTEGRATIONS_SECTION_IDS.discordConnection}
                  />
                  <h3
                    id="discord-connection-heading"
                    className="text-base font-medium"
                  >
                    Connection
                  </h3>
                  <DiscordConfigForm
                    guildId={discordConfig?.guildId ?? ""}
                    inviteLink={discordConfig?.inviteLink ?? ""}
                    hasToken={!!discordConfig?.botTokenVaultId}
                  />
                </section>

                <Separator />

                <section
                  className="space-y-4"
                  aria-labelledby="discord-activity-summary-heading"
                >
                  <SectionAnchor
                    id={INTEGRATIONS_SECTION_IDS.activitySummary}
                  />
                  <h3
                    id="discord-activity-summary-heading"
                    className="text-base font-medium"
                  >
                    Activity summary
                  </h3>
                  <ActivitySummaryForm initialState={activitySummary} />
                </section>
              </CardContent>
            </Card>

            <Card data-testid="pinballmap-integration-card">
              <SectionAnchor id={INTEGRATIONS_SECTION_IDS.pinballMap} />
              <CardHeader>
                <CardTitle className="text-xl">Pinball Map</CardTitle>
                <CardDescription>
                  Syncs the tracked location&apos;s lineup and watches a region
                  for new machines.
                </CardDescription>
                <CardAction>
                  <HelpLink
                    href="/help/pinball-map"
                    topic="Pinball Map"
                    className="text-sm"
                  />
                </CardAction>
              </CardHeader>
              <CardContent>
                <PinballMapConfigForm initialState={pinballMapState} />
              </CardContent>
            </Card>
          </div>
        </SectionNavLayout>
      </PageContainer>
    </IntegrationsDirtyStateProvider>
  );
}
