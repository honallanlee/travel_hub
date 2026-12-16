import { Type } from "@google/genai";
import { geminiConfigured, geminiError, geminiJson } from "@/lib/gemini";
import { errorJson, json, treasurerRoute } from "@/lib/http";
import { CATEGORIES, type Category, type OcrResult } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const ALLOWED = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 8 * 1024 * 1024;

const schema = {
  type: Type.OBJECT,
  properties: {
    merchant: { type: Type.STRING },
    date: { type: Type.STRING, description: "YYYY-MM-DD" },
    currency: { type: Type.STRING, description: "3-letter ISO 4217 code" },
    total: { type: Type.NUMBER, description: "Grand total actually paid, including tax/tip" },
    category: { type: Type.STRING, enum: [...CATEGORIES] },
    line_items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, description: "Item name exactly as printed" },
          en: { type: Type.STRING, description: "Item name translated into natural English" },
          zh: { type: Type.STRING, description: "Item name translated into Traditional Chinese as used in Hong Kong" },
          amount: { type: Type.NUMBER },
        },
        required: ["description", "en", "zh", "amount"],
      },
    },
  },
  required: ["merchant", "date", "currency", "total", "category", "line_items"],
};

const PROMPT = `You are a receipt parser for a group travel expense app.
Extract the merchant name, purchase date (YYYY-MM-DD), ISO currency code, grand total paid,
best-fit category, and each purchased line item with its line total (quantity × unit price).
Do not include subtotal, tax, tip, service or change rows as line items.
If the currency symbol is ambiguous, infer it from the country/language of the receipt.
For each item also give "en" (a short, natural English name) and "zh" (Traditional Chinese as used in
Hong Kong, e.g. 牛舌定食). Translate meaning, not sound; keep brand names; if the item is already in that
language, repeat it.
Several slips from one table order: some restaurants (often in Japan) print a new slip each time more is
ordered (marked e.g. 追加 / add-on), and each slip's 小計 / 合計 is the RUNNING total of the whole order so far,
not just that slip. When a photo shows such slips (same order or slip number, increasing totals), do NOT add
their totals together: the grand total is the latest (largest) running total, and the line items are each
slip's own items, listed once.
If a field is unreadable, use an empty string or 0.`;

/** Most photos of one receipt read together (a long receipt photographed in parts). */
const MAX_PARTS = 6;
/** Vercel's request limit is 4.5 MB; the app shrinks parts to fit, so this is a safety net. */
const MAX_TOTAL_BYTES = 4_400_000;

type Image = { data: string; mimeType: string };
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

/** One or more receipt photos: multipart "file" fields (in order), or JSON { image } / { images: [] }. */
async function readImages(req: Request): Promise<Image[]> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    const files = [...form.getAll("file"), ...form.getAll("image")].filter((f): f is File => f instanceof File);
    if (!files.length) throw fail("Attach an image as 'file'", 400);
    if (files.length > MAX_PARTS) throw fail(`Send at most ${MAX_PARTS} photos of one receipt`, 400);
    let total = 0;
    const out: Image[] = [];
    for (const file of files) {
      if (!ALLOWED.includes(file.type)) throw fail("Use a JPEG, PNG or WebP image", 415);
      if (file.size > MAX_BYTES) throw fail("Image is larger than 8 MB", 413);
      total += file.size;
      out.push({ data: Buffer.from(await file.arrayBuffer()).toString("base64"), mimeType: file.type });
    }
    if (total > MAX_TOTAL_BYTES) throw fail("These photos are too large to read together — try fewer parts", 413);
    return out;
  }
  const body = (await req.json().catch(() => null)) as { image?: string; images?: string[]; mimeType?: string } | null;
  const raw = body?.images?.length ? body.images : body?.image ? [body.image] : [];
  if (!raw.length) throw fail("Provide multipart 'file' or JSON { image: base64 }", 400);
  if (raw.length > MAX_PARTS) throw fail(`Send at most ${MAX_PARTS} photos of one receipt`, 400);
  return raw.map((x) => {
    let data = String(x ?? "");
    let mimeType = body?.mimeType ?? "";
    const m = /^data:([^;]+);base64,(.*)$/.exec(data);
    if (m) [mimeType, data] = [m[1], m[2]];
    if (!data) throw fail("Empty image", 400);
    if (!ALLOWED.includes(mimeType)) throw fail("Use a JPEG, PNG or WebP image", 415);
    if (data.length * 0.75 > MAX_BYTES) throw fail("Image is larger than 8 MB", 413);
    return { data, mimeType };
  });
}

const PARTS_PROMPT = (n: number) => `The ${n} images are consecutive photos of ONE long receipt, in order from top to bottom.
Read them as a single receipt. Neighbouring photos may overlap: when the same printed line appears at the
bottom of one photo and the top of the next, count it only once. Take the merchant and date from wherever
they appear (usually the first photo) and the grand total from the end of the receipt (usually the last photo).`;

function normalise(raw: Record<string, unknown>): OcrResult {
  const num = (x: unknown) => {
    const n = typeof x === "string" ? Number(x.replace(/[^0-9.-]/g, "")) : Number(x);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const cur = String(raw.currency ?? "").toUpperCase().trim();
  const cat = CATEGORIES.includes(raw.category as Category) ? (raw.category as Category) : "Other";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date)) ? String(raw.date) : "";
  const items = Array.isArray(raw.line_items) ? raw.line_items : [];
  return {
    merchant: String(raw.merchant ?? "").trim().slice(0, 120),
    date,
    currency: /^[A-Z]{3}$/.test(cur) ? cur : "",
    total: num(raw.total),
    category: cat,
    line_items: items
      .map((it) => ({
        description: String(it?.description ?? "").trim().slice(0, 200),
        en: String(it?.en ?? "").trim().slice(0, 200) || undefined,
        zh: String(it?.zh ?? "").trim().slice(0, 200) || undefined,
        amount: num(it?.amount),
      }))
      .filter((it) => it.description || it.amount)
      .slice(0, 250),
  };
}

export const POST = treasurerRoute(async (req: Request) => {
  if (!geminiConfigured()) return errorJson("Receipt scanning isn't configured (GEMINI_API_KEY missing)", 501);
  const images = await readImages(req);
  const multi = images.length > 1;
  let parsed: Record<string, unknown>;
  try {
    parsed = await geminiJson(
      [...images.map((inlineData) => ({ inlineData })), { text: multi ? `${PARTS_PROMPT(images.length)}\n\n${PROMPT}` : PROMPT }],
      schema,
      undefined,
      // several photos take longer to read; still leaves room for one fallback within the 60 s limit
      multi ? 32_000 : undefined,
    );
  } catch (e) {
    if ((e as { status?: number }).status === 422) return errorJson("Couldn't read that receipt — try a clearer photo", 422);
    return geminiError(e);
  }
  return json(normalise(parsed));
});
