/**
 * Responsive overflow regression tests — machine detail & issue pages.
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
import { seededMachines, seededIssue } from "../support/constants.js";
import { STORAGE_STATE } from "../support/auth-state.js";

const machineInitials = seededMachines.addamsFamily.initials;
const issueNum = seededIssue("TAF").num;
// TAF is admin-owned; Eight Ball Deluxe is member-owned so `/edit` renders
// the actual edit page rather than a permission-denied redirect.
const ownedMachineInitials = seededMachines.eightBallDeluxe.initials;

const machineRoutes = [
  `/m/${machineInitials}`,
  `/m/${machineInitials}/settings`,
  `/m/${machineInitials}/maintenance`,
  `/m/${machineInitials}/timeline`,
  // Medieval Madness carries seeded artwork: its Info tab's full-bleed hero
  // and the artwork square on other tabs (PP-o355.43).
  `/m/${seededMachines.medievalMadness.initials}`,
  `/m/${seededMachines.medievalMadness.initials}/settings`,
  `/m/${ownedMachineInitials}/edit`,
  `/m/${ownedMachineInitials}/apron`,
  `/m/${machineInitials}/i/${issueNum}`,
];

test.describe("Responsive: no horizontal overflow (machines)", () => {
  test.describe.configure({ mode: "parallel" });
  test.use({ storageState: STORAGE_STATE.member });

  for (const route of machineRoutes) {
    test(`${route}`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("load");
      await assertNoHorizontalOverflow(page);
      await assertNoA11yViolations(page);
    });
  }

  test("machine tabs remain mouse-reachable at desktop width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`/m/${ownedMachineInitials}`);

    await expect(page.getByTestId("machine-tab-more")).toHaveCount(0);
    for (const tab of [
      "info",
      "settings",
      "maintenance",
      "apron",
      "timeline",
      "edit",
    ]) {
      await expect(page.getByTestId(`machine-tab-${tab}`)).toBeVisible();
    }
  });

  test("machine overflow menu reaches Manage with a mouse at 390px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/m/${ownedMachineInitials}`);

    await page.getByTestId("machine-tab-more").click();
    const manageLink = page.getByTestId("machine-tab-overflow-edit");
    await expect(manageLink).toHaveAttribute(
      "href",
      `/m/${ownedMachineInitials}/edit`
    );
    await manageLink.click();

    await expect(page).toHaveURL(
      new RegExp(`/m/${ownedMachineInitials}/edit$`)
    );
    await expect(page.getByTestId("machine-tab-edit")).toHaveAttribute(
      "aria-current",
      "page"
    );
    await assertNoHorizontalOverflow(page, {
      scopeTestIds: ["machine-tab-strip"],
    });
  });

  // 320px is the layout floor (design bible §4). Medieval Madness's seeded
  // issues put severity badges in its Recent activity rows, the row shape
  // that overran this width (PP-xw8s).
  test("machine Info tab fits a 320px viewport", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/m/${seededMachines.medievalMadness.initials}`);
    await expect(
      page.getByTestId("issue-severity-badge").first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);
  });

  test("machine tabs remain reachable at 320px with 200% root text", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/m/${ownedMachineInitials}/edit`);
    await page.addStyleTag({
      content: "html { font-size: 200% !important; }",
    });
    await expect
      .poll(() =>
        page.evaluate(() =>
          Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
        )
      )
      .toBeGreaterThan(16);

    const trigger = page.getByTestId("machine-tab-more");
    await expect(trigger).toBeVisible();
    await expect(page.getByTestId("machine-tab-edit")).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByTestId("machine-tab-edit")).toBeInViewport();
    await expect(trigger).toBeInViewport();
    await assertNoHorizontalOverflow(page, {
      scopeTestIds: ["machine-tab-strip"],
    });
  });
});
