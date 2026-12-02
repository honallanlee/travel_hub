import { describe, expect, it } from "vitest";
import { cleanAddress, geocodeGuide } from "@/lib/geocode";
import { boundsStops, dayStops, directionsUrl, findAirport, flightEnds, missingPins, parseLatLon, tripStops } from "@/lib/mapPoints";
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
  it("numbers every pinned stop in order (overlaps are grouped on the map) and ends at the hotel", () => {
    const s = dayStops(guide().days[0], guide().stays[0]);
    expect(s.map((x) => [x.n, x.title, x.role])).toEqual([
      [1, "Shop", "stop"],
      [2, "Check in", "stop"],
      [3, "Dinner at hotel", "stop"],
      [0, "Hotel", "hotel"],
    ]);
    expect(tripStops(guide())[0].stops).toHaveLength(4);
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
    expect(r).toEqual({ found: 1, missed: [], remaining: 0, suspicious: [] });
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

describe("flights, named places and zoom", () => {
  it("pins flights at the airports from the table, not from a search", () => {
    expect(flightEnds({ title: "UO890 香港 → 仙台空港" })).toMatchObject({ from: { code: "HKG", lat: 22.30889, lon: 113.91444 }, to: { code: "SDJ" } });
    expect(flightEnds({ title: "UO651 成田 NRT → 香港 HKG" })).toMatchObject({ from: { code: "NRT" }, to: { code: "HKG" } });
    expect(flightEnds({ title: "Oakland / San Francisco → Las Vegas" })).toMatchObject({ from: { code: "OAK" }, to: { code: "LAS" } });
    expect(flightEnds({ title: "Las Vegas → Vancouver" })).toMatchObject({ from: { code: "LAS" }, to: { code: "YVR" } });
    expect(findAirport("Tokyo Tower")).toBeNull();
  });

  it("starts the day at last night's hotel, gives each named place a pin, and keeps long flights out of the zoom", () => {
    const stays = [
      { key: "a", name: "Hotel A", nights: [], lat: 38.25, lon: 140.88 },
      { key: "b", name: "Hotel B", nights: [], lat: 38.74, lon: 140.72 },
    ];
    const day = {
      day: 2,
      date: "2026-12-13",
      title: "Day",
      stay: "b",
      items: [
        { kind: "flight" as const, title: "UO890 香港 → 仙台空港", lat: 22.57, lon: 120.34 },
        { kind: "activity" as const, title: "Town walk", lat: 38.73, lon: 140.69, places: [{ name: "Shrine", lat: 38.74, lon: 140.71 }, { name: "No pin yet" }] },
      ],
    };
    const s = dayStops(day, stays[1], stays[0]);
    expect(s.map((x) => [x.role, x.n, x.title])).toEqual([
      ["start", 0, "Hotel A"],
      ["flight-from", 0, "Hong Kong International Airport (HKG)"],
      ["flight-to", 0, "Sendai Airport (SDJ)"],
      ["stop", 1, "Town walk"],
      ["stop", 2, "Shrine"],
      ["hotel", 0, "Hotel B"],
    ]);
    // Hong Kong is drawn but doesn't zoom the day out to all of East Asia
    expect(boundsStops(s).map((x) => x.title)).not.toContain("Hong Kong International Airport (HKG)");
    expect(boundsStops(s).map((x) => x.title)).toContain("Sendai Airport (SDJ)");
  });
});

describe("geocoding sanity check", () => {
  it("rejects an answer hundreds of km from the rest of the day and tries the next source", async () => {
    const g: TripGuide = {
      title: "T",
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      notes: [],
      stays: [{ key: "zao", name: "Zao hotel", nights: ["2026-12-15"], lat: 38.17432, lon: 140.417908 }],
      days: [{ day: 4, date: "2026-12-15", title: "銀山温泉 → 山形 → 蔵王", stay: "zao", items: [{ kind: "bus", title: "山形 → 蔵王温泉", map: "山形駅" }] }],
    };
    const fake = (async (url: string) => {
      // OpenStreetMap returns a "山形" near Fujisawa (~300 km away); GSI returns Yamagata Station
      if (url.includes("nominatim")) return new Response(JSON.stringify([{ lat: "35.362923", lon: "139.473055" }]));
      if (url.includes("msearch.gsi.go.jp")) return new Response(JSON.stringify([{ geometry: { coordinates: [140.327456, 38.248708] } }]));
      return new Response("[]");
    }) as unknown as typeof fetch;
    const r = await geocodeGuide(g, 10_000, fake);
    expect(r.found).toBe(1);
    expect(g.days[0].items[0]).toMatchObject({ lat: 38.248708, lon: 140.327456 });
  }, 10_000);

  it("reports existing pins that sit far from the rest of their day", async () => {
    const g: TripGuide = {
      title: "T",
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      notes: [],
      stays: [{ key: "zao", name: "Zao hotel", nights: ["2026-12-15"], lat: 38.17432, lon: 140.417908 }],
      days: [{ day: 4, date: "2026-12-15", title: "Day 4", stay: "zao", items: [{ kind: "bus", title: "Shuttle", lat: 35.362923, lon: 139.473055 }] }],
    };
    const r = await geocodeGuide(g, 10_000, (async () => new Response("[]")) as unknown as typeof fetch);
    expect(r.suspicious).toEqual(["Day 4: Shuttle"]);
  });
});

import { hasDayMap } from "@/lib/mapPoints";

describe("zoom and empty days", () => {
  it("doesn't zoom out to a far-away start hotel, and a hotel alone isn't a day map", () => {
    const far = { key: "s", name: "Sendai hotel", nights: [], lat: 38.259, lon: 140.877 };
    const near = { key: "n", name: "Naruko ryokan", nights: [], lat: 38.739, lon: 140.718 };
    const day = { day: 2, date: "2026-12-13", title: "D", stay: "n", items: [{ kind: "activity" as const, title: "Gorge", lat: 38.729, lon: 140.69 }] };
    const s = dayStops(day, near, far);
    expect(boundsStops(s).map((x) => x.title)).toEqual(["Gorge", "Naruko ryokan"]);
    expect(hasDayMap(dayStops({ ...day, items: [{ kind: "train" as const, title: "Long train" }] }, undefined, near))).toBe(false);
  });
});
