import { describe, expect, it } from "vitest";
import { isFor, parseWho } from "@/lib/who";

const people = [
  { id: "a", name: "Alex", avatar_media_id: null },
  { id: "b", name: "Sam", avatar_media_id: null },
  { id: "c", name: "Jo Lee", avatar_media_id: null },
  { id: "d", name: "Kim", avatar_media_id: null },
];

describe("parseWho", () => {
  it("splits parties and matches names", () => {
    const r = parseWho("Alex + Sam · Jo + Kim", people);
    expect(r.groups.map((g) => g.people.map((p) => p.id))).toEqual([["a", "b"], ["c", "d"]]);
    expect([...r.ids].sort()).toEqual(["a", "b", "c", "d"]);
  });
  it("keeps unknown parts as text and ignores 'only'", () => {
    const r = parseWho("Alex & Sam only, 10 人", people);
    expect(r.groups[0].people.map((p) => p.id)).toEqual(["a", "b"]);
    expect(r.groups[1].other).toEqual(["10 人"]);
  });
  it("matches Chinese separators and is case-insensitive", () => {
    expect([...parseWho("alex、SAM", people).ids]).toEqual(["a", "b"]);
  });
});

describe("isFor", () => {
  it("is true for steps naming nobody, and for the people named", () => {
    expect(isFor(undefined, people, "a")).toBe(true);
    expect(isFor("Everyone", people, "a")).toBe(true);
    expect(isFor("Alex + Sam", people, "a")).toBe(true);
    expect(isFor("Alex + Sam", people, "d")).toBe(false);
    expect(isFor("Alex + Sam", people, null)).toBe(true);
  });
});
