import { describe, expect, it } from "vitest";

import {
  computeRunScope,
  inclusiveDays,
  multiCityVariantsPerDate,
  roundTripRoutes,
} from "./runScope";

describe("inclusiveDays", () => {
  it("counts both endpoints", () => {
    expect(inclusiveDays("2026-09-01", "2026-09-01")).toBe(1);
    expect(inclusiveDays("2026-09-01", "2026-09-03")).toBe(3);
  });

  it("spans a full year", () => {
    expect(inclusiveDays("2026-09-01", "2027-08-31")).toBe(365);
  });

  it("survives a DST transition, which naive hour math does not", () => {
    // 2026-03-08 is the US spring-forward date; the span is still 3 calendar days.
    expect(inclusiveDays("2026-03-07", "2026-03-09")).toBe(3);
  });

  it("returns null when the range is unusable", () => {
    expect(inclusiveDays("", "2026-09-03")).toBeNull();
    expect(inclusiveDays("2026-09-03", "2026-09-01")).toBeNull();
    expect(inclusiveDays("not-a-date", "2026-09-01")).toBeNull();
  });
});

describe("roundTripRoutes", () => {
  it("uses 1 combined KAYAK search per date regardless of airport count", () => {
    expect(roundTripRoutes(4, 2)).toBe(1);
    expect(roundTripRoutes(1, 1)).toBe(1);
  });

  it("is zero until both sides have an airport", () => {
    expect(roundTripRoutes(0, 2)).toBe(0);
    expect(roundTripRoutes(4, 0)).toBe(0);
  });
});

describe("multiCityVariantsPerDate", () => {
  // These mirror backend/app/schemas/route_group.py::_validate_multi_city_legs.
  it("seeds with the destination count", () => {
    expect(multiCityVariantsPerDate(3, [])).toBe(3);
  });

  it("ignores group origins entirely", () => {
    // Origins are absent from the backend product; only destinations seed it.
    const legs = [{ origin: "SAI", destination: "" }];
    expect(multiCityVariantsPerDate(1, legs)).toBe(1);
  });

  it("multiplies each leg's origin AND destination alternatives", () => {
    const legs = [
      { origin: "ASJ,SES", destination: "YYC,YEG" }, // 2 x 2
      { origin: "NRT", destination: "" }, // 1 x 1 (blank = home)
    ];
    expect(multiCityVariantsPerDate(2, legs)).toBe(2 * 4);
  });

  it("treats a blank destination as one option, not zero", () => {
    const legs = [{ origin: "SAI", destination: "" }];
    expect(multiCityVariantsPerDate(2, legs)).toBe(2);
  });

  it("ignores stray whitespace and trailing commas", () => {
    const legs = [{ origin: " ASJ , SES , ", destination: "YYC" }];
    expect(multiCityVariantsPerDate(1, legs)).toBe(2);
  });
});

describe("computeRunScope", () => {
  const window = { startDate: "2026-09-01", endDate: "2027-08-31" };

  it("computes a combined round-trip total and credit estimate", () => {
    const scope = computeRunScope({
      tripType: "roundtrip",
      originCount: 4,
      destinationCount: 2,
      legs: [],
      ...window,
    });
    expect(scope.perDate).toBe(1);
    expect(scope.dates).toBe(365);
    expect(scope.total).toBe(365);
    expect(scope.estimatedCredits).toBe(7300);
    expect(scope.exceedsCap).toBe(false);
  });

  it("never caps a round trip, however wide", () => {
    const scope = computeRunScope({
      tripType: "roundtrip",
      originCount: 12,
      destinationCount: 9,
      legs: [],
      ...window,
    });
    expect(scope.perDate).toBe(1);
    expect(scope.exceedsCap).toBe(false);
  });

  it("flags a multi-city config the backend would reject", () => {
    const scope = computeRunScope({
      tripType: "multicity",
      originCount: 2,
      destinationCount: 3,
      legs: [
        { origin: "A,B,C,D", destination: "E,F,G,H" }, // 3 x 4 x 4 = 48 > 40
      ],
      ...window,
    });
    expect(scope.perDate).toBe(96);
    expect(scope.exceedsCap).toBe(true);
  });

  it("allows a multi-city config exactly at the cap", () => {
    const scope = computeRunScope({
      tripType: "multicity",
      originCount: 1,
      destinationCount: 10,
      legs: [{ origin: "A,B", destination: "C,D" }], // 10 x 2 x 2 = 40
      ...window,
    });
    expect(scope.perDate).toBe(40);
    expect(scope.exceedsCap).toBe(false);
  });

  it("reports no total when the date range is incomplete", () => {
    const scope = computeRunScope({
      tripType: "roundtrip",
      originCount: 4,
      destinationCount: 2,
      legs: [],
      startDate: "2026-09-01",
      endDate: "",
    });
    expect(scope.perDate).toBe(1);
    expect(scope.dates).toBeNull();
    expect(scope.total).toBeNull();
    expect(scope.estimatedCredits).toBeNull();
  });
});
