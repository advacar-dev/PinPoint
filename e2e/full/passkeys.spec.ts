/**
 * E2E Tests: Passkeys
 *
 * One person's passkey from the first offer to removing it, against the local
 * Supabase and Chromium's virtual authenticator. Refusals and limits are
 * covered by passkey-actions.test.ts.
 */

import type { Page } from "@playwright/test";

import { test, expect } from "../support/fixtures.js";
import { assertNoA11yViolations, loginAs, logout } from "../support/actions.js";
import { getConfirmationCode } from "../support/mailpit.js";
import { createTestUser, deleteTestUser } from "../support/supabase-admin.js";

const password = "TestPassword123";

/** Gives the page a device with a fingerprint reader that always says yes. */
async function addVirtualDevice(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

test.describe("Passkeys", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Only Chromium has a virtual authenticator"
  );

  let userId: string;
  let email: string;

  test.beforeAll(async ({}, testInfo) => {
    email = `passkey_${testInfo.workerIndex}_${Date.now()}@example.com`;
    userId = (await createTestUser(email, password)).id;
  });

  test.afterAll(async () => {
    await deleteTestUser(userId);
  });

  test("decline the offer, add one later, sign in with it, and remove it", async ({
    page,
  }, testInfo) => {
    await addVirtualDevice(page);

    // Signing in without a passkey offers one.
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel(/^Password\s*\*?$/).fill(password);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Add a Passkey" })
    ).toBeVisible();
    await assertNoA11yViolations(page);
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(page).toHaveURL("/dashboard");

    // loginAs expects the dashboard, so this fails if the offer comes back.
    await logout(page, testInfo);
    await loginAs(page, testInfo, { email, password });

    await page.goto("/settings/accounts");
    await expect(page.getByText("No passkeys")).toBeVisible();
    await page.getByRole("button", { name: "Add passkey" }).click();
    await page.getByRole("button", { name: "Email me a code" }).click();
    const code = page.getByRole("textbox", { name: /^Code/ });
    await expect(code).toBeVisible();
    await assertNoA11yViolations(page);
    await code.fill(await getConfirmationCode(email));
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(/Never used$/)).toBeVisible();

    await logout(page, testInfo);
    await page.goto("/login?next=/settings/accounts");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL("/settings/accounts");
    await expect(page.getByText(/Last used today$/)).toBeVisible();
    await assertNoA11yViolations(page);

    await page.getByRole("button", { name: /^Remove / }).click();
    await page.getByRole("button", { name: "Remove passkey" }).click();
    await expect(page.getByText("No passkeys")).toBeVisible();
  });
});
