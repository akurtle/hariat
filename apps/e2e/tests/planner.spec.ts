import { HERE, spotOf } from "../places";
import { createAccount, expect, say, test } from "./app";

test.describe("location allowed", () => {
  test.use({ geolocation: HERE, permissions: ["geolocation"] });

  test("ambiguous place → pick one → sign in to save → drive it", async ({
    app,
    email,
    context,
  }) => {
    await app.getByRole("button", { name: "Show my location" }).click();
    await expect(app.getByRole("button", { name: "Show my location again" })).toBeVisible();

    await say(app, "Take me to the mall");
    await expect(app.getByText("Which mall?")).toBeVisible();
    await expect(app.getByRole("button", { name: /^B Village Mall Topsail/ })).toBeVisible();
    // The one in the answer: the map's pins are buttons with the same names.
    await app.getByRole("button", { name: /^A Avalon Mall Kenmount/ }).click();

    // The card: an arrival range that says what it is, and nothing saved yet.
    await expect(app.getByRole("button", { name: "Confirm and save" })).toBeVisible();
    await expect(app.getByText(/Likely|Arrive/).first()).toBeVisible();
    await expect(app.getByText(/not trained on real trips/)).toBeAttached();

    // A guest is asked to sign in only now, and the save then goes through.
    await app.getByRole("button", { name: "Confirm and save" }).click();
    await createAccount(app, email);
    await expect(app.getByText("Saved to your trips.")).toBeVisible();

    await app.getByRole("button", { name: "Open in Trips to start it" }).click();
    await app.getByRole("button", { name: /To Avalon Mall/ }).click();
    await app.getByRole("button", { name: "Start here" }).click();
    await expect(app.getByRole("heading", { name: /Next: Avalon Mall/ })).toBeVisible();
    await expect(app.getByText(/km · \d+ min away/)).toBeVisible();

    await context.setGeolocation(spotOf("Avalon Mall"));
    await expect(app.getByText("You've arrived at Avalon Mall.")).toBeVisible();
    await app.getByRole("button", { name: "Finish trip" }).click();
    await expect(app.getByText("Done").first()).toBeVisible();
  });

  test("no account → continue as guest → the trip saves and starts", async ({ app }) => {
    await app.getByRole("button", { name: "Show my location" }).click();
    await expect(app.getByRole("button", { name: "Show my location again" })).toBeVisible();
    await say(app, "Avalon Mall");
    await app.getByRole("button", { name: "Confirm and save" }).click();
    await app.getByRole("button", { name: "Continue as guest" }).click();
    await expect(app.getByText("Saved to your trips.")).toBeVisible();
    await app.getByRole("button", { name: "Open in Trips to start it" }).click();
    await app.getByRole("button", { name: /To Avalon Mall/ }).click();
    await app.getByRole("button", { name: "Start here" }).click();
    await expect(app.getByRole("heading", { name: /Next: Avalon Mall/ })).toBeVisible();

    await app.getByRole("button", { name: "Guest", exact: true }).click();
    await app.getByRole("button", { name: "Leave and delete everything" }).click();
    await expect(app.getByRole("button", { name: "Continue as guest" }).first()).toBeVisible();
  });

  test("a note on a saved trip's stop → cited in a later answer → deleted", async ({
    app,
    email,
  }) => {
    app.on("dialog", (d) => void d.accept());
    await app.getByRole("button", { name: "Show my location" }).click();
    await expect(app.getByRole("button", { name: "Show my location again" })).toBeVisible();
    await say(app, "Avalon Mall");
    await app.getByRole("button", { name: "Confirm and save" }).click();
    await createAccount(app, email);
    await app.getByRole("button", { name: "Open in Trips to start it" }).click();
    await app.getByRole("button", { name: /To Avalon Mall/ }).click();
    await app.getByRole("button", { name: "Add a note on Avalon Mall" }).click();
    await app.getByRole("textbox", { name: "Your note on Avalon Mall" }).fill("Quiet before noon");
    await app.getByRole("button", { name: "Save note" }).click();
    await expect(app.getByText("Your note: “Quiet before noon”")).toBeVisible();

    await app.getByRole("tab", { name: "Ask" }).click();
    await say(app, "Is Avalon Mall quiet?");
    await expect(app.getByText("Your note says it's quiet before noon [1].")).toBeVisible();
    const cited = app.getByRole("region", { name: "From your notes" });
    await expect(cited).toContainText("Avalon Mall: “Quiet before noon”");

    await app.getByRole("tab", { name: "Preferences" }).click();
    await app.getByRole("button", { name: "Delete the note on Avalon Mall" }).click();
    await expect(app.getByText("You haven't written any yet.")).toBeVisible();
  });

  test("typing is locked at driving speed, until they say they're a passenger", async ({
    app,
    email,
    context,
  }) => {
    await app.getByRole("button", { name: "Show my location" }).click();
    await expect(app.getByRole("button", { name: "Show my location again" })).toBeVisible();
    await say(app, "Avalon Mall");
    await app.getByRole("button", { name: "Confirm and save" }).click();
    await createAccount(app, email);
    await app.getByRole("button", { name: "Open in Trips to start it" }).click();
    await app.getByRole("button", { name: /To Avalon Mall/ }).click();
    await app.getByRole("button", { name: "Start here" }).click();
    await app.getByRole("button", { name: "Change trip" }).click();
    await expect(app.getByRole("textbox", { name: "Message" })).toBeVisible();

    // West along the road at about 50 km/h, a fix a second.
    const lock = app.getByText(/Typing is locked while you're moving/);
    await expect(async () => {
      HERE_NOW.longitude -= 14 / 75_000;
      await context.setGeolocation(HERE_NOW);
      await expect(lock).toBeVisible({ timeout: 900 });
    }).toPass({ intervals: [0], timeout: 25_000 });
    await expect(app.getByRole("textbox", { name: "Message" })).toHaveCount(0);

    await app.getByRole("button", { name: "I'm a passenger" }).click();
    await expect(app.getByRole("textbox", { name: "Message" })).toBeVisible();
  });
});
/** Moves during the driving test only. */
const HERE_NOW = { ...HERE };

test("location refused → type the start instead", async ({ app, context }) => {
  // Grants nothing, which refuses location without a prompt.
  await context.grantPermissions([]);
  await say(app, "Take me to Signal Hill");
  await expect(app.getByText("Where are you starting from?")).toBeVisible();
  await expect(app.getByText(/Location is blocked for this site/)).toBeVisible();
  await expect(app.getByRole("button", { name: "Use my location" })).toHaveCount(0);

  await say(app, "From The Rooms");
  await expect(app.getByRole("button", { name: "Confirm and save" })).toBeVisible();
});

test("the AI doesn't answer → Directions, filled in, still finds a route", async ({ app }) => {
  // The stand-in model has no script for this, so it never replies.
  await say(app, "Go from The Rooms to Signal Hill");
  const prefill = app.getByRole("button", { name: /^Open in Directions/ });
  await expect(prefill).toBeVisible({ timeout: 15_000 });
  await prefill.click();

  for (const [label, name] of [
    ["From", "The Rooms"],
    ["To", "Signal Hill"],
  ] as const) {
    await app.getByRole("combobox", { name: label, exact: true }).fill(name);
    await app.getByRole("option", { name: new RegExp(name) }).click();
  }
  await app.getByRole("button", { name: "Get route" }).click();
  await expect(app.getByText(/\d+ min/).first()).toBeVisible();
});

test("a rule for every trip → Save → it's in Preferences, and can be deleted", async ({
  app,
  email,
}) => {
  await say(app, "I always avoid tolls");
  await app.getByRole("button", { name: "Save preference" }).click();
  await createAccount(app, email);
  await expect(app.getByText(/^Saved: Avoid tolls/)).toBeVisible();

  await app.getByRole("tab", { name: "Preferences" }).click();
  const tolls = app.getByRole("checkbox", { name: /Avoid tolls/ });
  await expect(tolls).toBeChecked();
  app.on("dialog", (d) => void d.accept());
  await app.getByRole("button", { name: "Delete all preferences" }).click();
  await expect(tolls).not.toBeChecked();
});
