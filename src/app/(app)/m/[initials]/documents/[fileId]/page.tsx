import type React from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { FileX2 } from "lucide-react";
import { PageContainer } from "~/components/layout/PageContainer";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty-state";
import { openDocument } from "./_data";

export const metadata: Metadata = {
  title: "Document unavailable",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ initials: string; fileId: string }>;
}

/**
 * Opens one repair document (spec repair-documents §4): forwards to a
 * short-lived link to Kineticist's file, or says why it can't.
 *
 * PinPoint asks Kineticist for the link here, with its own key, because the
 * key must never reach a browser (4.3). Every viewer may open one (5.1).
 */
export default async function RepairDocumentPage({
  params,
}: PageProps): Promise<React.JSX.Element> {
  const [{ initials, fileId }, requestHeaders] = await Promise.all([
    params,
    headers(),
  ]);

  // Browsers mark a followed link as a navigation. Scripts and crawlers that
  // fetch every link they find don't, and each open spends one of the 1,000
  // requests a day that all viewers share.
  if (requestHeaders.get("sec-fetch-mode") !== "navigate") notFound();

  const link = await openDocument(initials, fileId, requestHeaders);
  if (link.ok) redirect(link.url);

  return (
    <PageContainer size="narrow">
      <h1 className="sr-only">Document unavailable</h1>
      <EmptyState
        icon={FileX2}
        {...(link.reason === "limit"
          ? {
              title: "Document limit reached",
              description:
                "Too many documents have been opened recently. Try again later.",
            }
          : {
              title: "Document unavailable",
              description:
                "Kineticist did not provide this document. Try again later.",
            })}
        action={
          <Button variant="outline" asChild>
            <Link href={`/m/${encodeURIComponent(initials)}`}>
              View machine
            </Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
