import { HERE, spotOf } from "../places";
import { expect, test } from "./app";

/** Straight from Directions: no account, no saved trip. */
test.describe("location allowed", () => {
  test.use({ geolocation: { ...HERE, accuracy: 10 }, permissions: ["geolocation"] });

  test("Start trip follows you live and notices the arrival", async ({ app, context }) => {
    await app.getByRole("tab", { name: "Directions" }).click();
    const start = app.getByRole("button", { name: "Start trip" });
    await expect(start).toBeDisabled();
    await app.getByRole("combobox", { name: "To", exact: true }).fill("Avalon Mall");
    await app.getByRole("option", { name: /Avalon Mall/ }).click();
    await start.click();

    await expect(app.getByRole("heading", { name: /Next: Avalon Mall/ })).toBeVisible();
    await expect(app.getByText("Following your location · accurate to about 10 m")).toBeVisible();
    const numbers = app.getByText(/m · .+ away$/);
    await expect(numbers).toBeVisible();
    const before = await numbers.innerText();
    if (process.env.SHOTS) await app.screenshot({ path: `${process.env.SHOTS}/run.png` });

    // Halfway: the numbers move at once, long before the next refresh (a minute).
    let refreshes = 0;
    app.on("request", (r) => void (r.url().endsWith("/api/route/watch") && refreshes++));
    const mall = spotOf("Avalon Mall");
    await context.setGeolocation({
      latitude: (HERE.latitude + mall.latitude) / 2,
      longitude: (HERE.longitude + mall.longitude) / 2,
      accuracy: 10,
    });
    await expect(numbers).not.toHaveText(before, { timeout: 3_000 });
    expect(parseFloat(await numbers.innerText())).toBeLessThan(parseFloat(before) * 0.7);
    expect(refreshes).toBe(0);

    await context.setGeolocation({ ...mall, accuracy: 10 });
    await expect(app.getByText("You've arrived at Avalon Mall.")).toBeVisible();
    await app.getByRole("button", { name: "Finish trip" }).click();
    await expect(app.getByRole("form", { name: "Directions" })).toBeVisible();
  });
});

test("location refused → the trip says why it can't follow you", async ({ app }) => {
  await app.getByRole("tab", { name: "Directions" }).click();
  for (const [label, name] of [
    ["From", "The Rooms"],
    ["To", "Signal Hill"],
  ] as const) {
    await app.getByRole("combobox", { name: label, exact: true }).fill(name);
    await app.getByRole("option", { name: new RegExp(name) }).click();
  }
  if (process.env.SHOTS) await app.screenshot({ path: `${process.env.SHOTS}/form.png` });
  await app.getByRole("button", { name: "Start trip" }).click();
  await expect(app.getByText(/Location is blocked, so the trip can't follow you/)).toBeVisible();
  await expect(app.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Not detected? Mark B as reached" })).toBeVisible();
  if (process.env.SHOTS) await app.screenshot({ path: `${process.env.SHOTS}/denied.png` });
});
