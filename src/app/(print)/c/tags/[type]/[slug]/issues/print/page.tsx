import type React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import {
  canonicalTagPath,
  getTagForLayout,
} from "~/app/(app)/c/tags/[type]/[slug]/_data";
import { IssuePrintOptions } from "~/components/issues/print/IssuePrintOptions";
import { loadIssuePrint } from "~/lib/issues/print/load";

export const metadata: Metadata = { title: "Print issues · PinPoint" };

/** Print options for a Tag's Issues tab (issues-list §9, 2.4). */
export default async function TagIssuesPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ type: string; slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ type, slug }, rawSearchParams] = await Promise.all([
    params,
    searchParams,
  ]);
  const resolved = await getTagForLayout(type, slug);
  if (!resolved) notFound();
  const canonical = canonicalTagPath(
    resolved,
    { type, slug },
    "/issues/print",
    rawSearchParams
  );
  if (canonical !== null) redirect(canonical);
  const data = await loadIssuePrint({
    searchParams: rawSearchParams,
    scope: resolved.tag.machines.map((machine) => machine.initials),
    list: {
      name: resolved.tag.name,
      kind: "Tag",
      path: `${resolved.tag.href}/issues`,
    },
  });
  return <IssuePrintOptions data={data} />;
}
