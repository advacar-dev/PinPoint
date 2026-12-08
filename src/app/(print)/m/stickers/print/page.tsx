import type React from "react";
import type { Metadata } from "next";
import { StickerPrintOptions } from "~/components/machines/stickers/StickerPrintOptions";
import { loadStickerPrint } from "~/lib/machines/stickers/load";

export const metadata: Metadata = { title: "Print stickers · PinPoint" };

/**
 * Print stickers (coin-door-stickers §4): coin door QR stickers for the
 * machines the Machines list's filters pick and any added by hand. Its own
 * page, without app navigation, open to everyone signed in or not (4.1,
 * 4.2).
 */
export default async function StickersPrintPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const data = await loadStickerPrint(await searchParams);
  return <StickerPrintOptions data={data} />;
}
