import type React from "react";
import { type Metadata } from "next";
import { redirect } from "next/navigation";
import { Forbidden } from "~/components/errors/Forbidden";
import { PageContainer } from "~/components/layout/PageContainer";
import { UserView } from "~/components/users/view/UserView";
import { getViewer } from "~/lib/auth/viewer";
import { toListSearchParams } from "~/lib/list-view/url-state";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { getLoginUrl } from "~/lib/url";
import { loadUserView } from "~/lib/users/view/queries";
import { loadUserViewSavedViews } from "~/lib/users/view/saved-views";

export const metadata: Metadata = {
  title: "Users | PinPoint",
};

interface UsersPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The admin Users page, User View's only Surface (users-list §2.1): every
 * person, Active and Invited, as a Table.
 */
export default async function AdminUsersPage({
  searchParams,
}: UsersPageProps): Promise<React.JSX.Element> {
  const { userId, role } = await getViewer();

  // Next.js executes layout.tsx and page.tsx in parallel, so returning
  // <Forbidden /> in AdminLayout does not stop this page from loading
  // emails into the RSC payload; the page checks for itself (PP-gun8n,
  // CORE-SEC-001, CORE-SEC-007).
  if (!userId) {
    redirect(getLoginUrl("/admin/users"));
  }
  if (!checkPermission("admin.access", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }

  const viewSearchParams = toListSearchParams(await searchParams);
  const { savedViews, redirectTo } =
    await loadUserViewSavedViews(viewSearchParams);
  if (redirectTo) redirect(redirectTo);
  const result = await loadUserView({
    searchParams: viewSearchParams,
    viewerId: userId,
  });

  return (
    <PageContainer size="wide" className="max-md:pt-3">
      <UserView result={result} savedViews={savedViews} />
    </PageContainer>
  );
}
