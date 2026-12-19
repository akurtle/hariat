import { describe, expect, it } from "vitest";
import { kindFromCode, LocationError, locationErrorMessage } from "./geolocate";

describe("kindFromCode", () => {
  it("maps GeolocationPositionError codes", () => {
    expect(kindFromCode(1)).toBe("denied");
    expect(kindFromCode(2)).toBe("unavailable");
    expect(kindFromCode(3)).toBe("timeout");
    expect(kindFromCode(99)).toBe("unavailable");
  });
});

describe("location messages", () => {
  it.each(["denied", "unavailable", "timeout", "unsupported"] as const)(
    "%s tells the person they can still search by name",
    (kind) => {
      expect(locationErrorMessage(kind)).toMatch(/search by name/i);
      expect(new LocationError(kind).message).toBe(locationErrorMessage(kind));
    },
  );

  it("points a denied user at their browser settings", () => {
    expect(locationErrorMessage("denied")).toMatch(/browser settings/);
  });
});
