/**
 * Responsive overflow regression tests — collections, tags, and issue list views.
 *
 * Split out of `responsive-overflow.spec.ts` into 3 balanced spec files
 * (machines, collections, core) so parallel workers and sharded runs never
 * bottleneck on one large file.
 */

import { expect, test } from "../support/fixtures.js";
import {
  assertNoHorizontalOverflow,
  assertNoA11yViolations,
} from "../support/actions.js";
import { seededMachines } from "../support/constants.js";
import { STORAGE_STATE } from "../support/auth-state.js";

const machineInitials = seededMachines.addamsFamily.initials;

// Filter-heavy query for the Issues List View. Overflow bugs live in the
// loaded, many-filters state — not the empty default — so exercise a route
// variant where every filter button shows a selection.
const filterHeavyQuery =
  `?status=new,in_progress,need_parts,need_help,fixed,wont_fix,wai,no_repro` +
  `&severity=cosmetic,minor,major,unplayable` +
  `&priority=low,medium,high` +
  `&frequency=intermittent,frequent,constant` +
  `&machine=${machineInitials}`;

const listAndTagRoutes = [
  "/issues",
  `/issues${filterHeavyQuery}`,
  // Hand-applied tags (spec collections-and-tags §11), from seed-tags.mjs.
  "/c/tags",
  "/c/tags/location",
  "/c/tags/location/front-room",
  // Settings tags (machine-settings §3.6–§3.7), from seed-machine-settings.mjs.
  "/c/settings-tags",
  "/c/settings-tags/bat-city-2025",
];

test.describe("Responsive: no horizontal overflow (collections & lists)", () => {
  test.describe.configure({ mode: "parallel" });
  test.use({ storageState: STORAGE_STATE.member });

  for (const route of listAndTagRoutes) {
    test(`${route}`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("load");
      await assertNoHorizontalOverflow(page);
      await assertNoA11yViolations(page);
    });
  }

  // Machine group pages (Collections and Tags) share one header and tab
  // strip (collections-and-tags 4.1). A seeded tag is the stable vehicle:
  // its slug is fixed, and front-room holds TAF, the filter-heavy machine.
  test.describe("collection pages", () => {
    const collectionBase = "/c/tags/location/front-room";

    for (const suffix of ["/issues", "/timeline"]) {
      test(`${collectionBase}${suffix}`, async ({ page }) => {
        await page.goto(`${collectionBase}${suffix}`);
        await page.waitForLoadState("load");
        await assertNoHorizontalOverflow(page);
        await assertNoA11yViolations(page);
      });
    }

    test(`${collectionBase}/issues (filters active)`, async ({ page }) => {
      await page.goto(`${collectionBase}/issues${filterHeavyQuery}`);
      await page.waitForLoadState("load");
      await assertNoHorizontalOverflow(page);
      await assertNoA11yViolations(page);
    });

    test("collection tabs remain directly reachable at desktop width", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.goto(collectionBase);

      await expect(page.getByTestId("collection-tab-more")).toHaveCount(0);
      for (const tab of ["overview", "issues", "timeline"]) {
        await expect(page.getByTestId(`collection-tab-${tab}`)).toBeVisible();
      }
    });

    test("collection tabs reach Timeline with a mouse at 390px", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(collectionBase);

      const overflowTrigger = page.getByTestId("collection-tab-more");
      let timeline = page.getByTestId("collection-tab-timeline");
      if ((await overflowTrigger.count()) > 0) {
        await overflowTrigger.click();
        timeline = page.getByTestId("collection-tab-overflow-timeline");
      }
      await timeline.click();

      await expect(page).toHaveURL(new RegExp(`${collectionBase}/timeline$`));
      await expect(page.getByTestId("collection-tab-timeline")).toHaveAttribute(
        "aria-current",
        "page"
      );
      await assertNoHorizontalOverflow(page, {
        scopeTestIds: ["collection-tab-strip"],
      });
    });

    test("collection tabs remain reachable at 320px with 200% root text", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(collectionBase);
      await page.addStyleTag({
        content: "html { font-size: 200% !important; }",
      });
      await expect
        .poll(() =>
          page.evaluate(() =>
            Number.parseFloat(
              getComputedStyle(document.documentElement).fontSize
            )
          )
        )
        .toBeGreaterThan(16);

      const trigger = page.getByTestId("collection-tab-more");
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        /current section: Overview/
      );
      await trigger.click();
      const currentLink = page.getByTestId("collection-tab-overflow-overview");
      await expect(currentLink).toHaveAttribute("aria-current", "page");
      await expect(currentLink).toHaveAttribute("href", collectionBase);
      await expect(trigger).toBeInViewport();
      await expect(currentLink).toBeInViewport();
      await assertNoHorizontalOverflow(page, {
        scopeTestIds: [
          "collection-tab-strip",
          "collection-tab-overflow-overview",
        ],
      });
    });
  });
});
