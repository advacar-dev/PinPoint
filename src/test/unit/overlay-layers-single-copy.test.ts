import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every overlay must share one copy of Radix's layer and focus modules. Each
 * copy keeps its own list of what is open, so with two, overlays from
 * different copies cannot tell which is on top: a closing phone sheet (vaul)
 * took the Escape meant for the picker opened above it.
 */
const SHARED_STATE_PACKAGES = [
  "@radix-ui/react-dialog",
  "@radix-ui/react-dismissable-layer",
  "@radix-ui/react-focus-scope",
];

const lockfile = readFileSync(
  path.resolve(__dirname, "../../../pnpm-lock.yaml"),
  "utf8"
);

describe("overlay layers", () => {
  it.each(SHARED_STATE_PACKAGES)("installs one copy of %s", (name) => {
    const versions = new Set(
      [...lockfile.matchAll(new RegExp(`'${name}@(\\d[^'(]*)`, "g"))].map(
        (match) => match[1]
      )
    );
    expect(
      [...versions],
      `Two copies of ${name}. In pnpm-workspace.yaml, set the vaul and cmdk overrides of @radix-ui/react-dialog to the version radix-ui depends on (see radix-ui's entry in pnpm-lock.yaml), then run pnpm install.`
    ).toHaveLength(1);
  });
});
