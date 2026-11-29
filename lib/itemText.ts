import type { Lang } from "./i18n";
import type { LineItem } from "./types";

/**
 * Name of a receipt item in the viewer's language, plus the original wording when it differs
 * (so the Treasurer can still match it to the paper receipt).
 */
export function itemText(li: Pick<LineItem, "description" | "en" | "zh">, lang: Lang): { name: string; original: string | null } {
  const tr = (lang === "zh-Hant" ? li.zh : li.en)?.trim();
  const name = tr || li.description;
  const same = name.trim().toLowerCase() === li.description.trim().toLowerCase();
  return { name, original: same ? null : li.description };
}

/** Items that still need translating (typed by hand or saved before translations existed). */
export const needsTranslation = (li: Pick<LineItem, "description" | "en" | "zh">) =>
  !!li.description.trim() && !/^Item( \d+)?$/.test(li.description.trim()) && !(li.en && li.zh);
