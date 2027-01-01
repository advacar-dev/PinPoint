---
name: pinpoint-figma
description: >-
  PinPoint mockups in Figma, built from page baselines and the component
  library. Use when making a mockup in Figma, or when bringing the Figma
  baselines and library up to date with merged UI changes.
---

# PinPoint Figma Mockups

How to build a PinPoint mockup when Figma is the chosen tool. Two things in the [PinPoint Design System](https://www.figma.com/design/99NqnNNckPkAWHLIA9WuXP) file keep a mockup **authentic**, meaning it looks like the running app everywhere the proposal doesn't change it:

- **Library parts:** the app's tokens, text styles, icons, and components, one Figma component per app component. Each description names its source file.
- **Baselines:** whole pages as the app renders them today, named `Baseline / <Page> / <width>`, at the three review viewports (1440, 430, 320).

| What you need             | Value                                                                                                                                 |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------ |
| Library `fileKey`         | `99NqnNNckPkAWHLIA9WuXP`                                                                                                              |
| Library `libraryKey`      | `lk-067ab942faabe97719e054e6f421180bf034d129780f0deb6cba97beafb21ebb95a65ae7e124dfb8af6b1b1a129c91932e29817e5da32912c8b589e1e78780e1` |
| Mockup files' `projectId` | `89119918` ("Team project")                                                                                                           |

`get_libraries` leaves the PinPoint library out for a new file. Pass the `libraryKey` above to `search_design_system` as `includeLibraryKeys`; imports by key work without adding the library to the file.

Load Figma's own `figma-use` and `figma-generate-design` skills (served by the Figma MCP server) before calling `use_figma`, and `figma-generate-library` before editing the library.

## Build a mockup

### 1. Open the feature's file

Each feature has one Figma file, which holds every round of its design. Look for its link in the GitHub Issue and the feature spec's "Related records" first. If there is none, create a design file named `PinPoint — <Feature>` in the project above.

Anyone with the link can view these files, so fill them with seed data: seeded machines and names, never production data or email addresses.

### 2. Place the baselines

For each page the feature touches, search the library for `Baseline <Page>` and place all three widths. Detach each instance **once**: that makes the page's layout editable while the parts inside stay linked to the library.

```js
const component = await figma.importComponentByKeyAsync(componentKey);
const frame = component.createInstance().detachInstance();
frame.name = "Machine Detail / 430 / Proposed";
```

Keep an untouched instance beside each proposed frame as "Current". For a page with no baseline, start from the closest page archetype and rebuild the rest from library parts, checking it against the running app before you propose anything on it.

### 3. Design the change

Build from library parts: search for each one, import it, and set its component properties. Color comes from library variables, and text from library text styles. If the feature needs a part that the library lacks, build it once as a component in the mockup file, out of library variables and styles, and name it in your summary to Tim as new.

`pinpoint-design-bible` decides how the design should look, and its §23 how to present it: the whole page, with what's changing labeled.

### 4. Check it

Run this audit on the mockup's page. It finds hand-drawn copies, which are the usual way a mockup stops being authentic.

```js
const RESTYLED = ["fills", "strokes", "textStyleId", "fontName", "fontSize"];
const bound = (n, key) =>
  !Array.isArray(n[key]) ||
  n[key].every(
    (p) => p.visible === false || p.type !== "SOLID" || p.boundVariables?.color
  );
const report = [];
for (const frame of figma.currentPage.children.filter(
  (n) => n.type === "FRAME"
)) {
  // Ids starting with "I" are layers inside a library part. Those count only
  // where the mockup restyled them.
  const own = frame.findAll((n) => !n.id.startsWith("I"));
  const instances = own.filter((n) => n.type === "INSTANCE");
  const mains = await Promise.all(
    instances.map((n) => n.getMainComponentAsync())
  );
  const restyled = await Promise.all(
    instances
      .flatMap((n) => n.overrides)
      .filter((o) => o.overriddenFields.some((f) => RESTYLED.includes(f)))
      .map((o) => figma.getNodeByIdAsync(o.id))
  );
  const layers = [
    ...new Map(
      [...own, ...restyled.filter(Boolean)].map((n) => [n.id, n])
    ).values(),
  ];
  const edge = frame.absoluteBoundingBox;
  report.push({
    frame: frame.name,
    rawColor: layers
      .filter((n) => !bound(n, "fills") || !bound(n, "strokes"))
      .map((n) => [n.id, n.name]),
    unstyledText: layers
      .filter((n) => n.type === "TEXT" && !n.textStyleId)
      .map((n) => [n.id, n.characters.slice(0, 30)]),
    newParts: instances
      .filter((_, i) => !mains[i]?.remote)
      .map((n) => [n.id, n.name]),
    pastEdge: own
      .filter((n) => n.visible && n.absoluteBoundingBox)
      .filter(
        (n) =>
          n.absoluteBoundingBox.x + n.absoluteBoundingBox.width >
          edge.x + edge.width + 1
      )
      .map((n) => [n.id, n.name]),
  });
}
return report;
```

Then open the same page in the app (`pnpm run dev:lite`) at each width and compare it with a screenshot of the mockup. The mockup is ready when:

- `rawColor`, `unstyledText`, and `pastEdge` are empty, and every entry in `newParts` is a part you meant to add.
- Every difference from the running app is part of the proposal. Where the app has moved on since the baseline was made, fix the library (below), not only the mockup.

### 5. Show Tim

Send screenshots of the changed pages at all three widths, with the file's link. Once he approves the design, put the link in the GitHub Issue, and in the feature spec's "Related records" if the feature has a spec.

An approved mockup settles the layout before implementation. The built UI still goes through the Early UI review gate (AGENTS.md §5).

## After a UI change merges

How to bring Figma up to date with `main`, so the next Figma mockup starts from the real app. Needed when a merged PR changed how a baselined page or a library part looks.

1. **List what changed.** From the merged diff, list the library parts whose source files changed and the baselined pages that render them. A change to a token, a font, or a shared component can reach every baseline.
2. **Measure the app.** Put the worktree on current `main` with `git fetch origin && git switch --detach origin/main`, and switch back to the PR's branch before reaping, because the reaper checks that the branch is at its merged head. Then run `pnpm run dev:lite` and open each listed page, signed in as the seeded admin, at 1440, 430, and 320. Read text positions and box sizes from the DOM; a screenshot hides errors of a few pixels.
3. **Edit the library in place.** Fix the part first, then the baselines. Other files link to a component by its key, so change the existing component. Deleting and recreating one breaks every mockup that uses it. If the change adds a reusable component, add it to the library too, including one that was built in the mockup file.
4. **Compare.** Every text layer and box on the listed baselines is within 3px of the app, apart from the known differences below.
5. **Date it.** Set "as of `<date>` (main `<sha>`)" in the description of each baseline you checked, including those that needed no edit.
6. **Publish.** Edits reach other files only after publishing, and only the Figma app can do it: open the library file, then Assets → Libraries (book icon) → This file → Publish. Check that the list holds your changes and no removals.

Done means that each listed baseline carries the new date and Figma reports the library as published. If you can't reach a browser signed in to Figma, tell Tim the edits are waiting for him to publish. If you have no Figma tools at all, give him the list from step 1. Either report finishes this section, so go on to cleanup.

Known differences, left alone because Figma can't wrap text the way the browser does: in dashboard issue cards the app wraps a long title back under the issue ID, and at 320 some chips and links wrap to another line. Relative times differ with the data.

## Figma behavior to know

- **Tinted fills:** use the `PinPoint Tints` variables. Opacity set on a variable-bound fill is lost inside instances.
- **Borders:** a card's border counts toward its layout size. Set its padding to the CSS padding alone.
- **Headings:** a new heading size needs its own text style, with letter spacing worked out from `--tracking-tight` in `globals.css`.
- **Layers inside an instance:** `resize()` has no effect; set `layoutSizingHorizontal = "FILL"`. Cards, dialogs, and sheets have a `Content` slot that accepts `appendChild`.
- **Hidden layers:** set `figma.skipInvisibleInstanceChildren = false` before searching for a part that a property hides.
- **Icon properties:** setting an icon property to the value it already has resets the icon's color, so skip it.
