"use client";

import type * as React from "react";
import { Lightbulb, TriangleAlert, Trophy } from "lucide-react";
import {
  STICKER_QR_LOGO_MODULES,
  STICKER_QR_QUIET_ZONE,
  stickerQr,
  type StickerQr,
} from "~/lib/machines/stickers/qr";
import type { Sticker, StickerMachine } from "~/lib/machines/stickers/run";
import { cn } from "~/lib/utils";

/**
 * Codes already drawn, by address. A machine's sticker shows in the preview
 * and the printed copy, and again as each of its spares.
 */
const QR_CACHE = new Map<string, StickerQr>();

function cachedQr(siteUrl: string, initials: string): StickerQr {
  const key = `${siteUrl} ${initials}`;
  const cached = QR_CACHE.get(key);
  if (cached) return cached;
  const qr = stickerQr(siteUrl, initials);
  QR_CACHE.set(key, qr);
  return qr;
}

/**
 * The QR code on its white square, with the white knockout the APC logo
 * sits on (coin-door-stickers §2.2).
 */
function StickerCode({
  siteUrl,
  initials,
}: {
  siteUrl: string;
  initials: string;
}): React.JSX.Element {
  const qr = cachedQr(siteUrl, initials);
  const zone = STICKER_QR_QUIET_ZONE;
  const side = qr.size + zone * 2;
  const knockout = STICKER_QR_LOGO_MODULES;
  const knockoutAt = zone + (qr.size - knockout) / 2;
  return (
    <div className="sticker__qr">
      <svg
        viewBox={`0 0 ${side} ${side}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={`QR code for ${qr.url}`}
      >
        <path
          d={qr.path}
          fill="#0f0f11"
          transform={`translate(${zone} ${zone})`}
        />
        <rect
          x={knockoutAt}
          y={knockoutAt}
          width={knockout}
          height={knockout}
          fill="#ffffff"
        />
      </svg>
      <img src="/apc-logo.png" alt="" className="sticker__logo" />
    </div>
  );
}

const ROWS = [
  { icon: Trophy, label: "Post top scores" },
  { icon: TriangleAlert, label: "Report a problem" },
  { icon: Lightbulb, label: "Get tips & strategies" },
] as const;

/** One machine's sticker (coin-door-stickers §2). */
export function StickerFace({
  machine,
  siteUrl,
  showOwner,
}: {
  machine: StickerMachine;
  siteUrl: string;
  showOwner: boolean;
}): React.JSX.Element {
  const owner = showOwner ? machine.ownerName : null;
  return (
    <div className="sticker">
      <div className="sticker__face">
        <StickerCode siteUrl={siteUrl} initials={machine.initials} />
        <div className="sticker__info">
          <div className="sticker__brand">
            <img src="/logo-pinpoint.svg" alt="" />
            <span>PinPoint</span>
          </div>
          {/* Every sticker names all three, whatever the machine offers
              today (§2.5). */}
          <div className="sticker__rows">
            {ROWS.map(({ icon: Icon, label }) => (
              <div key={label} className="sticker__row">
                <Icon
                  className="sticker__icon"
                  strokeWidth={2.2}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </div>
            ))}
          </div>
          <div className="sticker__meta">
            <div className="sticker__name">{machine.name}</div>
            {owner === null ? null : (
              <div className="sticker__owner">On loan from {owner}</div>
            )}
          </div>
        </div>
        <span className="sticker__outline" aria-hidden="true" />
      </div>
      <span className="sticker__trim" aria-hidden="true" />
    </div>
  );
}

export interface StickerSheetProps {
  stickers: readonly Sticker[];
  /** From 1. */
  sheetNumber: number;
  sheetCount: number;
  siteUrl: string;
  showOwner: boolean;
  /** The printed copy, a page to itself; else the preview's. */
  flow?: boolean;
}

/**
 * One Letter sheet (coin-door-stickers §3): up to ten stickers, two across
 * and five down, then its caption and the 2 in calibration bar (§3.4).
 */
export function StickerSheet({
  stickers,
  sheetNumber,
  sheetCount,
  siteUrl,
  showOwner,
  flow = false,
}: StickerSheetProps): React.JSX.Element {
  return (
    <div className={cn("sticker-sheet", flow && "sticker-sheet--flow")}>
      <div className="sticker-sheet__block">
        {stickers.map((sticker, index) => (
          <StickerFace
            key={`${sticker.machine.initials}-${index}`}
            machine={sticker.machine}
            siteUrl={siteUrl}
            showOwner={showOwner}
          />
        ))}
      </div>
      <p className="sticker-sheet__caption">
        Coin door stickers · Sheet {sheetNumber} of {sheetCount} · Print at 100%
      </p>
      <div className="sticker-sheet__scale" aria-hidden="true">
        <span className="sticker-sheet__bar">
          <span className="sticker-sheet__tick sticker-sheet__tick--start" />
          <span className="sticker-sheet__tick sticker-sheet__tick--mid" />
          <span className="sticker-sheet__tick sticker-sheet__tick--end" />
        </span>
        <span>2 in</span>
      </div>
    </div>
  );
}
