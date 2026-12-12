"use client";

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

/** Downscale a photo before upload so it stays well under serverless body limits. */
export async function compressImage(file: File, maxDim = 1600, quality = 0.85): Promise<Blob> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    return blob ?? file;
  } catch {
    return file; // e.g. HEIC on browsers that can't decode it
  }
}

/** Downscale + re-encode an image as JPEG, returning its final pixel size too. */
export async function prepareImage(file: File, maxDim: number, quality = 0.82): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("Couldn't read that image — try a JPEG or PNG");
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
  if (!blob) throw new Error("Couldn't process that image");
  return { blob, width: canvas.width, height: canvas.height };
}

/** Save a file to the device (Downloads on Android, Files/share sheet on iOS). */
export function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Most parts a long receipt can be photographed in. */
export const MAX_RECEIPT_PARTS = 6;
/** Keep the OCR upload under Vercel's 4.5 MB request limit. */
const OCR_BUDGET_BYTES = 4_000_000;

/**
 * Photos of a receipt, compressed for reading. Several parts share the upload budget, so each
 * is made smaller (and, if still too big, more compressed) until they fit together.
 */
export async function receiptPartsForOcr(files: File[]): Promise<Blob[]> {
  const n = files.length;
  // one photo keeps the usual 1600px; more parts get a little smaller each, but stay readable
  let maxDim = n === 1 ? 1600 : n <= 3 ? 1500 : 1300;
  let quality = 0.82;
  for (let attempt = 0; attempt < 4; attempt++) {
    const blobs = await Promise.all(files.map((f) => compressImage(f, maxDim, quality)));
    if (blobs.reduce((a, b) => a + b.size, 0) <= OCR_BUDGET_BYTES) return blobs;
    maxDim = Math.round(maxDim * 0.85);
    quality = Math.max(0.6, quality - 0.08);
  }
  throw new Error("These photos are too large to read together — try fewer parts");
}

/**
 * Join the parts of a long receipt top to bottom into one tall JPEG, so it is kept as a
 * single receipt picture. Sized to stay under the 1.5 MB upload limit and within the canvas
 * size phones allow (about 16.7 million pixels on iPhone).
 */
export async function stitchReceipt(files: File[], maxBytes = 1_400_000): Promise<File> {
  const bitmaps = await Promise.all(files.map((f) => createImageBitmap(f).catch(() => null)));
  if (bitmaps.some((b) => !b)) throw new Error("Couldn't read that image — try a JPEG or PNG");
  const bms = bitmaps as ImageBitmap[];
  let width = Math.min(1100, Math.max(...bms.map((b) => b.width)));
  const heightAt = (w: number) => bms.reduce((a, b) => a + Math.round((b.height * w) / b.width), 0);
  while (width > 500 && (width * heightAt(width) > 16_000_000 || heightAt(width) > 16_000)) width = Math.round(width * 0.9);
  let quality = 0.8;
  for (let attempt = 0; attempt < 5; attempt++) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = heightAt(width);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    let y = 0;
    for (const b of bms) {
      const h = Math.round((b.height * width) / b.width);
      ctx.drawImage(b, 0, y, width, h);
      y += h;
    }
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (!blob) throw new Error("Couldn't process that image");
    if (blob.size <= maxBytes || attempt === 4) return new File([blob], "receipt.jpg", { type: "image/jpeg" });
    if (quality > 0.62) quality -= 0.08;
    else width = Math.round(width * 0.85);
  }
  throw new Error("Couldn't process that image");
}

/**
 * Downscale a photo for upload. Long, narrow images (a stitched receipt) are limited by width
 * instead of their long edge, so the text stays readable.
 */
export async function prepareReceiptImage(file: File, maxBytes = 1_400_000): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("Couldn't read that image — try a JPEG or PNG");
  const tall = bitmap.height > bitmap.width * 2.2;
  if (!tall) return (await prepareImage(file, 1800, 0.85)).blob;
  return file.size <= maxBytes ? file : (await stitchReceipt([file], maxBytes));
}
