import type React from "react";
import { db } from "~/server/db";
import { loadHeaderNotifications } from "~/lib/notifications/queries";
import { getHealedViewer } from "~/lib/auth/viewer";
import { AppHeader } from "./AppHeader";
import { BottomTabBar } from "./BottomTabBar";
import changelogMeta from "@content/changelog-meta.json";
import { getChangelogSeen } from "~/lib/cookies/preferences";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import {
  reportModePath,
  resolveDefaultReportMode,
} from "~/lib/report/default-mode";
import { QuickSearchProvider } from "./QuickSearch";

export async function MainLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  // Read user preferences from cookies (server-side)
  const changelogSeen = await getChangelogSeen();

  // Compute unread changelog count from metadata file
  const newChangelogCount = Math.max(
    0,
    changelogMeta.totalEntries - changelogSeen
  );

  // Shares the request's getUser() and profile read with the page
  // (getViewer), and heals a missing profile row.
  const { userId, profile: userProfile } = await getHealedViewer();

  const enrichedNotifications = userId
    ? await loadHeaderNotifications(db, userId)
    : [];

  const canMultiple =
    Boolean(userId) &&
    checkPermission("issues.report.quick", getAccessLevel(userProfile?.role));
  const mobileReportHref = reportModePath(
    resolveDefaultReportMode(
      userProfile?.mobileReportMode ?? "quick",
      canMultiple,
      "quick"
    )
  );
  const desktopReportHref = reportModePath(
    resolveDefaultReportMode(
      userProfile?.desktopReportMode ?? "detailed",
      canMultiple,
      "detailed"
    )
  );

  return (
    <QuickSearchProvider>
      <div className="flex h-full flex-col bg-background text-foreground">
        {/* Unified AppHeader — always rendered, adapts at md: breakpoint */}
        <AppHeader
          isAuthenticated={!!userId}
          userName={userProfile?.name ?? "User"}
          role={userProfile?.role}
          userId={userId}
          notifications={enrichedNotifications}
          newChangelogCount={newChangelogCount}
          reportHref={desktopReportHref}
        />

        {/* Main Content */}
        {/* scroll-pt-14: reserves space for the 56px sticky AppHeader so
            browser scroll-into-view doesn't place interactive elements under it
            (a pinned phone List Header sets its own; globals.css).
            Mobile scroll-pb: the same for the fixed bottom tab bar, plus a
            floating action's clearance when a page shows one (WCAG 2.4.11;
            globals.css defines it).
            relative: <main> is the scroller, so it must also be the containing
            block for absolutely positioned content (sr-only live regions
            included). Otherwise that content overflows the document, which
            then scrolls the app header away. */}
        <main
          id="main-content"
          tabIndex={-1}
          className="relative flex-1 overflow-y-auto scroll-pt-14 max-md:scroll-pb-[calc(56px+env(safe-area-inset-bottom)+8px+var(--floating-action-clearance,0px))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {/* Extra bottom padding on mobile so content isn't hidden behind the
              fixed tab bar. A List View's phone pager ends the page, so there
              it is exactly the tab bar's height (list-views §7.8). */}
          <div className="@container px-4 sm:px-8 lg:px-10 pb-[calc(88px+env(safe-area-inset-bottom))] max-md:[&:has([data-list-phone-pager])]:pb-[calc(57px+env(safe-area-inset-bottom))] md:pb-0">
            {children}
          </div>
        </main>

        {/* Fixed bottom tab bar — mobile only (md:hidden is applied inside the component) */}
        <BottomTabBar role={userProfile?.role} reportHref={mobileReportHref} />
      </div>
    </QuickSearchProvider>
  );
}
