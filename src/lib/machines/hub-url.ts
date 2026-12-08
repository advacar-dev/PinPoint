/**
 * Where a scan came from (machine-scan-hub): the apron card marks its scans;
 * a coin door sticker carries none (coin-door-stickers §2.3).
 */
export type MachineHubSource = "apron" | null;

/** Absolute target for the machine QR code. */
export function buildMachineHubUrl(
  siteUrl: string,
  machineInitials: string,
  source: MachineHubSource = "apron"
): string {
  const url = new URL(`/m/${encodeURIComponent(machineInitials)}/hub`, siteUrl);
  if (source !== null) url.searchParams.set("source", source);
  return url.toString();
}
