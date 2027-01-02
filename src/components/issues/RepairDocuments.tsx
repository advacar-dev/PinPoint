"use client";

import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import {
  repairDocumentDetail,
  type RepairDocument,
} from "~/lib/repair-documents/types";

/** How many documents show before "Show all" (spec repair-documents 3.4). */
const COLLAPSED_COUNT = 4;

interface RepairDocumentsProps {
  /** The machine's documents in display order. */
  documents: RepairDocument[];
  machineInitials: string;
}

/**
 * Manuals, schematics, parts lists, and instruction cards for the machine's
 * model (spec repair-documents §3). Not rendered when there are none (3.5).
 */
export function RepairDocuments({
  documents,
  machineInitials,
}: RepairDocumentsProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const firstRevealed = useRef<HTMLAnchorElement>(null);

  // "Show all" leaves the page when pressed, so keyboard focus moves to the
  // first document it revealed instead of being lost.
  useEffect(() => {
    if (expanded) firstRevealed.current?.focus({ preventScroll: true });
  }, [expanded]);

  if (documents.length === 0) return null;
  const shown = expanded ? documents : documents.slice(0, COLLAPSED_COUNT);

  return (
    <section
      aria-labelledby="repair-documents-heading"
      className="space-y-3 pt-2"
      data-testid="repair-documents"
    >
      <h2
        id="repair-documents-heading"
        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
      >
        Repair documents
      </h2>
      <div className="divide-y divide-outline-variant/40 overflow-hidden rounded-lg border border-outline-variant bg-card">
        <ul className="divide-y divide-outline-variant/40">
          {shown.map((document, index) => (
            <li key={document.fileId}>
              {/* A plain link, not next/link: prefetching would open every
                  document, and each one counts against a daily limit. */}
              <a
                ref={index === COLLAPSED_COUNT ? firstRevealed : undefined}
                href={`/m/${machineInitials}/documents/${encodeURIComponent(document.fileId)}`}
                target="_blank"
                rel="noopener nofollow"
                className="flex min-h-11 items-center gap-3 px-3 py-2.5 transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-sm font-medium break-words text-foreground">
                    {document.name}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {repairDocumentDetail(document)}
                  </span>
                </span>
                <Download
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </li>
          ))}
        </ul>
        {shown.length < documents.length ? (
          <button
            type="button"
            onClick={() => {
              setExpanded(true);
            }}
            className="flex min-h-11 w-full items-center justify-center text-sm font-medium text-primary transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            Show all {documents.length}
          </button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Data provided by{" "}
        <a
          href="https://www.kineticist.com"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-primary transition-colors duration-150 hover:text-primary/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:-my-4 max-md:min-h-11"
        >
          Kineticist
          <ExternalLink className="size-3" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </p>
    </section>
  );
}
