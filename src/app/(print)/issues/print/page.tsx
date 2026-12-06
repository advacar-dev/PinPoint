import type React from "react";
import type { Metadata } from "next";
import { IssuePrintOptions } from "~/components/issues/print/IssuePrintOptions";
import { loadIssuePrint } from "~/lib/issues/print/load";

export const metadata: Metadata = { title: "Print issues · PinPoint" };

/**
 * Print options for the Issues page (issues-list §9): its own page, without
 * app navigation, offered to everyone (9.1, 9.2).
 */
export default async function IssuesPrintPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const data = await loadIssuePrint({
    searchParams: await searchParams,
    list: { name: "Issues", kind: null, path: "/issues" },
  });
  return <IssuePrintOptions data={data} />;
}
