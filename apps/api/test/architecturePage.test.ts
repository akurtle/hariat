import { describe, expect, it } from "vitest";
import { SERVER_DEFAULTS } from "../../web/src/features/architecture/serverDefaults";
import { loadConfig } from "../src/config";

describe("architecture page", () => {
  it("quotes the API's real default settings", () => {
    const config = loadConfig({ DATABASE_URL: "postgres://app:x@localhost:5432/hariat" });
    expect(config).toMatchObject(SERVER_DEFAULTS);
  });
});
