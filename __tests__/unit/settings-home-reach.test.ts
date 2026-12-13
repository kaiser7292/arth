import fs from "fs";
import path from "path";

/**
 * Settings was reorganised (Dec 2026) on one rule: nothing gets deeper. Every screen the Settings
 * home opened in one tap before still opens in one tap, and the shortcuts go straight to the step.
 */
// Comments taken out, so a line that only mentions a route doesn't count as a way to reach it.
const src = fs
  .readFileSync(path.join(__dirname, "../../app/(tabs)/settings.tsx"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/(^|[^:"])\/\/.*$/gm, "$1");

describe("Settings home", () => {
  it("still opens every screen it opened before in one tap", () => {
    const oneTap = [
      "/settings/account-master",
      "/settings/categories",
      "/settings/payment-modes",
      "/settings/tags",
      "/settings/budget-config",
      "/settings/transaction-messages",
      "/settings/connections",
      "/settings/merchants",
      "/settings/smart-rules",
      "/settings/recurring-rules",
      "/settings/ai",
      "/settings/fix-my-data",
      "/settings/voice-input",
      "/settings/household",
      "/settings/audit-log",
      "/settings/backup-data",
      "/settings/region",
      "/settings/notifications",
      "/settings/calendar-sync",
      "/settings/customise",
      "/settings/security",
      "/settings/help",
      "/settings/licenses",
    ];
    const missing = oneTap.filter((p) => !src.includes(`go("${p}")`));
    expect(missing).toEqual([]);
    expect(src).toContain("Linking.openURL(PRIVACY_POLICY_URL)");
    expect(src).toContain("Linking.openURL(TERMS_URL)");
  });

  it("theme is chosen on the home screen itself", () => {
    expect(src).toContain('<FocusTarget id="theme">');
    expect(src).toContain("handleThemeChange(o.value)");
  });

  it("the shortcuts go straight to the step", () => {
    expect(src).toContain('params: { start: "backup" }');
    expect(src).toContain('go("/settings/sms-templates/unrecognised")');
    expect(src).toContain('params: { filter: "duplicates" }');
  });
});
