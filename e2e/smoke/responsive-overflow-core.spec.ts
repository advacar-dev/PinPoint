/**
 * Responsive overflow regression tests — core authenticated pages, header
 * controls, admin `/m` header actions, and public pages.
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
import {
  closePageActions,
  openPageActions,
  pageActionButton,
  pageActionsEntry,
  pageActionsTrigger,
} from "../support/page-actions.js";
import { STORAGE_STATE } from "../support/auth-state.js";

const coreAuthenticatedRoutes = [
  "/dashboard",
  "/m",
  // Desktop-only page that scrolls inside its own container; the document
  // itself must not overflow (CORE-RESP-004, lineup spec 2.6).
  "/m/pinball-map",
  // Print apron cards (apron-cards spec §12).
  "/m/apron-cards",
  // Print settings sheets (settings-sheets spec §2).
  "/m/settings-sheets",
  "/settings",
];

const publicRoutes = [
  "/report",
  `/m/${seededMachines.attackFromMars.initials}/hub?source=apron`,
  `/m/${seededMachines.medievalMadness.initials}/hub`,
  "/help",
  "/about",
  "/whats-new",
];

test.describe("Responsive: no horizontal overflow (core & public)", () => {
  test.describe.configure({ mode: "parallel" });

  test.describe("authenticated pages", () => {
    test.use({ storageState: STORAGE_STATE.member });

    for (const route of coreAuthenticatedRoutes) {
      test(`${route}`, async ({ page }) => {
        await page.goto(route);
        await page.waitForLoadState("load");
        await assertNoHorizontalOverflow(page);
        await assertNoA11yViolations(page);
      });
    }

    test("desktop quick search stays clear of header controls", async ({
      page,
    }) => {
      await page.goto("/dashboard");
      await page.getByTestId("user-menu-name").evaluate((name) => {
        name.textContent = "Longfirstnameexample";
      });

      for (const width of [768, 1008, 1024, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const [nav, search, report] = await Promise.all([
          page.getByRole("navigation", { name: "main" }).boundingBox(),
          page.getByTestId("quick-search-desktop").boundingBox(),
          page.getByTestId("nav-report-issue").boundingBox(),
        ]);
        if (!nav || !search || !report) {
          throw new Error(`Header controls missing at ${String(width)}px`);
        }

        expect(nav.x + nav.width).toBeLessThanOrEqual(search.x + 1);
        expect(search.x + search.width).toBeLessThanOrEqual(report.x + 1);
        await assertNoHorizontalOverflow(page);
      }
    });
  });

  // An admin has every `/m` page action: Pinball Map, Add Machine, and ⋯
  // holding Export and the Print entries (machine-views §6.6). Down to the
  // 320px floor, whatever the title row shows stays inside the viewport, and
  // what it cannot show is in ⋯: Pinball Map folds first, Add Machine last
  // (list-views §3.9, §7.2; machine-views §6.8).
  test.describe("machines list header as admin", () => {
    test.use({ storageState: STORAGE_STATE.admin });

    for (const width of [320, 430]) {
      test(`/m header actions fit at ${String(width)}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/m");

        // ⋯ never folds, and every action still on the row fits.
        await expect(pageActionsTrigger(page)).toBeInViewport({ ratio: 1 });
        const folded: string[] = [];
        for (const name of ["Pinball Map", "Add Machine"]) {
          const button = pageActionButton(page, name);
          if (await button.isVisible()) {
            await expect(button).toBeInViewport({ ratio: 1 });
          } else {
            folded.push(name);
          }
        }
        if (folded.includes("Add Machine")) {
          expect(folded, "Pinball Map folds before Add Machine").toContain(
            "Pinball Map"
          );
        }
        await assertNoHorizontalOverflow(page);

        // ⋯ holds the folded actions, Export, and the Print entries.
        const actions = await openPageActions(page);
        for (const name of [
          ...folded,
          "Export to CSV",
          "Print settings sheets",
          // Its name gains the queue count when the admin has cards queued.
          /^Print apron cards(,|$)/,
        ]) {
          await expect(pageActionsEntry(actions, name)).toBeVisible();
        }
        for (const name of ["Pinball Map", "Add Machine"]) {
          if (folded.includes(name)) continue;
          await expect(pageActionsEntry(actions, name)).toHaveCount(0);
        }
        await closePageActions(page, actions);
      });
    }
  });

  test.describe("public pages", () => {
    for (const route of publicRoutes) {
      test(`${route}`, async ({ page }) => {
        await page.goto(route);
        await page.waitForLoadState("load");
        await assertNoHorizontalOverflow(page);
        await assertNoA11yViolations(page);
      });
    }
  });
});
