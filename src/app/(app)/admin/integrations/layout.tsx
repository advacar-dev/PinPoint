import type React from "react";
import { redirect } from "next/navigation";
import { Forbidden } from "~/components/errors/Forbidden";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { getViewer } from "~/lib/auth/viewer";
import { getLoginUrl } from "~/lib/url";

/**
 * The page and every nested integration route require the same capability.
 * The parent Admin layout also checks broad admin access; this narrower guard
 * keeps the route shell aligned with the action-level permission.
 *
 * Next.js App Router runs layout.tsx and page.tsx in parallel, so every
 * descendant page.tsx MUST independently check `admin.integrations.manage`
 * before loading data (CORE-SEC-001, enforced by
 * scripts/audit/check_layout_gated_pages.py).
 */
export default async function AdminIntegrationsLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const { userId, role } = await getViewer();
  if (!userId) redirect(getLoginUrl("/admin/integrations"));

  if (!checkPermission("admin.integrations.manage", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }

  return <>{children}</>;
}
