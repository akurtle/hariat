import { describe, expect, it } from "vitest";
import { kindFromCode, LocationError, locationErrorMessage, locationPermission } from "./geolocate";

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

describe("locationPermission", () => {
  const permissions = (state: PermissionState | Error) => ({
    query: async () => {
      if (state instanceof Error) throw state;
      return { state } as PermissionStatus;
    },
  });

  it("reports what the browser would do, without prompting", async () => {
    expect(await locationPermission(permissions("granted"))).toBe("granted");
    expect(await locationPermission(permissions("prompt"))).toBe("prompt");
    expect(await locationPermission(permissions("denied"))).toBe("denied");
  });

  it("is unknown when the browser can't say", async () => {
    expect(await locationPermission(undefined)).toBe("unknown");
    expect(await locationPermission(permissions(new TypeError("unsupported")))).toBe("unknown");
  });
});
