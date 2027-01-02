#!/usr/bin/env node
/**
 * Seed the stored OPDB copy for local dev and preview branches (PP-wqit.12).
 *
 * In production the daily `/api/cron/refresh-opdb` job fills `opdb_machines`
 * from OPDB's export. Dev and preview never run that cron, so this seeds the
 * table from the committed fixture (`src/lib/opdb/fixtures/opdb-apc.json`),
 * which covers every OPDB ID in the PinballMap catalog fixture. No network.
 *
 * Mirrors `parseOpdbEntry` (src/lib/opdb/parse.ts): machine and alias entries
 * only, people renamed to PinPoint's shape and sorted by OPDB's index, and each
 * guide link taken from the entry or the machine or game above it. The
 * table's CHECK constraints reject any type or display outside the vocabulary.
 * Idempotent upsert keyed on opdb_id.
 *
 * Usage: pnpm run db:_seed-opdb  (also wired into preview seed)
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { assertNotPinPointProduction } from "../scripts/lib/db-target.mjs";
import { createScriptClient } from "../scripts/lib/pg-client.mjs";

const POSTGRES_URL = process.env.POSTGRES_URL;
if (!POSTGRES_URL) {
  console.error("❌ Missing POSTGRES_URL");
  process.exit(1);
}

// Remote-capable (non-production branches), but never production: prod's copy
// comes from the full export, and this fixture would not shrink it (upsert
// only) but would stamp stale values.
assertNotPinPointProduction(POSTGRES_URL, "POSTGRES_URL");

const fixture = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../src/lib/opdb/fixtures/opdb-apc.json"
    ),
    "utf8"
  )
);

// Same vocabularies as src/lib/opdb/types.ts; a value outside them becomes null,
// as the parser does, instead of failing the table's CHECK constraints.
const MACHINE_TYPES = new Set(["em", "ss", "me"]);
const DISPLAY_TYPES = new Set([
  "reels",
  "lights",
  "alphanumeric",
  "cga",
  "dmd",
  "lcd",
]);

const entriesById = new Map(fixture.entries.map((e) => [e.opdbId, e]));

/** The guide link nearest to an entry: its own, its machine's, its game's. */
function guideUrl(opdbId, field) {
  const parts = opdbId.split("-");
  for (let n = parts.length; n > 0; n--) {
    const url = entriesById.get(parts.slice(0, n).join("-"))?.[field];
    if (url) return url;
  }
  return null;
}

const rows = fixture.entries
  .filter((e) => typeof e.opdbId === "string" && e.opdbId.includes("-M"))
  .map((e) => ({
    opdb_id: e.opdbId,
    name: e.name,
    type: MACHINE_TYPES.has(e.type) ? e.type : null,
    display: DISPLAY_TYPES.has(e.display) ? e.display : null,
    player_count:
      Number.isSafeInteger(e.playerCount) && e.playerCount > 0
        ? e.playerCount
        : null,
    people: (e.people ?? [])
      .map((p) => ({
        personId: p.opdbPersonId,
        name: p.name,
        role: p.role,
        index: p.index,
      }))
      .sort((a, b) => a.index - b.index),
    pinball_primer_url: guideUrl(e.opdbId, "pinballPrimerUrl"),
    pinball_cards_url: guideUrl(e.opdbId, "pinballCardsUrl"),
    bobs_guide_url: guideUrl(e.opdbId, "bobsGuideUrl"),
    rulesheet_url: guideUrl(e.opdbId, "pinballRulesUrl"),
  }));

const sql = createScriptClient(POSTGRES_URL);
try {
  console.log(`🌱 Seeding ${rows.length} OPDB rows...`);
  // sql.json() for the jsonb column: an interpolated JSON.stringify(...)::jsonb
  // would store a jsonb string, not an array (see seed-machine-settings.mjs).
  for (const row of rows) {
    await sql`
      INSERT INTO opdb_machines (opdb_id, name, type, display, player_count, people,
                                 pinball_primer_url, pinball_cards_url,
                                 bobs_guide_url, rulesheet_url)
      VALUES (${row.opdb_id}, ${row.name}, ${row.type}, ${row.display},
              ${row.player_count}, ${sql.json(row.people)},
              ${row.pinball_primer_url}, ${row.pinball_cards_url},
              ${row.bobs_guide_url}, ${row.rulesheet_url})
      ON CONFLICT (opdb_id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        display = excluded.display,
        player_count = excluded.player_count,
        people = excluded.people,
        pinball_primer_url = excluded.pinball_primer_url,
        pinball_cards_url = excluded.pinball_cards_url,
        bobs_guide_url = excluded.bobs_guide_url,
        rulesheet_url = excluded.rulesheet_url,
        refreshed_at = now()
    `;
  }
  console.log(`✅ OPDB copy seeded: ${rows.length} machines.`);
} catch (err) {
  console.error("❌ OPDB seed failed:", err.message ?? err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
