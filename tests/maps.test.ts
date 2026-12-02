import { describe, expect, it } from "vitest";
import { cleanAddress, geocodeGuide } from "@/lib/geocode";
import { dayStops, directionsUrl, missingPins, parseLatLon, tripStops } from "@/lib/mapPoints";
import type { TripGuide } from "@/lib/types";

describe("parseLatLon", () => {
  it("reads coordinates and Google Maps links", () => {
    expect(parseLatLon("38.2601, 140.8822")).toEqual({ lat: 38.2601, lon: 140.8822 });
    expect(parseLatLon("https://www.google.com/maps/place/X/@38.25,140.87,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d38.2601!4d140.8822")).toEqual({ lat: 38.2601, lon: 140.8822 });
    expect(parseLatLon("https://maps.google.com/?q=35.6896,139.7006")).toEqual({ lat: 35.6896, lon: 139.7006 });
    expect(parseLatLon("https://www.google.com/maps/@35.31,139.54,15z")).toEqual({ lat: 35.31, lon: 139.54 });
    expect(parseLatLon("Sendai")).toBeNull();
    expect(parseLatLon("0,0")).toBeNull();
  });
});

const guide = (): TripGuide => ({
  title: "T",
  startDate: "2026-12-12",
  endDate: "2026-12-13",
  notes: [],
  stays: [{ key: "h", name: "Hotel", nights: ["2026-12-12"], address: "宮城県仙台市青葉区中央3-4-10", lat: 38.258, lon: 140.879 }],
  days: [
    {
      day: 1,
      date: "2026-12-12",
      title: "Day 1",
      stay: "h",
      items: [
        { kind: "train", title: "Train (no place)" },
        { kind: "activity", title: "Shop", map: "阿部蒲鉾店 本店 仙台", lat: 38.261, lon: 140.874 },
        { kind: "hotel", title: "Check in", lat: 38.258, lon: 140.879 },
        { kind: "meal", title: "Dinner at hotel", lat: 38.258, lon: 140.879 },
        { kind: "meal", title: "Beef tongue", address: "〒980-0021 宮城県仙台市青葉区中央1-1-1 JR仙台駅 3F 牛たん通り" },
      ],
    },
  ],
});

describe("day and trip stops", () => {
  it("numbers stops in order, merges repeated places and ends at the hotel", () => {
    const s = dayStops(guide().days[0], guide().stays[0]);
    expect(s.map((x) => [x.n, x.title])).toEqual([
      [1, "Shop"],
      [2, "Check in"],
      [0, "Hotel"],
    ]);
    expect(tripStops(guide())[0].stops).toHaveLength(3);
    expect(missingPins(guide())).toBe(1);
    expect(directionsUrl({ lat: 1, lon: 2 }, { lat: 3, lon: 4 })).toContain("origin=3,4&destination=1,2&travelmode=transit");
  });
});

describe("geocoding", () => {
  it("cleans Japanese addresses for lookup", () => {
    expect(cleanAddress("〒980-0021 宮城県仙台市青葉区中央1-1-1 JR仙台駅 3F 牛たん通り")).toBe("宮城県仙台市青葉区中央1-1-1");
    expect(cleanAddress("〒160-8336 東京都新宿区西新宿3-2-9 [フロント3F] (3-2-9 Nishi-Shinjuku)")).toBe("東京都新宿区西新宿3-2-9");
  });

  it("fills only missing pins, using GSI for Japanese addresses", async () => {
    const g = guide();
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      if (url.includes("msearch.gsi.go.jp")) return new Response(JSON.stringify([{ geometry: { coordinates: [140.8822, 38.2601] } }]));
      return new Response("[]");
    }) as unknown as typeof fetch;
    const r = await geocodeGuide(g, 10_000, fake);
    expect(r).toEqual({ found: 1, missed: [], remaining: 0 });
    expect(g.days[0].items[4]).toMatchObject({ lat: 38.2601, lon: 140.8822 });
    expect(g.days[0].items[1]).toMatchObject({ lat: 38.261, lon: 140.874 }); // existing pin untouched
    expect(calls).toHaveLength(1);
    expect(decodeURIComponent(calls[0])).toContain("宮城県仙台市青葉区中央1-1-1");
  });
});

import { locate, UK_POSTCODE, US_ADDRESS } from "@/lib/geocode";
import { countryCodeForTimezone, telE164 } from "@/lib/phone";

describe("US and UK places", () => {
  const fake = (routes: Record<string, unknown>) => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      const hit = Object.entries(routes).find(([k]) => url.includes(k));
      return new Response(JSON.stringify(hit ? hit[1] : []), { status: hit ? 200 : 404 });
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  it("uses the US Census geocoder for US street addresses", async () => {
    const { f, calls } = fake({ "geocoding.geo.census.gov": { result: { addressMatches: [{ coordinates: { x: -73.9857, y: 40.7484 } }] } } });
    expect(await locate({ address: "350 5th Ave, New York, NY 10118" }, f)).toEqual({ lat: 40.7484, lon: -73.9857 });
    expect(calls[0]).toContain("geocoding.geo.census.gov");
  });

  it("falls back to the UK postcode when OpenStreetMap can't find the address", async () => {
    const { f, calls } = fake({
      "nominatim.openstreetmap.org": [],
      "api.postcodes.io/postcodes/SW1A2AA": { result: { latitude: 51.5034, longitude: -0.1276 } },
    });
    expect(await locate({ address: "10 Downing Street, London SW1A 2AA" }, f)).toEqual({ lat: 51.5034, lon: -0.1276 });
    expect(calls.some((u) => u.includes("nominatim") && !u.includes("countrycodes=jp"))).toBe(true);
  }, 10_000);

  it("recognises addresses", () => {
    expect(UK_POSTCODE.test("221B Baker St, London NW1 6XE")).toBe(true);
    expect(US_ADDRESS.test("1 Infinite Loop, Cupertino, CA 95014")).toBe(true);
    expect(US_ADDRESS.test("宮城県仙台市青葉区中央3-4-10")).toBe(false);
  });

  it("dials local numbers with the trip's country code", () => {
    expect(telE164("020 7946 0000", countryCodeForTimezone("Europe/London"))).toBe("+442079460000");
    expect(telE164("(212) 555-0100", countryCodeForTimezone("America/New_York"))).toBe("+12125550100");
    expect(telE164("1-212-555-0100", "1")).toBe("+12125550100");
    expect(telE164("2345 6789", countryCodeForTimezone("Asia/Hong_Kong"))).toBe("+85223456789");
    expect(telE164("022-212-1129", countryCodeForTimezone("Asia/Tokyo"))).toBe("+81222121129");
    expect(telE164("022-212-1129")).toBe("+81222121129");
  });
});
