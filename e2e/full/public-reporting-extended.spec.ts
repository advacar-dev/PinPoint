/**
 * E2E Tests for Public Issue Reporting - Extended (Full Suite)
 *
 * Tests the signed-out reporter -> confirmation page -> signup journey.
 * Core reporting tests are in e2e/smoke/public-reporting.spec.ts.
 * The saved report, the redirect, and status/priority enforcement are tested in
 * public-issue-submit.test.ts; signup form variants in signup-form.test.tsx.
 */

import { test, expect } from "../support/fixtures.js";
import { selectMachine } from "../support/actions.js";
import { cleanupTestEntities } from "../support/cleanup.js";
import { fillReportForm } from "../support/page-helpers.js";

const PUBLIC_PREFIX = "E2E Public Report";

test.describe("Public Issue Reporting - Extended", () => {
  test.afterEach(async () => {
    await cleanupTestEntities({
      issueTitlePrefix: PUBLIC_PREFIX,
    });
  });

  test("confirmation page offers signup without carrying the reporter's details", async ({
    page,
  }) => {
    const email = `reporter-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;

    await page.goto("/report/detailed");
    await selectMachine(page);
    await expect(page).toHaveURL(/machine=/);

    await fillReportForm(page, {
      title: `${PUBLIC_PREFIX} Signup Offer ${Date.now()}`,
      includePriority: false,
    });

    await page.getByLabel("First Name").fill("John");
    await page.getByLabel("Last Name").fill("Smith");
    await page.getByLabel("Email Address").fill(email);

    await page.getByRole("button", { name: "Submit Issue Report" }).click();

    await expect(page).toHaveURL("/report/success");
    await expect(page.getByText("Want to track your reports?")).toBeVisible();

    await page.getByRole("link", { name: "Join PinPoint" }).click();

    await expect(page).toHaveURL("/signup");
    await expect(page.getByLabel(/First Name/i)).toHaveValue("");
    await expect(page.getByLabel(/Last Name/i)).toHaveValue("");
    await expect(page.getByLabel(/Email/i)).toHaveValue("");
  });
});
