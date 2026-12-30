"use client";

import type React from "react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileImage, FileText } from "lucide-react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { ApronCardFace } from "./ApronCardFace";
import { ApronCardSheet } from "./ApronCardSheet";
import { exportApronCardPdf, exportApronCardPng } from "./export-card";
import {
  SavedCardDialog,
  type SavedCardChoice,
  type SavedCardFace,
} from "./SavedCardDialog";

type Format = "pdf" | "png";

interface ApronCardExportDialogProps extends SavedCardChoice {
  machineInitials: string;
}

function fileSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "") || "card"
  );
}

/**
 * Export (spec §9): downloads the chosen saved card. PDF and PNG render an
 * off-screen copy at print size and rasterize it (§9.2).
 */
export function ApronCardExportDialog({
  machineInitials,
  ...choice
}: ApronCardExportDialogProps): React.JSX.Element {
  const [pending, setPending] = useState<{
    format: Format;
    card: SavedCardFace;
  } | null>(null);
  const nodeRef = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false);

  const handleReady = (): void => {
    const node = nodeRef.current;
    if (!pending || !node || startedRef.current) return;
    const { format, card } = pending;
    const filename = `${machineInitials}-${fileSlug(card.name)}-apron-card`;
    startedRef.current = true;
    // Let the fitted title paint before capturing.
    requestAnimationFrame(() => {
      const run =
        format === "pdf"
          ? exportApronCardPdf(node, card.size, `${filename}.pdf`)
          : exportApronCardPng(node, `${filename}.png`);
      run
        .catch((error: unknown) => {
          console.error("Apron card export failed", error);
          toast.error("Export failed. Please try again.");
        })
        .finally(() => {
          startedRef.current = false;
          setPending(null);
        });
    });
  };

  return (
    <>
      <SavedCardDialog
        {...choice}
        trigger={{ icon: Download, label: pending ? "Exporting…" : "Export" }}
        title="Export apron card"
        overrideLabel="Export with text cut off"
      >
        {(chosen, blocked) => (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={blocked || pending !== null}
              onClick={() => {
                setPending({ format: "pdf", card: chosen });
              }}
            >
              <FileText aria-hidden="true" />
              Download PDF
            </Button>
            <Button
              variant="outline"
              disabled={blocked || pending !== null}
              onClick={() => {
                setPending({ format: "png", card: chosen });
              }}
            >
              <FileImage aria-hidden="true" />
              Download PNG
            </Button>
          </div>
        )}
      </SavedCardDialog>
      {pending
        ? createPortal(
            <div
              aria-hidden="true"
              className="pointer-events-none fixed top-0 -left-[10000px]"
            >
              <div ref={nodeRef} className="inline-block">
                {pending.format === "pdf" ? (
                  <ApronCardSheet
                    content={pending.card.content}
                    size={pending.card.size}
                    template={pending.card.template}
                    scanUrl={choice.scanUrl}
                    onReady={handleReady}
                  />
                ) : (
                  <ApronCardFace
                    content={pending.card.content}
                    size={pending.card.size}
                    template={pending.card.template}
                    scanUrl={choice.scanUrl}
                    onReady={handleReady}
                  />
                )}
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
