import type { Participant } from "./types";

type Person = Pick<Participant, "id" | "name" | "avatar_media_id">;

/** One party in a "who" line, e.g. "Alex + Sam" in "Alex + Sam · Jo + Kim". */
export interface WhoGroup {
  people: Person[];
  /** parts that aren't a traveller's name, kept as text */
  other: string[];
}

export interface ParsedWho {
  groups: WhoGroup[];
  /** ids of every traveller named */
  ids: Set<string>;
}

const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const FILLER = /\s*(\bonly\b|只有|自行|\(.*?\)|（.*?）)\s*/gi;

/**
 * Splits an itinerary "who" line into parties and matches each name to the trip's travellers,
 * so the guide can show their faces and tell who a step is for. Unknown parts stay as text.
 */
export function parseWho(who: string | undefined, people: Person[]): ParsedWho {
  const ids = new Set<string>();
  if (!who?.trim()) return { groups: [], ids };
  const byName = new Map<string, Person>();
  for (const p of people) byName.set(norm(p.name), p);
  // also match on the first word ("Sam" for "Sam Lee") when that is unique
  const first = new Map<string, Person[]>();
  for (const p of people) {
    const f = norm(p.name).split(/\s+/)[0];
    if (f) first.set(f, [...(first.get(f) ?? []), p]);
  }
  const find = (token: string) => {
    const k = norm(token);
    return byName.get(k) ?? (first.get(k)?.length === 1 ? first.get(k)![0] : undefined);
  };

  const groups: WhoGroup[] = [];
  for (const g of who.split(/\s*[·•,，、;；|]\s*/)) {
    if (!g.trim()) continue;
    const group: WhoGroup = { people: [], other: [] };
    for (const raw of g.split(/\s*(?:\+|&|＆|\band\b|和|及|與)\s*/i)) {
      const token = raw.replace(FILLER, " ").trim();
      if (!token) continue;
      const p = find(token);
      if (p && !group.people.includes(p)) {
        group.people.push(p);
        ids.add(p.id);
      } else if (!p) group.other.push(raw.trim());
    }
    if (group.people.length || group.other.length) groups.push(group);
  }
  return { groups, ids };
}

/** Whether a step is for this traveller: true when it names no travellers at all. */
export function isFor(who: string | undefined, people: Person[], personId: string | null): boolean {
  if (!personId) return true;
  const { ids } = parseWho(who, people);
  return ids.size === 0 || ids.has(personId);
}

/** Whether a guide names any of the trip's travellers on its steps (so a per-person plan makes sense). */
export function guideNamesPeople(guide: { days: { items: { who?: string; options?: { who?: string }[] }[] }[]; stays?: { who?: string }[] }, people: Person[]): boolean {
  if (people.length < 2) return false;
  return guide.days.some((d) => d.items.some((it) => [it, ...(it.options ?? [])].some((x) => parseWho(x.who, people).ids.size > 0)));
}
