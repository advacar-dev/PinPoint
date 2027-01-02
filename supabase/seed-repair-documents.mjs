#!/usr/bin/env node
/**
 * Seed the stored list of repair documents for local dev and E2E databases.
 *
 * In production the daily `/api/cron/refresh-repair-documents` job fills
 * `repair_documents` from Kineticist. Nothing else runs that job, so this
 * writes a few documents as Kineticist listed them in January 2027: a short
 * list (Godzilla), one long enough for "Show all" (Eight Ball Deluxe), and one
 * with a parts list (Medieval Madness). Every other machine has none, so the
 * hidden state (spec repair-documents 3.5) is covered too. No network, and
 * opening a document here always shows the error, since there is no key.
 *
 * Replaces the table's contents, as the refresh does.
 *
 * Usage: pnpm run db:_seed-repair-documents
 */

import { assertNotPinPointProduction } from "../scripts/lib/db-target.mjs";
import { createScriptClient } from "../scripts/lib/pg-client.mjs";

const POSTGRES_URL = process.env.POSTGRES_URL;
if (!POSTGRES_URL) {
  console.error("❌ Missing POSTGRES_URL");
  process.exit(1);
}

// Never production: prod's list is Kineticist's, and this would replace it.
assertNotPinPointProduction(POSTGRES_URL, "POSTGRES_URL");

/** OPDB id → [kind, format, size in bytes, name]. */
const DOCUMENTS = {
  // Godzilla (Premium)
  "GweeP-Ml9pZ-ARZoY": [
    [
      "manual",
      "pdf",
      10782695,
      "Godzilla LE / Premium Service and Operation Manual",
    ],
    ["manual", "pdf", 1057462, "Pinball Rules"],
  ],
  // Eight Ball Deluxe
  "G5KXk-MLB9V": [
    ["manual", "pdf", 387603, "Audit and Adjustment Settings List"],
    [
      "manual",
      "pdf",
      4333232,
      "Installation and Operation Manual with Schematics",
    ],
    ["manual", "pdf", 2036361, "Service Manual (German, Wulff)"],
    ["schematic", "pdf", 5295133, "MPU Schematic (6801 New Tech)"],
    ["schematic", "pdf", 4648912, "Interface Board Schematic"],
    ["schematic", "pdf", 4130969, "Power Supply Module Schematic"],
    [
      "schematic",
      "pdf",
      3718533,
      "Auxiliary Display (A2) Vacuum Fluorescent Schematic",
    ],
    ["schematic", "pdf", 477310, "Switch, Solenoid and Lamp Matrix Worksheets"],
    [
      "instruction_card",
      "pdf",
      36300,
      "Instruction and Score Cards (3-Ball, Replay)",
    ],
  ],
  // Medieval Madness
  "G5pe4-MePZv": [
    ["manual", "pdf", 8096270, "Operations Manual with Schematics (July 1997)"],
    ["schematic", "pdf", 18750317, "WPC-95 Schematic Manual"],
    ["parts_list", "txt", 213150, "Backbox Parts List"],
  ],
};

const rows = Object.entries(DOCUMENTS).flatMap(([opdbId, documents]) =>
  documents.map(([kind, format, sizeBytes, name], i) => ({
    opdb_id: opdbId,
    file_id: `fil_sample-${opdbId}-${i + 1}`,
    name,
    kind,
    format,
    size_bytes: sizeBytes,
    refreshed_at: new Date(),
  }))
);

const sql = createScriptClient(POSTGRES_URL);
try {
  console.log(`🌱 Seeding ${rows.length} sample repair documents...`);
  await sql.begin(async (tx) => {
    await tx`DELETE FROM repair_documents`;
    await tx`INSERT INTO repair_documents ${tx(rows)}`;
  });
  console.log(`✅ Repair documents seeded: ${rows.length}.`);
} catch (err) {
  console.error("❌ Repair documents seed failed:", err.message ?? err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
