const RESIZABLE = new Set(["image/png", "image/jpeg", "image/webp"]);
export function imageDimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, 2000 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
export function needsImageResize(mime: string, width: number, height: number) {
  return RESIZABLE.has(mime) && imageDimensions(width, height) !== null && (width > 2000 || height > 2000);
}
/** Best effort: keep animations and original files when browser decoding/encoding is unavailable. */
export async function resizeImage(file: File, maxBytes = Infinity): Promise<File> {
  file = await fitted(file, maxBytes);
  if (!RESIZABLE.has(file.type) || typeof Image === "undefined" || typeof document === "undefined") return file;
  let url: string | undefined;
  try {
    url = URL.createObjectURL(file);
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Image decoding failed"));
      image.src = url!;
    });
    if (!needsImageResize(file.type, image.naturalWidth, image.naturalHeight)) return file;
    const dimensions = imageDimensions(image.naturalWidth, image.naturalHeight)!;
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width; canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type, 0.9));
    if (!blob?.size || blob.type !== file.type || blob.size > file.size || blob.size > maxBytes) return file;
    return new File([blob], file.name, { type: file.type, lastModified: file.lastModified });
  } catch { return file; }
  finally { if (url) URL.revokeObjectURL(url); }
}

/** A retina screenshot can exceed the upload limit: scale it down and re-encode once, in the browser. */
async function fitted(file: File, maxBytes: number) {
  if (!RESIZABLE.has(file.type) || file.size <= maxBytes || typeof createImageBitmap !== "function") return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  try {
    for (const [side, quality] of [[3072, 0.9], [2400, 0.85], [1800, 0.8]] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob?.size && blob.type === "image/jpeg" && blob.size <= maxBytes && blob.size < file.size) return new File([blob], file.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg", lastModified: file.lastModified });
    }
  } catch {
    return file;
  } finally {
    bitmap.close();
  }
  return file;
}
