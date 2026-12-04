import { getViewer } from "~/lib/auth/viewer";
import { redirect } from "next/navigation";
import type React from "react";
import { Forbidden } from "~/components/errors/Forbidden";
import { getLoginUrl } from "~/lib/url";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";

/**
 * Gates the admin layout shell. Because Next.js App Router runs layout.tsx and
 * page.tsx in parallel, every descendant page.tsx MUST also enforce its own
 * getViewer() + checkPermission() guard before loading data (CORE-SEC-001,
 * enforced by scripts/audit/check_layout_gated_pages.py).
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const { userId, role } = await getViewer();

  if (!userId) {
    redirect(getLoginUrl("/admin"));
  }

  if (!checkPermission("admin.access", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }

  return <>{children}</>;
}
