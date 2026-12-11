import "server-only";

import { cache } from "react";
import {
  getMachineTimeline,
  type MachineTimelineRow,
} from "~/lib/timeline/machine-events";
import { DEFAULT_TIMELINE_TAGS } from "~/lib/timeline/machine-tags";
import { db } from "~/server/db";

/** How many events a machine's "Recent activity" section shows. */
const RECENT_LIMIT = 5;

/**
 * The last {@link RECENT_LIMIT} timeline events of a machine, for its "Recent
 * activity" section. Request-deduped on the machine id so a page can start the
 * read with its other reads and the section, which renders after the page
 * returns, finds it already settled instead of starting a read of its own.
 */
export const getRecentMachineActivity = cache(
  (machineId: string): Promise<MachineTimelineRow[]> =>
    getMachineTimeline(db, {
      machineId,
      // Match the timeline's default view — settings-change events are off by
      // default and must not leak into the Info-tab recent activity (PP-43q3).
      tags: [...DEFAULT_TIMELINE_TAGS],
      limit: RECENT_LIMIT,
    })
);
