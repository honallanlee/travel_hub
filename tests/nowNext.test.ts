import { describe, expect, it } from "vitest";
import { directionsTo, nowAndNext, parseTimeRange, planEntries } from "@/lib/nowNext";
import type { TripGuide } from "@/lib/types";

const guide: TripGuide = {
  title: "Test",
  startDate: "2030-03-01",
  endDate: "2030-03-02",
  timezone: "Asia/Tokyo",
  notes: [],
  stays: [{ key: "h1", name: "Hotel One", nights: ["2030-03-01"], lat: 35.1, lon: 139.1 }],
  days: [
    {
      day: 1,
      date: "2030-03-01",
      title: "Arrive",
      stay: "h1",
      items: [
        { kind: "flight", time: "09:00–14:05", title: "Fly" },
        { kind: "train", time: "15:00–16:00", title: "Train", lat: 35, lon: 139 },
        { kind: "activity", title: "Walk about", map: "Old town" },
        { kind: "meal", time: "19:00–21:00", title: "Dinner", address: "1 Main St" },
      ],
    },
    { day: 2, date: "2030-03-02", title: "Home", items: [{ kind: "hotel", time: "by 11:00", title: "Check out" }, { kind: "flight", time: "13:00", title: "Fly home" }] },
  ],
};
// Tokyo is UTC+9
const at = (local: string) => new Date(`${local}:00+09:00`);

describe("parseTimeRange", () => {
  it("reads ranges, single times, overnight and words", () => {
    expect(parseTimeRange("09:00–14:05")).toEqual({ start: 540, end: 845 });
    expect(parseTimeRange("~11:00")).toEqual({ start: 660, end: null });
    expect(parseTimeRange("20:05–00:35 (+1)")).toEqual({ start: 1205, end: 1475 });
    expect(parseTimeRange("Evening").start).toBe(1080);
    expect(parseTimeRange("by 12:00")).toEqual({ start: null, end: 720 });
    expect(parseTimeRange(undefined)).toEqual({ start: null, end: null });
  });
});

describe("planEntries", () => {
  it("places untimed items between their neighbours", () => {
    const e = planEntries(guide);
    expect(e[2].start).toBe(17 * 60); // between 15:00 and 19:00
    expect(e[2].estimated).toBe(true);
    expect(e[4].start).toBe(10 * 60); // an hour before the 11:00 deadline
  });
});

describe("nowAndNext", () => {
  it("before the trip shows the first item", () => {
    const r = nowAndNext(guide, at("2030-02-27T10:00"));
    expect(r.phase).toBe("before");
    expect(r.startsIn).toBe(2);
    expect(r.next?.item.title).toBe("Fly");
  });
  it("during an item shows it and the next one", () => {
    const r = nowAndNext(guide, at("2030-03-01T15:20"));
    expect(r.phase).toBe("during");
    expect(r.now?.type === "item" && r.now.entry.item.title).toBe("Train");
    expect(r.next?.item.title).toBe("Walk about");
    expect(r.nextIn).toBe(100);
    expect(r.clock).toBe("15:20");
  });
  it("after the last item of the day, now is the hotel", () => {
    const late = nowAndNext(guide, at("2030-03-01T22:30"));
    expect(late.now?.type).toBe("stay");
    expect(late.next?.item.title).toBe("Check out");
    const early = nowAndNext(guide, at("2030-03-02T07:00"));
    expect(early.now?.type === "stay" && early.now.why).toBe("lastNight");
  });
  it("after the trip ends there is nothing", () => {
    expect(nowAndNext(guide, at("2030-03-02T18:00")).phase).toBe("after");
  });
});

describe("directionsTo", () => {
  it("prefers the pin, then the address", () => {
    expect(directionsTo({ lat: 1, lon: 2 })).toContain("destination=1,2");
    expect(directionsTo({ address: "1 Main St", map: "Cafe" })).toContain(encodeURIComponent("Cafe 1 Main St"));
    expect(directionsTo({})).toBeNull();
  });
});

describe("tonight's hotel", () => {
  it("shows during the day's last step", () => {
    const r = nowAndNext(guide, at("2030-03-01T19:30"));
    expect(r.now?.type === "item" && r.now.entry.item.title).toBe("Dinner");
    expect(r.tonight?.stay.name).toBe("Hotel One");
  });
  it("shows in the evening even with more steps to come", () => {
    const r = nowAndNext(guide, at("2030-03-01T17:30"));
    expect(r.now?.type === "item" && r.now.entry.item.title).toBe("Walk about");
    expect(r.tonight?.stay.name).toBe("Hotel One");
  });
  it("not earlier in the day, and not twice once the hotel is Now", () => {
    expect(nowAndNext(guide, at("2030-03-01T15:20")).tonight).toBeNull();
    const late = nowAndNext(guide, at("2030-03-01T23:30"));
    expect(late.now?.type).toBe("stay");
    expect(late.tonight).toBeNull();
  });
});
