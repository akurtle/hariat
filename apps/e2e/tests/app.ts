import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { WEB_URL } from "../ports";

export const PASSWORD = "synthetic-pass-1";

/** The app in a browser that can reach nothing outside this machine, and one new account. */
export const test = base.extend<{ app: Page; email: string }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the first argument's pattern.
  email: async ({}, use) => {
    await use(`e2e-${randomUUID()}@example.com`);
  },
  app: async ({ page, email }, use) => {
    // The map's tiles and the font: not what's tested, and not ours to load from CI.
    await page.route(
      (url) => url.hostname !== "localhost",
      (r) => r.abort(),
    );
    await page.goto("/");
    await use(page);
    // Whoever signed up is deleted again, with everything they saved.
    const me = await (await page.request.get("/api/auth/me")).json();
    if (me.user?.email === email) {
      const gone = await page.request.delete("/api/auth/account", {
        data: { password: PASSWORD },
        headers: { Origin: WEB_URL },
      });
      expect(gone.ok()).toBe(true);
    }
  },
});
export { expect };

export async function say(page: Page, message: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(message);
  await page.getByRole("button", { name: "Send" }).click();
}

/** Fills in whichever sign-in form is showing, as a new account. */
export async function createAccount(page: Page, email: string) {
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}
