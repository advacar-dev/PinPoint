import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("./client", () => ({ sendEmail }));

import { sendPasskeyChangeEmail } from "./passkey-change";

const base = {
  to: "someone@example.com",
  passkeyName: `<b>"Phone"</b>`,
  changedAt: new Date("2027-01-02T18:00:00Z"),
  siteUrl: "https://pinpoint.example",
};

describe("sendPasskeyChangeEmail", () => {
  beforeEach(() => {
    sendEmail.mockReset().mockResolvedValue({ success: true });
  });

  it.each([
    ["added", "Passkey added to your PinPoint account", "remove the passkey"],
    [
      "removed",
      "Passkey removed from your PinPoint account",
      "change your password",
    ],
  ] as const)("says a passkey was %s", async (change, subject, advice) => {
    await sendPasskeyChangeEmail({ ...base, change });

    expect(sendEmail).toHaveBeenCalledExactlyOnceWith({
      to: base.to,
      subject,
      html: expect.stringContaining(advice) as string,
    });
  });

  it("escapes the passkey's name, which the person chose", async () => {
    await sendPasskeyChangeEmail({ ...base, change: "added" });
    const html = String(sendEmail.mock.lastCall?.[0].html);
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;");
    expect(html).toContain("https://pinpoint.example/settings/accounts");
  });
});
