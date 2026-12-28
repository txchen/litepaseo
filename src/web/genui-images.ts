export const MAX_IMAGES = 16;

export function genUiImagePath(src: string) {
  if (!src.startsWith("lp-image://")) return null;
  const ref = src.slice("lp-image://".length);
  try {
    const path = decodeURIComponent(ref).replace(/^\/([a-z]:\/)/i, "$1");
    if (path.length > 4096 || !/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path)) return null;
    // Allow drive letters, but not URL schemes or network paths.
    if (path.startsWith("//") || /[:\\\0]/.test(path.replace(/^[a-z]:\/(?!\/)/i, ""))) return null;
    return path;
  } catch {
    return null;
  }
}

export async function fetchGenUiImage(base: string, path: string, signal: AbortSignal) {
  try {
    const response = await fetch(`${base}/image?path=${encodeURIComponent(path)}`, {
      mode: "same-origin", redirect: "error", signal,
    });
    if (!response.ok || !/^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(response.headers.get("content-type") ?? "")) return null;
    return await response.blob();
  } catch {
    return null;
  }
}

/** Resolve only literals present in the original block, never requests from running scripts. */
export async function resolveGenUiImages(html: string, base: string | undefined, signal: AbortSignal) {
  const parts: (string | number)[] = [];
  const paths = new Map<string, number>();
  let start = 0;
  for (const match of html.matchAll(/(\\?["'`])(lp-image:\/\/(?:(?!\$\{)[^"'`<>\\\r\n])+)\1/g)) {
    const path = genUiImagePath(match[2]) ?? "";
    if (path && !paths.has(path) && paths.size < MAX_IMAGES) paths.set(path, paths.size);
    // Keep the surrounding quotes in the source; only the iframe can mint usable blob URLs.
    parts.push(html.slice(start, match.index + match[1].length), paths.get(path) ?? -1);
    start = match.index + match[0].length - match[1].length;
  }
  if (!start) return { html };
  parts.push(html.slice(start));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const images = base ? await Promise.all([...paths.keys()].map(path => fetchGenUiImage(base, path, deadline))) : [];
  return { html: parts, images };
}
