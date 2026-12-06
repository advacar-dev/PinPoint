import type React from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCollectionForLayout } from "~/app/(app)/c/[id]/_data";
import { IssuePrintOptions } from "~/components/issues/print/IssuePrintOptions";
import { loadIssuePrint } from "~/lib/issues/print/load";

export const metadata: Metadata = { title: "Print issues · PinPoint" };

/** Print options for a Collection's Issues tab (issues-list §9, 2.4). */
export default async function CollectionIssuesPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ id }, rawSearchParams] = await Promise.all([params, searchParams]);
  const collection = await getCollectionForLayout(id);
  if (!collection) notFound();
  const data = await loadIssuePrint({
    searchParams: rawSearchParams,
    scope: collection.collection.machines.map((machine) => machine.initials),
    list: {
      name: collection.collection.name,
      kind: "Collection",
      path: `/c/${encodeURIComponent(id)}/issues`,
    },
  });
  return <IssuePrintOptions data={data} />;
}
