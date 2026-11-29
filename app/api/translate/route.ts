import { Type } from "@google/genai";
import { geminiConfigured, geminiError, geminiJson } from "@/lib/gemini";
import { errorJson, json, readJson, treasurerRoute } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 30;

const schema = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { en: { type: Type.STRING }, zh: { type: Type.STRING } },
        required: ["en", "zh"],
      },
    },
  },
  required: ["items"],
};

/**
 * Translate receipt item names (Treasurer only) into English and Traditional Chinese (Hong Kong).
 * Body: { texts: string[] } → { items: { en, zh }[] } in the same order.
 */
export const POST = treasurerRoute(async (req: Request) => {
  if (!geminiConfigured()) return errorJson("Translation isn't configured (GEMINI_API_KEY missing)", 501);
  const body = (await readJson(req)) as { texts?: unknown };
  const texts = Array.isArray(body?.texts) ? body.texts.map((x) => String(x ?? "").slice(0, 200)) : [];
  if (texts.length === 0) return json({ items: [] });
  if (texts.length > 100) return errorJson("Too many items", 400);
  const prompt = `Translate these shop/restaurant receipt item names for a Hong Kong family travelling in Japan.
For each, give "en" (short, natural English) and "zh" (Traditional Chinese as used in Hong Kong).
Translate the meaning, not the sound; keep brand names; if an item is already in that language, repeat it.
Return exactly ${texts.length} items in the same order.
Items (JSON): ${JSON.stringify(texts)}`;
  try {
    const r = await geminiJson<{ items?: { en?: string; zh?: string }[] }>([{ text: prompt }], schema, 25_000);
    const out = texts.map((_, i) => ({
      en: String(r.items?.[i]?.en ?? "").trim().slice(0, 200),
      zh: String(r.items?.[i]?.zh ?? "").trim().slice(0, 200),
    }));
    return json({ items: out });
  } catch (e) {
    return geminiError(e);
  }
});
